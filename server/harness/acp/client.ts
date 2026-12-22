// Long-lived ACP client, one process per harness and workspace (./scope.ts).
//
// ACP agents are JSON-RPC 2.0 servers over stdio (newline-delimited JSON) that
// serve every session of one workspace: sessions carry their own cwd, but env
// is process-level, so per-workspace env injection (moi's `workspaceEnv`)
// forces one process per workspace — same frozen-at-spawn semantics as the
// Codex app-server and the Claude Code subprocess.
//
// Provider-agnostic: `AcpSpawnSpec` says what to spawn, everything else here
// is protocol. See ./wire.ts for the message shapes.
import type { InitializeResponse, RequestPermissionRequest } from './wire'
import type { HarnessType } from '@/lib/harnesses'

import { agentCommand } from '../../agent-launcher'
import { debug } from '../../debug'
import { tapWire } from '../debug'
import { resolveWorkspaceEnv } from '../../workspaces/env'
import { type AcpScope, scopeKey } from './scope'

const REQUEST_TIMEOUT_MS = 120_000

// `session/prompt` stays pending for the whole agent turn by design — a turn
// can legitimately run for many minutes. Timing it out would reject the call
// while the backend keeps going, then let the next send start a second turn
// against the same session (overlapping runs, corrupted transcript). A dead
// agent still settles these: readLoop rejects everything pending on exit, and
// `session/cancel` resolves the turn with stopReason `cancelled`.
const UNBOUNDED_METHODS = new Set(['session/prompt'])

// null = never time this call out.
export function rpcTimeoutMs(method: string): number | null {
  return UNBOUNDED_METHODS.has(method) ? null : REQUEST_TIMEOUT_MS
}

type Json = Record<string, unknown>
type NotificationListener = (method: string, params: Json) => void

export type AcpSpawnSpec = {
  // Agent name for log prefixes and error messages.
  name: string
  // Absolute path to the agent binary (already resolved through PATH).
  command: string
  args: readonly string[]
  workspacePath: string
  // Extra env layered over process env + the workspace env.
  env?: Record<string, string>
  // ACP auth method sent with `authenticate` after initialize, for agents
  // that need one picked before they open sessions.
  authMethod?: string
}

export type AcpClient = {
  rpc: <T>(method: string, params?: Json) => Promise<T>
  notify: (method: string, params?: Json) => void
  onNotification: (l: NotificationListener) => () => void
  isAlive: () => boolean
  workspacePath: string
  // The spawn spec this process was started from (see specFingerprint).
  startedWith: string
  // Null until the initialize handshake resolves.
  initializeResult: InitializeResponse | null
}

export type AcpProcessInfo = {
  running: boolean
  pid?: number
  binary: string | null
  agent?: string
}

type ClientRecord = {
  client: AcpClient
  proc: ReturnType<typeof Bun.spawn>
}

const clients = new Map<string, Promise<ClientRecord>>() // key: scopeKey

// Everything that shapes the process. A different fingerprint means the
// harness changed (reinstall, edited entry, new secret) since it started.
export function specFingerprint(spec: AcpSpawnSpec): string {
  return JSON.stringify([spec.command, spec.args, spec.env ?? {}, spec.authMethod ?? null])
}

// Client capabilities moi actually honours. We do NOT advertise fs access:
// ACP agents that can't read files themselves would delegate to us, and moi's
// agents run with full workspace access already. Terminal is likewise the
// agent's own business.
const CLIENT_CAPABILITIES = { fs: { readTextFile: false, writeTextFile: false } }

