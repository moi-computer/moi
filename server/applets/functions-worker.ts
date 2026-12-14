// MEI Functions Worker — child process that loads and executes .server.ts modules.
// Spawned by the main process with IPC. Receives call/reload messages.
import { parse, stringify } from 'devalue'
import { createDraft, enablePatches, finishDraft, type Patch } from 'immer'
import { rename } from 'node:fs/promises'
import { join, resolve, sep } from 'path'

import { isModuleKey, type StoreCallReply, type StoreSnapshot } from '../../lib/store'

enablePatches()

// A server file wraps its store in `defineStore` from `moi/store`. Here it only
// gives the definition back; the browser gets a handle instead (build-applet.ts).
Bun.plugin({
  name: 'moi-store',
  setup(build) {
    build.module('moi/store', () => ({
      exports: { defineStore: (definition: unknown) => definition },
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

async function evictModule(name: string) {
  const mod = moduleCache.get(name)
  if (!mod) return

  // A plain server module exports dispose; a store keeps it in its definition.
  const dispose = mod.dispose ?? (mod.default as { dispose?: unknown } | undefined)?.dispose
  if (typeof dispose === 'function') {
    try {
      await (dispose as () => Promise<void>)()
    } catch (err) {
      console.error(`[mei] dispose error in ${name}.server.ts:`, err)
    }
  }

  moduleCache.delete(name)
}

// Remote stores (docs/remote-store.md). The real state of every store lives
// here, in this worker's memory, next to the module that defines it.
type StoreDefinition = {
  initial?: unknown
  load?: () => unknown
  save?: (state: unknown, patches: Patch[]) => unknown
  dispose?: () => unknown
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

// The default export of a `.server.ts` file that holds a store.
function storeDefinition(name: string, mod: Record<string, unknown>): StoreDefinition {
  const definition = mod.default as Partial<StoreDefinition> | undefined
  if (typeof definition?.actions !== 'object' || definition.actions === null) {
    throw new Error(
      `${name}.server.ts must default-export a store: defineStore({ actions: { … } })`
    )
  }
  if (Object.hasOwn(definition.actions, 'optimistic')) {
    throw new Error(`${name}.server.ts: "optimistic" is a reserved name, not an action`)
  }
  if (definition.save !== undefined && definition.load === undefined) {
    throw new Error(`${name}.server.ts defines save without load`)
  }
  return definition as StoreDefinition
}

// Where Moi keeps the state of a store that defines no load.
const storeFile = (name: string) => join(MEI_DIR, 'data', `${name}.json`)

async function loadStore(name: string, definition: StoreDefinition): Promise<unknown> {
  if (definition.load) return definition.load()
  const file = Bun.file(storeFile(name))
  if (await file.exists()) return file.json()
  if (definition.initial === undefined) {
    throw new Error(`${name}.server.ts must define initial or load`)
  }
  return definition.initial
}

async function saveStore(
  name: string,
  definition: StoreDefinition,
  state: unknown,
  patches: Patch[]
) {
  if (definition.save) return definition.save(state, patches)
  // Own storage without `save`: the actions wrote to it themselves.
  if (definition.load) return
  // Write beside the file and swap, so a crash never leaves half a file.
  const path = storeFile(name)
  await Bun.write(`${path}.tmp`, JSON.stringify(state, null, 2))
  await rename(`${path}.tmp`, path)
}

function openStore(name: string): Promise<Store> {
  const existing = stores.get(name)
  if (existing) return existing
  const opening = (async (): Promise<Store> => {
    const definition = storeDefinition(name, await loadModule(name))
    const state = await loadStore(name, definition)
    if (typeof state !== 'object' || state === null) {
      throw new Error(`${name}.server.ts: the state must be an object or an array`)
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
  if (!isModuleKey(raw.module)) throw new Error(`"${raw.module}" is not a store`)
  const store = await openStore(raw.module)
  const run = store.queue.then(async () => {
    const { epoch, definition } = store
    if (raw.name === undefined)
      return { epoch, rev: store.rev, state: store.state } as StoreSnapshot

    // Own keys only: `constructor` and friends are not actions.
    const action = Object.hasOwn(definition.actions, raw.name)
      ? definition.actions[raw.name]
      : undefined
    if (typeof action !== 'function') {
      throw new Error(`"${raw.name}" is not an action of ${raw.module}`)
    }
    // The action changes a draft. If it throws, the draft is dropped and the
    // real state is untouched.
    const draft = createDraft(store.state as object)
    // Called on `actions`, so one action can call another with `this`.
    const returned: unknown = await action.call(definition.actions, draft, raw.input, {
      callId: raw.callId
    })
    // Copy the result while the draft is alive: it may point into the draft.
    const result = returned === undefined ? undefined : JSON.parse(JSON.stringify(returned))
    let patches: Patch[] = []
    const next: unknown = finishDraft(draft, made => {
      patches = made
    })
    if (patches.length > 0) {
      // Storage first: if saving throws, memory keeps the old state too.
      await saveStore(raw.module, definition, next, patches)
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
  module: string
  name?: string
  input?: unknown
  callId?: string
}
type CallMessage = { id: string; type: 'call'; module: string; name: string; args: string }
type ReloadMessage = { type: 'reload'; modules: string[] }
type ShutdownMessage = { type: 'shutdown' }
type IncomingMessage = CallMessage | ReloadMessage | ShutdownMessage | StoreMessage

process.on('message', async (raw: IncomingMessage) => {
  if (raw.type === 'reload') {
    for (const name of raw.modules) {
      await evictModule(name)
    }
    return
  }

  // Graceful exit. The parent kills this process to pick up edited server code
  // — evicting from moduleCache isn't enough, because a module's own imports
  // are pinned in Bun's ESM registry with no way to invalidate them (the
  // `?t=` buster below only busts the .server.ts itself, one level deep). Run
  // every cached module's `dispose()` first so a hard kill doesn't strand a db
  // handle or timer; the parent hard-kills us if we take too long.
  if (raw.type === 'shutdown') {
    // Let store actions that already started finish and save first.
    for (const opening of stores.values()) await opening.then(store => store.queue).catch(() => {})
    for (const name of [...moduleCache.keys()]) {
      await evictModule(name)
    }
    process.exit(0)
  }

  if (raw.type === 'store') {
    try {
      send({ id: raw.id, type: 'result', data: JSON.stringify(await storeRequest(raw)) })
    } catch (err) {
      send({
        id: raw.id,
        type: 'error',
        message: err instanceof Error ? err.message : 'Unknown error'
      })
    }
    return
  }

  if (raw.type === 'call') {
    const { id, module: moduleName, name, args } = raw

    if (!id || !moduleName || !name) {
      send({ id, type: 'error', message: 'Malformed call message' })
      return
    }

    try {
      const mod = await loadModule(moduleName)
      const fn = mod[name]

      if (typeof fn !== 'function') {
        throw new Error(`"${name}" in ${moduleName}.server.ts is not a function`)
      }

      const parsedArgs = parse(args) as unknown[]
      const result = await fn(...parsedArgs)

      send({ id, type: 'result', data: stringify(result) })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      send({ id, type: 'error', message })
    }
  }
})

send({ type: 'ready' })
