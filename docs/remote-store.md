# Remote store

Status: experimental. Enable it with `moi start --experimental-remote-store`
(`bun run dev -- --experimental-remote-store` in a checkout). The author guide for agents
is [STORE.md](../skill/references/STORE.md).

A remote store is shared state for views and widgets. The owner's machine holds the real
state. Every open window keeps a copy, shows its own changes at once (a guess), and follows
the server. This spec keeps the ideas of "How the synced store works" and changes five things:

1. All traffic goes through the workspace WebSocket. No HTTP for actions or snapshots.
2. Mutation code is written twice, by hand: once for the server, once for the browser.
   Nothing is cut out of the server code by a compiler.
3. The feature is behind `moi start --remote-store`.
4. It rides on the socket and the code layout that collab already uses.
5. Small code: no store compiler, no hand-written diff, no revision buffer, no epochs timer.

## Is the `.server.ts` pipeline enough?

Yes. No store-specific transpiling is needed. What exists today already does the job:

- The build plugin turns `import * as server from './todo.store.server'` into stubs made by
  `rpc(moduleKey, fnName)`, and records the module for worker reload.
- `validateServerExports` checks that every export is an async function. Store files pass.
- The functions worker loads `.server.ts` modules by module key.

One small change is needed: the stub must show which module and function it stands for, so
the store can send the call over the socket instead of HTTP. That is one line in
`server/applets/runtime/rpc.ts`:

```ts
return Object.assign(call, { __rpc: { module, name } })
```

A store module is marked by its file name: `<name>.store.server.ts`. Its module key ends with
`.store` (for example `views/todo.store`). Two things follow for free:

- The worker accepts store calls only for keys that end with `.store`.
- The HTTP route `/rpc/*` cannot reach a store module, because `parseFunctionPath` does not
  allow a dot in a module key. So nobody can call `save` or a mutator around the queue.

## What an applet author writes

Two files per store, with the same base name, next to the view or widget that uses them,
like `.server.ts` files today. For `.moi/views/todo.tsx`:

| File                   | Runs in        | Holds                                |
| ---------------------- | -------------- | ------------------------------------ |
| `todo.store.server.ts` | owner's worker | `load`, `save`, real mutators        |
| `todo.store.ts`        | every browser  | types, guess mutators, `createStore` |

The applets list must not show `todo.store.ts` as a view. `scanSources` already skips
`*.server.ts` and gets one more rule: skip `*.store.ts`.

Every mutator has the same shape on both sides: `(state, input, ctx)`.

- `state` is a draft. Change it in place.
- `input` is one JSON value from the caller.
- `ctx.callId` is the same string on the client and on the server for one call. `ctx` is
  the last parameter: a mutator that does not need it does not declare it. The caller
  never passes it.
- The server mutator may return a JSON value. The caller's promise resolves with it.
- Throw to refuse. Nothing changes and the caller's promise rejects with the message.

Reserved export names in the server file: `load`, `save`, `dispose`. Every other export is a
mutator. The agent writes `load` and `save` for the storage it picked: a JSON file, SQLite,
or another database. Moi does not store the state itself. A guess mutator is optional: without it the change shows when the server answers.

### Todo example

`.moi/views/todo.store.server.ts`

```ts
import { mkdir } from 'node:fs/promises'

export type Todo = { id: string; text: string; done: boolean }
export type TodoState = { items: Todo[] }
type Ctx = { callId: string }

const FILE = '.moi/data/todo.json'

// Called once when the worker first needs the store.
export async function load(): Promise<TodoState> {
  const file = Bun.file(FILE)
  return (await file.exists()) ? await file.json() : { items: [] }
}

// Called after every mutator that changed something, before anyone sees the change.
export async function save(state: TodoState) {
  await mkdir('.moi/data', { recursive: true })
  await Bun.write(FILE, JSON.stringify(state, null, 2))
}

export async function add(state: TodoState, input: { text: string }, _ctx: Ctx) {
  const text = input.text.trim()
  if (!text) throw new Error('Text is empty')
  const id = crypto.randomUUID() // made on the server only
  state.items.push({ id, text, done: false })
  return id
}

export async function setDone(state: TodoState, input: { id: string; done: boolean }) {
  const item = state.items.find(item => item.id === input.id)
  if (!item) throw new Error('Task not found')
  item.done = input.done
}

export async function rename(state: TodoState, input: { id: string; text: string }) {
  const item = state.items.find(item => item.id === input.id)
  if (!item) throw new Error('Task not found')
  item.text = input.text
}

export async function remove(state: TodoState, input: { id: string }) {
  state.items = state.items.filter(item => item.id !== input.id)
}
```

