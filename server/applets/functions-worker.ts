// MEI Functions Worker — child process that loads and executes .server.ts modules.
// Spawned by the main process with IPC. Receives call, store, and shutdown messages.
import { parse, stringify } from 'devalue'
import { createDraft, enablePatches, finishDraft, type Patch } from 'immer'
import { join, resolve, sep } from 'path'

import { parseStoreName, type StoreCallReply, type StoreSnapshot } from '../../lib/store'
import type { RpcFile } from './functions'

enablePatches()

// A server file wraps each store in `defineStore` from `moi/store`. Here it marks
// the definition as a store and gives it back; the browser gets a handle instead
// (build-applet.ts).
const definitions = new WeakSet<object>()

function defineStore(definition: unknown) {
  if (typeof definition === 'object' && definition !== null) definitions.add(definition)
  return definition
}

function isStore(value: unknown): value is Partial<StoreDefinition> {
  return typeof value === 'object' && value !== null && definitions.has(value)
}

Bun.plugin({
  name: 'moi-store',
  setup(build) {
    build.module('moi/store', () => ({
      exports: { defineStore },
      loader: 'object'
    }))
  }
})

const MEI_DIR =
  process.env.MEI_FUNCTIONS_DIR ?? join(import.meta.dir, '..', '..', 'test-workspace', '.moi')

// The parent spawns us from a neutral cwd so Bun never auto-loads the
// workspace's `.env` into this process — moi injects the resolved, scope-filtered
// env at spawn instead (see functions.ts). Restore the documented
// `cwd = workspace root` so server functions can use plain relative paths.
if (process.env.MEI_WORKSPACE_ROOT) {
  try {
    process.chdir(process.env.MEI_WORKSPACE_ROOT)
  } catch {}
}

const moduleCache = new Map<string, Record<string, unknown>>()

function send(msg: unknown) {
  try {
    process.send!(msg)
  } catch {
    // IPC channel closed — parent died
  }
}

async function loadModule(name: string): Promise<Record<string, unknown>> {
  const cached = moduleCache.get(name)
  if (cached) return cached

  // Module keys are paths relative to MEI_DIR (the workspace's `.moi/`),
  // e.g. "widgets/hello". Defense-in-depth: the route already rejects `..`
  // segments, but never load a file that resolves outside MEI_DIR.
  const filePath = join(MEI_DIR, `${name}.server.ts`)
  if (!resolve(filePath).startsWith(resolve(MEI_DIR) + sep)) {
    throw new Error(`Server module "${name}" not found`)
  }
  const file = Bun.file(filePath)

  if (!(await file.exists())) {
    throw new Error(`Server module "${name}" not found`)
  }

  const mod = (await import(filePath + `?t=${file.lastModified}`)) as Record<string, unknown>
  moduleCache.set(name, mod)
  // Tell the parent what's cached here — introspection only, shown in /status.
  send({ type: 'loaded', module: name })
  return mod
}

async function disposeModule(name: string, mod: Record<string, unknown>) {
  if (typeof mod.dispose !== 'function') return
  try {
    await (mod.dispose as () => Promise<void>)()
  } catch (err) {
    console.error(`[mei] dispose error in ${name}.server.ts:`, err)
  }
}

// Remote stores (docs/remote-store.md). The real state of every store lives
// here, in this worker's memory, next to the module that defines it.
type StoreDefinition = {
  load: () => unknown
  actions: Record<string, unknown>
}
type Store = {
  definition: StoreDefinition
  epoch: string
  rev: number
  state: unknown
  // Tail of the store's queue: calls run one at a time, in arrival order.
  queue: Promise<unknown>
}
const stores = new Map<string, Promise<Store>>()

async function loadDefinition(store: string): Promise<StoreDefinition> {
  const name = parseStoreName(store)
  if (!name) throw new Error(`"${store}" is not a store`)
  const { module, exportName } = name
  const definition = (await loadModule(module))[exportName]
  if (!isStore(definition) || typeof definition.actions !== 'object' || !definition.actions) {
    const how =
      exportName === 'default' ? 'default-export a store' : `export a store "${exportName}"`
    throw new Error(`${module}.server.ts must ${how}: defineStore({ actions: { … } })`)
  }
  if (Object.hasOwn(definition.actions, 'optimistic')) {
    throw new Error(`${store}: "optimistic" is a reserved name, not an action`)
  }
  if (typeof definition.load !== 'function') throw new Error(`${store} must define load`)
  return definition as StoreDefinition
}

function openStore(name: string): Promise<Store> {
  const existing = stores.get(name)
  if (existing) return existing
  const opening = (async (): Promise<Store> => {
    const definition = await loadDefinition(name)
    const state = await definition.load()
    if (typeof state !== 'object' || state === null) {
      throw new Error(`${name}: the state must be an object or an array`)
    }
    return { definition, epoch: crypto.randomUUID(), rev: 0, state, queue: Promise.resolve() }
  })()
  stores.set(name, opening)
  // A failed load is tried again on the next open.
  opening.catch(() => stores.delete(name))
  return opening
}

