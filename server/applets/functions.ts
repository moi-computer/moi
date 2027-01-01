import { serverEntry } from '../package-paths'
// Per-workspace pool of functions worker subprocesses.
//
// Each entry in the LRU cache owns one child process running
// `functions-worker.ts`, scoped to a single workspace. Workers are spawned
// lazily on first call, kept warm for `WORKER_IDLE_TTL_MS`, then reaped by
// the LRU TTL. Up to `MAX_WORKERS` slots coexist; an LRU eviction kills the
// oldest. Switching workspaces no longer kills anything — multiple tabs
// against multiple workspaces stay isolated.
//
// CWD contract: workers run with `cwd = workspacePath` (the workspace root,
// where the agent works), NOT `.moi/`. But we SPAWN from a neutral cwd and have
// the worker `chdir` there at startup (via MEI_WORKSPACE_ROOT) — otherwise Bun
// would auto-load the workspace's `.env` into the worker, bypassing moi's
// inheritDotenv toggle and per-sink scoping. The `.moi/` root is passed as
// `MEI_FUNCTIONS_DIR` so the worker can locate `.server.ts` files — module keys
// are paths relative to it (`"widgets/hello"` → `.moi/widgets/hello.server.ts`).
// This is the contract documented in the widgets SKILL.
import { LRUCache } from 'lru-cache'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'path'

import { agentCommand } from '../agent-launcher'
import { resolveWorkspaceEnv } from '../workspaces/env'

const WORKER_PATH = serverEntry('applets/functions-worker.ts')
const CALL_TIMEOUT_MS = 30_000
const WORKER_IDLE_TTL_MS = 10 * 60_000
const MAX_WORKERS = 8

export type RpcFile = { path: string; name: string; type: string; lastModified: number }
export class InvalidRpcArguments extends Error {}

type Pending = {
  retainFiles?: (until: Promise<unknown>) => void
  finish?: () => void
  resolve: (data: string) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
  // A remote store request: a worker asked to exit still answers it.
  store: boolean
}

type Slot = {
  workspacePath: string
  worker: ReturnType<typeof Bun.spawn>
  readyPromise: Promise<void>
  pending: Map<string, Pending>
  killed: boolean
  // Why a worker was asked to exit, for requests it did not answer in time.
  exitReason?: string
  // Introspection only (surfaced by /status) — not load-bearing.
  ready: boolean
  spawnedAt: number
  lastCallAt: number | null
  calls: number
  errors: number
  timeouts: number
  // Module keys the worker has loaded and cached (reported via 'loaded' IPC,
  // pruned when reloadModules evicts them).
  modules: Set<string>
}

function rejectPending(slot: Slot, reason: string, keepStoreRequests = false) {
  for (const [id, { reject, timer, store, retainFiles, finish }] of slot.pending) {
    if (store && keepStoreRequests) continue
    slot.pending.delete(id)
    clearTimeout(timer)
    if (finish) void slot.worker.exited.then(finish, finish)
    else retainFiles?.(slot.worker.exited)
    reject(new Error(reason))
  }
}

function killSlot(slot: Slot, reason: string) {
  if (slot.killed) return
  slot.killed = true
  rejectPending(slot, reason)
  try {
    slot.worker.kill()
  } catch {}
}

// How long a worker gets to answer its store requests and run its modules'
// `dispose()` before we kill it outright.
const SHUTDOWN_GRACE_MS = 2_000

// Workspaces with workers that were asked to exit and may still be writing to a
// store's storage. Resolves when all of them are gone, and the entry goes with it.
const leaving = new Map<string, Promise<void>>()

// Same end state as killSlot — a dead worker — but store requests it already has
// are finished and answered first, and each cached module's `dispose()` runs. A
// hard kill could cut a storage write in half, save a change that no window hears
// about, or strand whatever those modules hold open.
//
// The slot is marked killed immediately, so a call arriving mid-shutdown spawns
// a fresh worker rather than queueing behind a dying one. In-flight function
// calls are rejected rather than left to hit the 30s timeout.
function gracefulKillSlot(slot: Slot, reason: string) {
  if (slot.killed) return
  // A worker that is still starting has no requests to finish.
  if (!slot.ready) return killSlot(slot, reason)
  slot.killed = true
  slot.exitReason = reason
  rejectPending(slot, reason, true)

  const { workspacePath } = slot
  const gone: Promise<void> = Promise.all([
    leaving.get(workspacePath),
    slot.worker.exited.catch(() => {})
  ]).then(() => {
    if (leaving.get(workspacePath) === gone) leaving.delete(workspacePath)
  })
  leaving.set(workspacePath, gone)

  const timer = setTimeout(() => {
    try {
      slot.worker.kill()
    } catch {}
  }, SHUTDOWN_GRACE_MS)
  timer.unref?.()
  void slot.worker.exited.then(() => clearTimeout(timer)).catch(() => clearTimeout(timer))

  try {
    slot.worker.send({ type: 'shutdown' })
  } catch {
    clearTimeout(timer)
    try {
      slot.worker.kill()
    } catch {}
  }
}