`.moi/views/todo.store.ts`

```ts
import { createStore } from 'moi/store'
import * as server from './todo.store.server'

export type { Todo, TodoState } from './todo.store.server'

export const todos = createStore({
  server,
  // Guesses. Same names as on the server, sync, browser code only.
  client: {
    add(state, input, ctx) {
      // The real id is made on the server. The call id is a stable stand-in:
      // the guess can run many times and must give the same row each time.
      state.items.push({
        id: ctx.callId,
        text: input.text.trim(),
        done: false
      })
    },
    setDone(state, input) {
      const item = state.items.find(item => item.id === input.id)
      if (item) item.done = input.done
    },
    rename(state, input) {
      const item = state.items.find(item => item.id === input.id)
      if (item) item.text = input.text
    },
    remove(state, input) {
      state.items = state.items.filter(item => item.id !== input.id)
    }
  }
})
```

`.moi/views/todo.tsx`

```tsx
import { useState } from 'react'
import { useAction, useStore, useStoreConnection } from 'moi/store'
import { PresenceAvatars, PresenceGroup } from 'moi/collab'
import { todos } from './todo.store'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Input } from '../ui/input'

export default function TodoView() {
  const { data: items, loaded, syncError } = useStore(todos, state => state.items)
  const [text, setText] = useState('')
  const add = useAction(todos.add) // add.isPending and add.error belong to this form

  if (syncError) return <p className="text-destructive">{syncError}</p>
  if (!loaded) return <p>Loading</p>

  return (
    <div className="flex flex-col gap-2 p-4">
      <form
        className="flex gap-2"
        onSubmit={event => {
          event.preventDefault()
          setText('')
          void add.run({ text }) // never throws; a refusal shows in add.error
        }}
      >
        <Input value={text} onChange={event => setText(event.target.value)} aria-label="New task" />
        <AddButton />
      </form>
      {add.error && <p className="text-destructive">{add.error}</p>}
      <PresenceGroup id="todos">
        {items.map(item => (
          <PresenceAvatars key={item.id} id={item.id}>
            <div className="flex items-center gap-2">
              <Checkbox
                checked={item.done}
                onCheckedChange={done => void todos.setDone({ id: item.id, done: done === true })}
              />
              <Input
                defaultValue={item.text}
                aria-label="Task"
                onBlur={event => void todos.rename({ id: item.id, text: event.target.value })}
              />
              <Button variant="ghost" onClick={() => void todos.remove({ id: item.id })}>
                Remove
              </Button>
            </div>
          </PresenceAvatars>
        ))}
      </PresenceGroup>
    </div>
  )
}

// Only this button renders again when the connection drops or comes back.
function AddButton() {
  const connection = useStoreConnection(todos)
  return (
    <Button type="submit" disabled={connection !== 'open'}>
      Add
    </Button>
  )
}
```

The other actions are called directly: `todos.setDone(...)` is a plain async function and
also works outside React.

The store and collab work side by side here: the store carries the tasks, presence shows who
has focus in which row. Neither needs code for the other.

### Storage in a database

`load` and `save` are the only place that touches storage, so the same store works with a
database. `save(state, patches)` gets the new state and the Immer patches of this call.
A small store can write everything in one transaction:

