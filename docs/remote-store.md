# Remote store

Status: experimental. Enable it with `moi start --remote-store`
(`bun run dev -- --remote-store` in a checkout). The author guide for agents, with a full
todo example, is [STORE.md](../skill/references/STORE.md).

A remote store is shared state for views and widgets. The owner's machine holds the real
state. Every open window keeps a copy, shows its own changes at once (a guess), and follows
the server.

- All traffic goes through the workspace WebSocket. No HTTP for actions or snapshots.
- Action code is written twice, by hand: once for the server, once for the browser (the
  guess). Nothing is cut out of the server code by a compiler.
- The server owns loading and saving. A browser can only read the state and call actions.
- It rides on the socket and the code layout that collab already uses.

## What an applet author writes

Two files per store, with the same base name, next to the view or widget that uses them.
For `.moi/views/todo.tsx`:

| File                   | Runs in        | Holds                                     |
| ---------------------- | -------------- | ----------------------------------------- |
| `todo.store.server.ts` | owner's worker | the store: its storage and its actions    |
| `todo.store.ts`        | every browser  | `createStore` and the guesses for actions |

The server file default-exports one object. It is the single place that says what the
store is:

```ts
import type { StoreServer } from 'moi/store'

export type TodoState = { items: { id: string; text: string; done: boolean }[] }

export default {
  initial: { items: [] },
  actions: {
    add(state, input: { text: string }) {
      const id = crypto.randomUUID() // made on the server only
      state.items.push({ id, text: input.text, done: false })
      return id
    }
  }
} satisfies StoreServer<TodoState>
```

```ts
import { createStore } from 'moi/store'

import server from './todo.store.server'

export const todos = createStore(server, {
  add(state, input, ctx) {
    state.items.push({ id: ctx.callId, text: input.text, done: false })
  }
})
```

| Key       | Meaning                                                                      |
| --------- | ---------------------------------------------------------------------------- |
| `actions` | The only things a browser can call: `(state, input, ctx)`, changing a draft. |
| `initial` | First state of a store that Moi keeps itself in `.moi/data/<store>.json`.    |
| `load`    | Own storage: read the state. Moi calls it when the store is first needed.    |
| `save`    | Own storage: `save(state, patches)`. Moi calls it after every change.        |
| `dispose` | Runs before the worker reloads the code.                                     |

- A store defines `load` and `save` together, or neither. With neither, Moi reads and
  writes the JSON file itself and starts from `initial`.
- An action only changes `state`. It never writes to storage, so a refused action leaves
  no trace, and memory and storage cannot drift apart.
- `input` is one JSON value from the caller. `ctx.callId` is the same string in the guess
  and in the server action of one call. `input` and `ctx` can be left out.
- The server action may return a JSON value; the caller's promise resolves with it. It
  throws to refuse; the promise rejects with the message.
- A guess is optional: without it the change shows when the server answers.

`scanSources` skips `*.store.ts`, as it skips `*.server.ts`, so the browser half of a
store is not listed as a view.

### How the build treats a store file

A `.store.server.ts` file goes through the same `.server` import rule as other server
files, with two differences:

- The export check wants one default export instead of "only async functions".
- The browser gets `export default { __store: 'views/todo.store' }` instead of one RPC
  stub per function. Action names are not needed at build time: `createStore` returns a
  proxy, and the types come from the server file.

The store's module key ends with `.store`. The HTTP route `/rpc/*` does not accept a dot
in a module key, and the file has no function exports, so nothing in a store can be called
around the queue.

### Public API (`moi/store`)

```ts
type StoreContext = { callId: string }

// Each action `name(state, input, ctx) => R` becomes `store.name(input) => Promise<R>`.
// The promise rejects when the server refuses the call or the connection is lost.
function createStore(server, guesses?): Store<State> & Actions

// State on screen (confirmed state plus guesses). Without a selector, T is the whole state.
type StoreView<T> =
  | { loaded: false; data: undefined; syncError?: string }
  | { loaded: true; data: T; syncError?: string }
function useStore<S, T = S>(store: Store<S>, select?: (state: S) => T): StoreView<T>

type StoreConnection = 'connecting' | 'open' | 'closed'
function useStoreConnection(store: Store<unknown>): StoreConnection

// Pending and error state of one action, kept in this hook instance.
// `run` never throws: a refusal lands in `error` and `run` resolves with undefined.
function useAction(action): { run; isPending: boolean; error?: string }
```

The exact types are in `server/applets/declarations/store.d.ts`.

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
- `syncError` is set when the store cannot be read at all: loading failed on the server,
  or the feature flag is off. A refused action is not a sync error; it rejects its promise.

## How one call runs

Example: window A calls `todos.add({ text: 'Milk' })`.