const slots = new LRUCache<string, Slot>({
  max: MAX_WORKERS,
  ttl: WORKER_IDLE_TTL_MS,
  ttlAutopurge: true,
  updateAgeOnGet: true,
  dispose: slot => gracefulKillSlot(slot, 'Functions worker idle-evicted')
})

function spawnSlot(workspacePath: string, workspaceEnv: Record<string, string>): Slot {
  const meiDir = join(workspacePath, '.moi')

  let readyResolve: () => void = () => {}
  const readyPromise = new Promise<void>(r => (readyResolve = r))

  const slot: Slot = {
    workspacePath,
    worker: undefined as never,
    readyPromise,
    pending: new Map(),
    killed: false,
    ready: false,
    spawnedAt: Date.now(),
    lastCallAt: null,
    calls: 0,
    errors: 0,
    timeouts: 0,
    modules: new Set()
  }

  slot.worker = Bun.spawn(agentCommand([process.execPath, WORKER_PATH]), {
    // Neutral cwd so Bun doesn't auto-load the workspace's `.env`; the worker
    // chdir()s to MEI_WORKSPACE_ROOT at startup to restore cwd = workspace root.
    cwd: tmpdir(),
    // Resolved workspace env (.env + scope-filtered custom secrets) layered over
    // the server's env — the AUTHORITATIVE source now that auto-load is off, so
    // inheritDotenv and per-sink scoping actually hold. MEI_FUNCTIONS_DIR is
    // applied last so a workspace .env can never clobber it; tests set it
    // explicitly to point the worker at fixtures.
    env: {
      ...process.env,
      ...workspaceEnv,
      MEI_WORKSPACE_ROOT: workspacePath,
      MEI_FUNCTIONS_DIR: process.env.MEI_FUNCTIONS_DIR ?? meiDir
    },
    stderr: 'inherit',
    onExit(_proc, code) {
      if (code !== 0 && code !== null) {
        console.error(`[mei] functions worker for ${workspacePath} exited with code ${code}`)
      }
      // Mark slot dead and reject pending. Then drop from cache without
      // re-disposing (the worker is already gone).
      slot.killed = true
      rejectPending(slot, slot.exitReason ?? 'Functions worker exited')
      // Let go of callers still waiting for a worker that died while starting.
      readyResolve()
      if (slots.peek(workspacePath) === slot) slots.delete(workspacePath)
    },
    ipc(message) {
      const msg = message as {
        type: string
        id?: string
        data?: string
        message?: string
        module?: string
      }

      if (msg.type === 'ready') {
        slot.ready = true
        readyResolve()
        return
      }

      // Asked to exit, and nothing is left to finish. Messages arrive in
      // order, so no answer is lost by letting it exit now.
      if (msg.type === 'drained') {
        slot.worker.disconnect()
        return
      }

      if (msg.type === 'loaded' && msg.module) {
        slot.modules.add(msg.module)
        return
      }

      if (msg.id) {
        const p = slot.pending.get(msg.id)
        if (!p) return
        slot.pending.delete(msg.id)
        clearTimeout(p.timer)
        p.finish?.()

        if (msg.type === 'result') {
          p.resolve(msg.data!)
        } else if (msg.type === 'invalid-arguments') {
          p.reject(new InvalidRpcArguments('Invalid arguments or file references'))
        } else if (msg.type === 'error') {
          slot.errors++
          p.reject(new Error(msg.message ?? 'Unknown error'))
        }
      }
    }
  })

  return slot
}

function getOrSpawn(workspacePath: string, workspaceEnv: Record<string, string>): Slot {
  const existing = slots.get(workspacePath)
  if (existing && !existing.killed) return existing

  const fresh = spawnSlot(workspacePath, workspaceEnv)
  slots.set(workspacePath, fresh)
  return fresh
}