```ts
import { Database } from 'bun:sqlite'

const db = new Database('.moi/data/todo.sqlite')
db.run(
  'CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, text TEXT, done INTEGER, position INTEGER)'
)

export async function load(): Promise<TodoState> {
  const rows = db.query('SELECT id, text, done FROM todos ORDER BY position').all() as {
    id: string
    text: string
    done: number
  }[]
  return { items: rows.map(row => ({ ...row, done: row.done === 1 })) }
}

export async function save(state: TodoState) {
  db.transaction(() => {
    db.run('DELETE FROM todos')
    const insert = db.prepare('INSERT INTO todos VALUES (?, ?, ?, ?)')
    state.items.forEach((item, position) =>
      insert.run(item.id, item.text, item.done ? 1 : 0, position)
    )
  })()
}

export async function dispose() {
  db.close()
}
```

A bigger table reads `patches` and writes only the rows they name. If `save` throws, the
call is refused and the state in memory stays as it was, so memory and storage do not drift.

### Public API (`moi/store`)

```ts
type Ctx = { callId: string }

// S comes from the return type of server.load.
// Each mutator `name(state, input, ctx) => Promise<R>` becomes `store.name(input) => Promise<R>`.
// The promise rejects when the server refuses the call or the connection is lost.
export function createStore<Server>(definition: {
  server: Server
  client?: Partial<GuessMutators<Server>>
}): StoreHandle<Server>

// State on screen (confirmed state plus guesses). Without a selector, T is the whole state.
export type StoreView<T> =
  | { loaded: false; data: undefined; syncError?: string }
  | { loaded: true; data: T; syncError?: string }
export function useStore<S, T = S>(store: StoreHandle<S>, select?: (state: S) => T): StoreView<T>

export type StoreConnection = 'connecting' | 'open' | 'closed'
export function useStoreConnection(store: StoreHandle<unknown>): StoreConnection

// Pending and error state of one action, kept in this hook instance.
// `run` never throws: a refusal lands in `error` and `run` resolves with undefined.
export function useAction<Input, Result>(
  action: (input: Input) => Promise<Result>
): {
  run: (input: Input) => Promise<Result | undefined>
  isPending: boolean
  error?: string
}
```

`createStore` only makes a handle. It runs when the module is loaded, before the host
attaches the bridge, so it connects on first use (`useStore` or a call).

What makes a component render again:

- `useStore` renders again only when the selected value changes (compared by reference),
  or when `loaded` or `syncError` changes. Immer keeps untouched parts of the state as the
  same objects, so a selector for one part is not woken by a change in another part.
- A connection change alone renders nothing in `useStore`. Only components that call
  `useStoreConnection` render again.
- `loaded` never goes back to `false`. During a reconnect the last known data stays on
  screen, so forms are not unmounted and text typed in inputs is kept.
- After a reconnect the snapshot replaces the state only if its `epoch` or `rev` differs
  from what the window has. If nothing changed while offline, nothing renders.
- `syncError` is set when the store cannot be read at all: `load` threw on the server, or
  the feature flag is off. A refused action is not a sync error; it rejects its promise.

## How one call runs

Example: window A calls `todos.add({ text: 'Milk' })`.

1. Window A makes a `callId`, puts the call into its list of waiting calls, and runs the
   guess on its copy. The row shows at once with `id = callId`.
2. Window A sends `store:call` on the workspace socket.
3. The Moi server passes the call to the workspace's functions worker.
4. The worker runs calls of one store one at a time. It runs the server mutator on a draft
   of the real state and gets the patches.
5. If there are patches: the worker calls `save(next, patches)`, then keeps `next` and raises `rev`
   by one. If the mutator or `save` throws, nothing is kept.
6. The Moi server publishes `store:change` (with `callId`) to every window that opened the
   store, window A too. Then it sends `store:result` to window A only.
7. Each window applies the patches to its confirmed state. Window A sees its own `callId`
   in the change and drops the waiting call in the same step, so the guess row is replaced
   by the real row without a blink.
8. `store:result` resolves or rejects the promise in window A. If the call changed nothing
   or was refused, this message is what drops the waiting call.