async function startClient(
  scope: AcpScope,
  spec: AcpSpawnSpec,
  onExit: () => void
): Promise<ClientRecord> {
  const { name, command, args, workspacePath } = spec
  const wireScope = scopeKey(scope)
  const workspaceEnv = await resolveWorkspaceEnv(workspacePath)
  const proc = Bun.spawn(agentCommand([command, ...args]), {
    cwd: workspacePath,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    // MOI_AGENT marks the agent's shells as agent-driven for the moi CLI
    // (see agent-caller.ts).
    env: { ...process.env, ...workspaceEnv, ...spec.env, MOI_AGENT: '1' }
  })

  let alive = true
  let nextId = 1
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: Timer | null }
  >()
  const listeners = new Set<NotificationListener>()

  function send(obj: Json) {
    tapWire(wireScope, 'send', obj)
    proc.stdin.write(JSON.stringify(obj) + '\n')
    proc.stdin.flush()
  }

  function rpc<T>(method: string, params: Json = {}): Promise<T> {
    if (!alive) return Promise.reject(new Error(`${name} agent not running`))
    const id = nextId++
    send({ jsonrpc: '2.0', id, method, params })
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = rpcTimeoutMs(method)
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              pending.delete(id)
              reject(new Error(`${name} rpc timeout: ${method}`))
            }, timeoutMs)
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
    })
  }

  function fanout(method: string, params: Json) {
    for (const l of listeners) {
      try {
        l(method, params)
      } catch (err) {
        console.error(`[${name}] notification listener threw`, err)
      }
    }
  }

  // Server→client requests MUST be answered or the turn hangs. Sessions run in
  // the backend's no-prompt mode (see session.ts), so permission requests
  // should not occur — approve defensively if one does, matching moi's
  // bypass-permissions trust model. Everything else is refused as unsupported.
  function answerServerRequest(msg: Json) {
    const method = msg.method as string
    if (method === 'session/request_permission') {
      const params = (msg.params ?? {}) as RequestPermissionRequest
      const options = params.options ?? []
      const allow = options.find(o => o.kind?.startsWith('allow')) ?? options[0]
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: allow
          ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
          : { outcome: { outcome: 'cancelled' } }
      })
      return
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Moi does not handle ${method}` }
    })
  }

  function handleLine(line: string) {
    if (!line.trim()) return
    let msg: Json
    try {
      msg = JSON.parse(line) as Json
    } catch {
      // ACP reserves stdout for JSON-RPC, but a misbehaving agent can still
      // print — drop the line rather than killing the connection.
      return
    }
    tapWire(wireScope, 'recv', msg)
    if ('id' in msg && 'method' in msg) {
      answerServerRequest(msg)
    } else if ('id' in msg) {
      const p = pending.get(msg.id as number)
      if (!p) return
      pending.delete(msg.id as number)
      if (p.timer) clearTimeout(p.timer)
      if ('error' in msg) {
        p.reject(new Error(rpcErrorMessage(msg.error)))
      } else {
        p.resolve(msg.result)
      }
    } else if (typeof msg.method === 'string') {
      fanout(msg.method, (msg.params ?? {}) as Json)
    }
  }

  async function readLoop() {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
        }
      }
    } finally {
      alive = false
      onExit()
      for (const [, p] of pending) {
        if (p.timer) clearTimeout(p.timer)
        p.reject(new Error(`${name} agent exited`))
      }
      pending.clear()
      fanout('__exit', {})
      debug(`${name} acp exited ws=${workspacePath}`)
    }
  }

  async function drainStderr() {
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const text = decoder.decode(value).trim()
      // ACP agents log operational INFO/WARNING to stderr by design; only
      // surface it under debug so a normal run stays quiet.
      if (text) debug(`[${name} stderr] ${text}`)
    }
  }

  const client: AcpClient = {
    rpc,
    notify: (method, params = {}) => send({ jsonrpc: '2.0', method, params }),
    onNotification(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    isAlive: () => alive,
    workspacePath,
    startedWith: specFingerprint(spec),
    initializeResult: null
  }
  const record: ClientRecord = { client, proc }

  void readLoop()
  void drainStderr()

  // A failed handshake leaves a live subprocess behind unless we kill it: the
  // caller only drops the registry entry, so the next request would spawn a
  // second agent while this one keeps running.
  try {
    client.initializeResult = await rpc<InitializeResponse>('initialize', {
      protocolVersion: 1,
      clientCapabilities: CLIENT_CAPABILITIES
    })
    if (spec.authMethod) await rpc('authenticate', { methodId: spec.authMethod })
  } catch (err) {
    proc.kill()
    throw err
  }
  const info = client.initializeResult?.agentInfo
  debug(
    `${name} acp started ws=${workspacePath} bin=${command} agent=${info?.name ?? '?'}/${info?.version ?? '?'}`
  )
  return record
}

// The error message, with the agent's own detail when it sends one: ACP agents
// put the actionable part (which auth method to pick, say) in `data.message`.
export function rpcErrorMessage(error: unknown): string {
  const e = error as { message?: string; data?: { message?: unknown } } | undefined
  if (!e?.message) return JSON.stringify(error)
  const detail = typeof e.data?.message === 'string' ? e.data.message : ''
  return detail && detail !== e.message ? `${e.message}: ${detail}` : e.message
}

// The harness's running process in the spec's workspace, else a new one.
export async function getAcpClient(harness: HarnessType, spec: AcpSpawnSpec): Promise<AcpClient> {
  const scope = { harness, workspacePath: spec.workspacePath }
  const key = scopeKey(scope)
  const existing = clients.get(key)
  if (existing) {
    const rec = await existing.catch(() => null)
    if (rec?.client.isAlive()) return rec.client
    if (clients.get(key) === existing) clients.delete(key)
  }
  const started: Promise<ClientRecord> = startClient(scope, spec, () => {
    if (clients.get(key) === started) clients.delete(key)
  })
  clients.set(key, started)
  try {
    return (await started).client
  } catch (err) {
    if (clients.get(key) === started) clients.delete(key)
    throw err
  }
}

// Preview reads must not spawn an agent — home-page cards render for every
// workspace, and ACP agents are slow to start (Hermes takes seconds). Returns
// the harness's client only if one is already running.
export async function peekAcpClient(scope: AcpScope): Promise<AcpClient | null> {
  const existing = clients.get(scopeKey(scope))
  if (!existing) return null
  try {
    const rec = await existing
    return rec.client.isAlive() ? rec.client : null
  } catch {
    return null
  }
}

export async function getAcpProcessInfo(
  scope: AcpScope,
  binary: string | null
): Promise<AcpProcessInfo> {
  const rec = clients.get(scopeKey(scope))
  if (!rec) return { running: false, binary }
  try {
    const r = await rec
    const info = r.client.initializeResult?.agentInfo
    return {
      running: r.client.isAlive(),
      pid: r.proc.pid,
      binary,
      agent: info ? `${info.name ?? '?'}/${info.version ?? '?'}` : undefined
    }
  } catch {
    return { running: false, binary }
  }
}

// Kill a harness's agent in one workspace so the next message respawns it
// with fresh env (env is process-level and frozen at spawn). In-flight turns
// are lost.
export function killAcpWorkspace(scope: AcpScope): void {
  const key = scopeKey(scope)
  const rec = clients.get(key)
  if (!rec) return
  clients.delete(key)
  void rec.then(r => r.proc.kill()).catch(() => {})
}

// Workspaces where the harness has a process.
export function acpWorkspacesWithClient(harness: HarnessType): string[] {
  const prefix = scopeKey({ harness, workspacePath: '' })
  return [...clients.keys()]
    .filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length))
}

// Server shutdown: kill every agent, including those of harnesses no longer
// in the list, so nothing is orphaned.
export function killAllAcpClients(): void {
  for (const [key, rec] of clients) {
    clients.delete(key)
    void rec.then(r => r.proc.kill()).catch(() => {})
  }
}