1. Window A makes a `callId`, puts the call into its list of waiting calls, and runs the
   guess on its copy. The row shows at once with `id = callId`.
2. Window A sends `store:call` on the workspace socket.
3. The Moi server passes the call to the workspace's functions worker.
4. The worker runs calls of one store one at a time. It runs the server action on a draft
   of the real state and gets the patches.
5. If there are patches: the worker saves the new state (the store's `save`, or the JSON
   file), then keeps it and raises `rev` by one. If the action or the save throws,
   nothing is kept.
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
                                                                        load / save / actions
```

The server side is a relay: it checks the message shape, calls the worker, publishes the
change to the topic `store:<workspaceId>:<store>`, and answers the caller. All state and
all store logic are in the worker, next to the author's code. The main process keeps no
store state.

Worker restarts (code change, env change, 10 minutes idle, server restart) lose the state in
memory. The next open or call loads the state again and makes a new `epoch`. Windows notice
the new epoch on the next message and ask for a snapshot. After a code change the applet
bundle is rebuilt and reloaded anyway, which opens the store again.

### Files

| File                                                                                 | Change                                                                        | Size (about) |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------ |
| `lib/experimental.ts`                                                                | New. Flag registry, from the recipe.                                          | 15 lines     |
| `server/app-config.ts`, `lib/types.ts`                                               | `experimental` in config and client config.                                   | 20 lines     |
| `server/cli/commands/start.ts`                                                       | Experiment args, pass to child.                                               | 25 lines     |
| `server/cli/server.ts`                                                               | `spawnServer` forwards the flags.                                             | 10 lines     |
| `client/api/app-config.ts`                                                           | Default flags.                                                                | 2 lines      |
| `lib/store.ts`                                                                       | New. Message types and one guard for client messages.                         | 50 lines     |
| `server/applets/functions-worker.ts`                                                 | New `store` message: load, queue, run with Immer, save.                       | 60 lines     |
| `server/applets/functions.ts`                                                        | `callStore()`, reuses `callInSlot` with the new message.                      | 20 lines     |
| `server/applets/store.ts`                                                            | New. Relay between socket and worker.                                         | 60 lines     |
| `server/web.ts`                                                                      | One branch in the `workspace` channel, behind the flag.                       | 8 lines      |
| `server/applets/runtime/store.ts`                                                    | New. `createStore`, hooks, `useAction`, calls `bridge.store`.                 | 60 lines     |
| `server/applets/build-applet.ts`                                                     | Resolve `moi/store`; default-export check and name-only stub for store files. | 20 lines     |
| `server/applets/dependencies.ts`                                                     | `scanSources` skips `*.store.ts`.                                             | 1 line       |
| `server/applets/declarations/store.d.ts`                                             | New. Public types.                                                            | 40 lines     |
| `client/features/store/`                                                             | New. Store client, hub, and the hook that attaches the socket.                | 200 lines    |
| `client/app/routes/workspace-route.tsx`                                              | Attach the workspace socket to the hub.                                       | 3 lines      |
| `server/skills/template.ts`, `lib/moi-context.ts`, `server/sessions/send-message.ts` | Install `STORE.md` and tell the agent its path.                               | 20 lines     |
| `client/features/applets/applet-runtime.ts`                                          | `store` on the bridge when the flag is on.                                    | 5 lines      |
| `skill/references/STORE.md`, `docs/`                                                 | Author guide; this file becomes the feature doc.                              | docs         |
| `package.json`                                                                       | Add `immer`.                                                                  | 1 line       |

Immer gives patches on the server, structural sharing in the browser, and async actions,
so there is no hand-written diff or patch code. It is the only new dependency.

## Feature flag

Follow [experimental features](experimental-features.md): restore `lib/experimental.ts`
with one entry, `remoteStore: false`. The flag is `moi start --remote-store`.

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
  If the action finishes later, its change still arrives as a normal `store:change`.
- An action must not write to storage. Only the save step writes, so a refused call leaves no trace.
- Return plain values from a action, not parts of `state` (a draft is not valid after the call).
- `moi call-server-fn` does not call store actions.

## Decisions

- One default-exported definition per store on the server; storage hooks are not exports.
- Storage: Moi's JSON file by default, or the store's own `load` and `save`.
- Actions take one `input` value plus an optional `ctx`.
- Store files live next to the view or widget.
- Immer makes and applies the patches.
- `useStore` returns `{ data, loaded, syncError }`; connection state has its own hook.

## Later

- **Trusted caller identity.** The server action gets `ctx.identityId` (for `authorId`, or
  "only the author may remove"). It needs a small lookup into the collab connection of the
  same socket, and it is empty outside Cloud mode.