State on screen = confirmed state + the guess of each waiting call, in order. It is rebuilt
after every message. A guess that throws is skipped.

## Messages

All on the existing workspace socket `${apiBase}/events`. Names start with `store:`.

| Direction        | Message          | Fields                                           |
| ---------------- | ---------------- | ------------------------------------------------ |
| window to server | `store:open`     | `store`                                          |
| window to server | `store:call`     | `store`, `callId`, `name`, `input`               |
| window to server | `store:close`    | `store`                                          |
| server to window | `store:snapshot` | `store`, then `epoch`, `rev`, `state` or `error` |
| server to all    | `store:change`   | `store`, `epoch`, `rev`, `patches`, `callId`     |
| server to window | `store:result`   | `store`, `callId`, then `result` or `error`      |

- `store` is the module key, for example `views/todo.store`.
- `epoch` is a random string made when the worker loads the store. `rev` starts at 0.
- `patches` are Immer patches (`op`, `path`, `value`).
- Values are plain JSON. No `Date`, `Map`, `Set`.

Window rules:

- `store:snapshot` with my `epoch` and `rev`: ignore. Otherwise replace the confirmed
  state and take its `epoch` and `rev`. With `error`: set `syncError`.
- `store:change` with my `epoch` and `rev + 1`: apply. With my `epoch` and an old `rev`:
  ignore. Anything else: send `store:open` again.
- Socket opens (first time or after a drop): send `store:open` for every store in use.
- Socket closes: reject every waiting call with "Connection lost" and drop its guess.
  Calls are never sent twice, so an action cannot run twice.
- Call while the socket is closed: rejects at once. No offline queue in the first version.

One socket keeps messages in order, so the window needs no buffer and no timers.

The server handles `store:close`, but the browser does not send it yet: a window stays
subscribed to a store until its socket closes.

## Where the code lives

```text
browser                               owner's Moi server              functions worker
-------                               ------------------              ----------------
applet bundle
  todo.store.ts (guesses)
  moi/store runtime (thin)
        | bridge.store
host: client/features/store           web.ts, 'workspace' channel
  store client per (workspace,store)    | store:* messages
  uses the workspace socket  <------>  server/applets/store.ts  <-->  store part of
                                         relay + pub/sub topic  IPC   functions-worker.ts
                                                                        state, rev, queue,
                                                                        load / save / mutators
```

The server side is a relay: it checks the message shape, calls the worker, publishes the
change to the topic `store:<workspaceId>:<store>`, and answers the caller. All state and
all store logic are in the worker, next to the author's code. The main process keeps no
store state.

Worker restarts (code change, env change, 10 minutes idle, server restart) lose the state in
memory. The next open or call runs `load()` again and makes a new `epoch`. Windows notice
the new epoch on the next message and ask for a snapshot. After a code change the applet
bundle is rebuilt and reloaded anyway, which opens the store again.

### Files