// Parse the `<module>/<fn>` tail of an RPC URL. The module key may itself
// contain slashes (`widgets/hello/getWeather` → module `widgets/hello`, fn
// `getWeather`), so split on the LAST slash. Returns null on anything that
// isn't a clean path: empty or `..`-ish segments, leading/trailing slashes,
// characters outside [A-Za-z0-9_$-].
export function parseFunctionPath(tail: string): { module: string; name: string } | null {
  const i = tail.lastIndexOf('/')
  if (i === -1) return null
  const module = tail.slice(0, i)
  const name = tail.slice(i + 1)
  if (!/^[A-Za-z0-9_$-]+(?:\/[A-Za-z0-9_$-]+)*$/.test(module)) return null
  if (!/^[A-Za-z0-9_$]+$/.test(name)) return null
  return { module, name }
}

// Issue one call against a live slot: register a pending entry, send the IPC
// frame, settle from the worker's reply (or the timeout). Shared by the warm
// pool path (callFunction) and the ephemeral path (callFunctionEphemeral).
function callInSlot(
  slot: Slot,
  module: string,
  name: string,
  args: string,
  // The IPC frame to send; a plain function call unless the caller says otherwise.
  message: Record<string, unknown> = { type: 'call', module, name, args },
  retainFiles?: Pending['retainFiles']
): Promise<string> {
  if (slot.killed) return Promise.reject(new Error('Functions worker exited'))
  slot.calls++
  slot.lastCallAt = Date.now()

  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (retainFiles) {
        const done = Promise.withResolvers<void>()
        pending.finish = done.resolve
        retainFiles(done.promise)
      } else slot.pending.delete(id)
      slot.timeouts++
      reject(new Error(`Function call timed out: ${module}/${name}`))
    }, CALL_TIMEOUT_MS)

    const pending: Pending = {
      resolve,
      reject,
      timer,
      store: message.type === 'store',
      retainFiles
    }
    slot.pending.set(id, pending)

    try {
      slot.worker.send({ id, ...message })
    } catch (err) {
      slot.pending.delete(id)
      clearTimeout(timer)
      reject(err instanceof Error ? err : new Error('Failed to send to worker'))
    }
  })
}

export async function callFunction(
  module: string,
  name: string,
  args: string,
  workspacePath: string,
  files?: RpcFile[],
  signal?: AbortSignal,
  retainFiles?: Pending['retainFiles']
): Promise<string> {
  // Resolve the workspace env before (maybe) spawning, so a fresh worker picks
  // up current .env + custom overrides. Env is fixed at spawn — an already-warm
  // worker keeps its snapshot until restartWorker() reaps it. Widgets only see
  // secrets scoped to the 'widgets' sink.
  const workspaceEnv = await resolveWorkspaceEnv(workspacePath)
  const slot = getOrSpawn(workspacePath, workspaceEnv)
  await slot.readyPromise
  signal?.throwIfAborted()
  return callInSlot(
    slot,
    module,
    name,
    args,
    { type: 'call', module, name, args, files },
    retainFiles
  )
}

// Tail of each workspace's line of store requests waiting to be handed to the worker.
const storeSendOrder = new Map<string, Promise<unknown>>()

// One request to a remote store in the workspace's worker (docs/remote-store.md).
// Without `name` it resolves with the store's snapshot, with `name` it runs
// that action. Both resolve with JSON text.
//
// Requests reach the worker in the order they were made here. Getting a worker
// ready is async and takes a different time for each request, so without the
// line two calls from one window could swap places.
export async function callStore(
  workspacePath: string,
  request: { store: string; name?: string; input?: unknown; callId?: string }
): Promise<string> {
  const previous = storeSendOrder.get(workspacePath) ?? Promise.resolve()
  const sent = previous.then(async () => {
    let workspaceEnv = await resolveWorkspaceEnv(workspacePath)
    // A new worker must load the store only after the old ones finished their writes.
    while (leaving.has(workspacePath)) {
      await leaving.get(workspacePath)
      // The env may have changed during the wait.
      workspaceEnv = await resolveWorkspaceEnv(workspacePath)
    }
    const slot = getOrSpawn(workspacePath, workspaceEnv)
    await slot.readyPromise
    // Wrapped, so the line waits for the hand-over only, not for the answer.
    return {
      reply: callInSlot(slot, request.store, request.name ?? 'load', '', {
        type: 'store',
        ...request
      })
    }
  })
  storeSendOrder.set(
    workspacePath,
    sent.catch(() => {})
  )
  return (await sent).reply
}