// Without `name`: the current snapshot. With `name`: run that action.
async function storeRequest(raw: StoreMessage): Promise<StoreSnapshot | StoreCallReply> {
  const store = await openStore(raw.store)
  const run = store.queue.then(async () => {
    const { epoch, definition } = store
    if (raw.name === undefined)
      return { epoch, rev: store.rev, state: store.state } as StoreSnapshot

    // Own keys only: `constructor` and friends are not actions.
    const action = Object.hasOwn(definition.actions, raw.name)
      ? definition.actions[raw.name]
      : undefined
    if (typeof action !== 'function') {
      throw new Error(`"${raw.name}" is not an action of ${raw.store}`)
    }
    // The action changes a draft. If it throws, the draft is dropped and the
    // real state is untouched.
    const draft = createDraft(store.state as object)
    // Called on `actions`, so one action can call another with `this`.
    const returned: unknown = await action.call(definition.actions, draft, raw.input, {
      callId: raw.callId
    })
    // Copy the result while the draft is alive: it may point into the draft. The
    // action already wrote to its storage, so a result that is not JSON must not
    // stop the change.
    let result: StoreCallReply['result']
    try {
      if (returned !== undefined) result = JSON.parse(JSON.stringify(returned))
    } catch {
      console.error(`[mei] "${raw.name}" of ${raw.store} returned a value that is not JSON`)
    }
    let patches: Patch[] = []
    const next: unknown = finishDraft(draft, made => {
      patches = made
    })
    if (patches.length > 0) {
      // The action already wrote the change to its storage.
      store.state = next
      store.rev++
    }
    return { epoch, rev: store.rev, patches, result } as StoreCallReply
  })
  store.queue = run.catch(() => {})
  return run
}

type StoreMessage = {
  id: string
  type: 'store'
  store: string
  name?: string
  input?: unknown
  callId?: string
}
type CallMessage = {
  id: string
  type: 'call'
  module: string
  name: string
  args: string
  files?: RpcFile[]
}
type ShutdownMessage = { type: 'shutdown' }
type IncomingMessage = CallMessage | ShutdownMessage | StoreMessage

// Store requests not answered yet.
const storeAnswers = new Set<Promise<void>>()

async function answerStoreRequest(raw: StoreMessage): Promise<void> {
  try {
    send({ id: raw.id, type: 'result', data: JSON.stringify(await storeRequest(raw)) })
  } catch (err) {
    send({
      id: raw.id,
      type: 'error',
      message: err instanceof Error ? err.message : 'Unknown error'
    })
  }
}

process.on('message', async (raw: IncomingMessage) => {
  // Graceful exit: the parent replaces this process to pick up edited server
  // code. A new process is the only way, because Bun's ESM registry pins what a
  // module imports and the `?t=` buster above covers only the .server.ts itself.
  // Store requests that already arrived are finished and answered first, then each
  // module's `dispose()` runs, so it can close a db handle or a timer. The
  // parent hard-kills us if we take too long.
  if (raw.type === 'shutdown') {
    await Promise.all(storeAnswers)
    for (const [name, mod] of moduleCache) await disposeModule(name, mod)
    // The parent disconnects once it has read every answer. Exiting before that
    // could lose one. It may also be gone already.
    process.on('disconnect', () => process.exit(0))
    send({ type: 'drained' })
    if (!process.connected) process.exit(0)
    return
  }

  if (raw.type === 'store') {
    const answer = answerStoreRequest(raw)
    storeAnswers.add(answer)
    await answer
    storeAnswers.delete(answer)
    return
  }

  if (raw.type === 'call') {
    const { id, module: moduleName, name, args } = raw

    if (!id || !moduleName || !name) {
      send({ id, type: 'error', message: 'Malformed call message' })
      return
    }

    let parsedArgs: unknown[]
    try {
      const files = raw.files ?? []
      const used = new Set<string>()
      parsedArgs = parse(args, {
        MoiFile(index: unknown) {
          if (typeof index !== 'string' || !/^(0|[1-9]\d*)$/.test(index) || used.has(index))
            throw new Error('Invalid file reference')
          const entry = files[Number(index)]
          if (!entry) throw new Error('Missing file')
          used.add(index)
          const file = new File([Bun.file(entry.path)], entry.name, { type: entry.type })
          Object.defineProperties(file, {
            type: { value: entry.type },
            lastModified: { value: entry.lastModified }
          })
          return file
        }
      })
      if (!Array.isArray(parsedArgs) || used.size !== files.length)
        throw new Error('Invalid arguments')
    } catch {
      send({ id, type: 'invalid-arguments' })
      return
    }

    try {
      const mod = await loadModule(moduleName)
      const fn = mod[name]

      if (typeof fn !== 'function') {
        throw new Error(`"${name}" in ${moduleName}.server.ts is not a function`)
      }

      const result = await fn(...parsedArgs)

      send({ id, type: 'result', data: stringify(result) })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      send({ id, type: 'error', message })
    }
  }
})

send({ type: 'ready' })