| File                                                                                 | Change                                                         | Size (about) |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------ |
| `lib/experimental.ts`                                                                | New. Flag registry, from the recipe.                           | 15 lines     |
| `server/app-config.ts`, `lib/types.ts`                                               | `experimental` in config and client config.                    | 20 lines     |
| `server/cli/commands/start.ts`                                                       | `--experimental-*` args, pass to child.                        | 25 lines     |
| `server/cli/server.ts`                                                               | `spawnServer` forwards the flags.                              | 10 lines     |
| `client/api/app-config.ts`                                                           | Default flags.                                                 | 2 lines      |
| `lib/store.ts`                                                                       | New. Message types and one guard for client messages.          | 50 lines     |
| `server/applets/functions-worker.ts`                                                 | New `store` message: load, queue, run with Immer, save.        | 60 lines     |
| `server/applets/functions.ts`                                                        | `callStore()`, reuses `callInSlot` with the new message.       | 20 lines     |
| `server/applets/store.ts`                                                            | New. Relay between socket and worker.                          | 60 lines     |
| `server/web.ts`                                                                      | One branch in the `workspace` channel, behind the flag.        | 8 lines      |
| `server/applets/runtime/rpc.ts`                                                      | Stub shows `__rpc`.                                            | 1 line       |
| `server/applets/runtime/store.ts`                                                    | New. `createStore`, hooks, `useAction`, calls `bridge.store`.  | 60 lines     |
| `server/applets/build-applet.ts`                                                     | Resolve `moi/store` to the runtime file.                       | 4 lines      |
| `server/applets/dependencies.ts`                                                     | `scanSources` skips `*.store.ts`.                              | 1 line       |
| `server/applets/declarations/store.d.ts`                                             | New. Public types.                                             | 40 lines     |
| `client/features/store/`                                                             | New. Store client, hub, and the hook that attaches the socket. | 200 lines    |
| `client/app/routes/workspace-route.tsx`                                              | Attach the workspace socket to the hub.                        | 3 lines      |
| `server/skills/template.ts`, `lib/moi-context.ts`, `server/sessions/send-message.ts` | Install `STORE.md` and tell the agent its path.                | 20 lines     |
| `client/features/applets/applet-runtime.ts`                                          | `store` on the bridge when the flag is on.                     | 5 lines      |
| `skill/references/STORE.md`, `docs/`                                                 | Author guide; this file becomes the feature doc.               | docs         |
| `package.json`                                                                       | Add `immer`.                                                   | 1 line       |

Immer gives patches on the server, structural sharing in the browser, and async mutators,
so there is no hand-written diff or patch code. It is the only new dependency.

## Feature flag

Follow [experimental features](experimental-features.md): restore `lib/experimental.ts`
with one entry, `remoteStore: false`. The flag is `moi start --experimental-remote-store`.

- Server gate: `web.ts` ignores `store:*` messages when the flag is off. The worker is
  never asked, so no store is loaded and nothing is saved.
- Browser gate: the host puts `store` on the applet bridge only when
  `useAppConfig().experimental.remoteStore` is true. Without it `moi/store` warns once,
  `useStore` returns `undefined`, and calls reject. Same fallback style as `moi/collab`.
- While the flag is on, `.moi/store.d.ts` is written with the other applet types,
  `STORE.md` is installed with the workspace skill, and the agent is told its path in the
  chat context. This follows what collab does in Cloud mode.

## Collab integration

| Point       | How                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| Transport   | Same `${apiBase}/events` socket. Remote members reach the owner through Batiok as they do for presence. No new route. |
| Local use   | The socket exists in local mode too, so two tabs on one machine sync without Cloud.                                   |
| Code layout | Same pattern as collab: thin runtime in the bundle, real client in the host, joined by the bridge.                    |
| Presence    | Works next to the store with no glue (see the todo view).                                                             |
| Who did it  | Not in the first version. See "Later".                                                                                |

To verify before coding: Batiok must pass unknown message types on the events socket in
both directions. If it filters by type, it needs the `store:` prefix added.

## Limits of the first version

- The whole state is in the worker's memory and goes to every window that opens the store.
  Good for hundreds of records.
- Last call wins. No merge of text typed by two people.
- No offline queue. A call needs an open socket.
- A call that waits longer than 30 seconds rejects in the window (the worker call timeout).
  If the mutator finishes later, its change still arrives as a normal `store:change`.
- A mutator must not write to storage. Only `save` writes, so a refused call leaves no trace.
- Return plain values from a mutator, not parts of `state` (a draft is not valid after the call).
- `moi call-server-fn` does not call store mutators.

## Decisions

- Storage: the agent writes `load` and `save`, for files or a database.
- Mutators take one `input` value plus an optional `ctx`.
- `useStore` returns `{ data, loaded, syncError }`; connection state has its own hook.
- Store files live next to the view or widget.
- Immer makes and applies the patches.

## Later

- **Trusted caller identity.** The server mutator gets `ctx.identityId` (for `authorId`, or
  "only the author may remove"). It needs a small lookup into the collab connection of the
  same socket, and it is empty outside Cloud mode.