// One-shot, isolated invocation — `moi call-server-fn`'s path. Spawns a fresh
// worker just for this call and kills it afterwards, so a debug invocation
// never touches the warm pool the widgets use: no shared module-level state in
// either direction, and a call that wedges the process takes the throwaway
// worker with it, not the pool. Same env resolution, module loading, timeout,
// and devalue wire format as the pool path — only the process lifetime differs.
// The slot is never registered in the LRU cache; its onExit cache-cleanup guard
// no-ops for an uncached slot.
export async function callFunctionEphemeral(
  module: string,
  name: string,
  args: string,
  workspacePath: string
): Promise<string> {
  const workspaceEnv = await resolveWorkspaceEnv(workspacePath)
  const slot = spawnSlot(workspacePath, workspaceEnv)
  try {
    await slot.readyPromise
    return await callInSlot(slot, module, name, args)
  } finally {
    killSlot(slot, 'Ephemeral call finished')
  }
}

// Kill every live worker. Called from the server's shutdown handler so a
// dev-supervisor restart (or Ctrl-C) never orphans worker child processes.
// killSlot is idempotent, so a dispose() racing in via clear() is harmless.
export function killAllWorkers() {
  for (const slot of slots.values()) killSlot(slot, 'Server shutting down')
  slots.clear()
}

// Reap a workspace's worker so the next callFunction spawns a fresh one with
// up-to-date env. A running process can't pick up new env vars, so an env
// change (UI override or .env edit) requires a new process.
export function restartWorker(workspacePath: string) {
  const slot = slots.peek(workspacePath)
  if (slot) gracefulKillSlot(slot, 'Workspace env changed')
  slots.delete(workspacePath)
}

// Caps surfaced in /status so the numbers there are self-explanatory.
export const WORKER_LIMITS = {
  maxWorkers: MAX_WORKERS,
  idleTtlMs: WORKER_IDLE_TTL_MS,
  callTimeoutMs: CALL_TIMEOUT_MS
} as const

export type WorkerDebugInfo = {
  workspacePath: string
  pid: number | undefined
  ready: boolean
  spawnedAt: number
  lastCallAt: number | null
  calls: number
  errors: number
  timeouts: number
  pending: number
  // ms until the LRU idle TTL reaps this worker (refreshed on every call)
  ttlRemainingMs: number
  // Resident memory of the worker process; null when /proc isn't available (macOS)
  rssBytes: number | null
  modules: string[]
}

// Best-effort RSS from /proc — Linux only, returns null elsewhere. VmRSS is in
// kB, so no page-size assumptions. Sync read of a tiny procfs file is cheap.
function readRss(pid: number | undefined): number | null {
  if (!pid || process.platform !== 'linux') return null
  try {
    const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)\s+kB/m)
    return m ? Number(m[1]) * 1024 : null
  } catch {
    return null
  }
}

// A snapshot of the live worker pool, for the /status page. Iteration and
// getRemainingTTL don't refresh LRU recency, so peeking is side-effect free.
export function getWorkersDebugSnapshot(): WorkerDebugInfo[] {
  const out: WorkerDebugInfo[] = []
  for (const [workspacePath, slot] of slots.entries()) {
    if (slot.killed) continue
    out.push({
      workspacePath,
      pid: slot.worker.pid,
      ready: slot.ready,
      spawnedAt: slot.spawnedAt,
      lastCallAt: slot.lastCallAt,
      calls: slot.calls,
      errors: slot.errors,
      timeouts: slot.timeouts,
      pending: slot.pending.size,
      ttlRemainingMs: slots.getRemainingTTL(workspacePath),
      rssBytes: readRss(slot.worker.pid),
      modules: [...slot.modules].sort()
    })
  }
  return out
}

// Make edited server code take effect: recycle the workspace's worker so the
// next call loads it fresh.
//
// This RECYCLES THE WHOLE WORKER rather than evicting the named modules,
// because eviction cannot actually reload edited code. `loadModule` busts its
// import with `?t=<mtime>`, which only makes a new URL for the `.server.ts`
// itself — everything that file imports stays pinned in Bun's ESM registry
// with no API to invalidate it. So a module whose *dependency* changed re-
// executes against the old dependency, and one whose own mtime is unchanged
// doesn't re-execute at all. A fresh process is the only reliable reset.
//
// `modules` is the reason, not the scope: every module in the worker is
// dropped. Kept in the signature for the kill reason surfaced to callers.
export function reloadModules(modules: string[], workspacePath: string) {
  if (modules.length === 0) return
  // peek: don't refresh TTL just because files changed. If the worker was
  // already idle-evicted, the next callFunction will re-spawn fresh anyway.
  const slot = slots.peek(workspacePath)
  if (!slot || slot.killed) return
  // No need to prune `slot.modules`: the whole slot is going away, and
  // getStatus already skips killed slots.
  gracefulKillSlot(slot, `Server code changed (${modules.join(', ')})`)
}
