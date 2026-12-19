# Remote store

The author guide for agents, with a full todo example, is
[STORE.md](../skill/references/STORE.md). Agent-facing text (the skill, `.moi/store.d.ts`,
the chat context, runtime messages) calls a remote store a **live store** and a guess an
**optimistic update**. This document and the code keep the internal names.

A remote store is shared state for views and widgets. The owner's machine holds the real
state. Every open window keeps a copy, shows its own changes at once (a guess), and follows
the server.

- All traffic goes through the workspace WebSocket. No HTTP for actions or snapshots.
- Action code is written twice, by hand: once for the server, once for the browser (the
  guess). Nothing is cut out of the server code by a compiler.
- The server owns the storage. A browser can only read the state and call actions.
- It rides on the socket and the code layout that collab already uses.

## What an applet author writes

One server file per store, next to the view or widget that uses it. The applet imports
its default export and uses it as the store. A file can also export several stores by name,
but the author guide recommends one. For `.moi/views/todo.tsx`:

| ---------------------- | -------------- | ----------------------------------------- |
| `todo.server.ts` | owner's worker | the store: its storage and its actions |
| `todo.tsx` | every browser | the import, and the guesses for actions |

The server file default-exports one `defineStore(...)`. It is the single place that says what the
store is:

```ts
import { defineStore } from 'moi/store'

export type TodoState = { items: { id: string; text: string; done: boolean }[] }

export default defineStore({
  load: (): TodoState => ({ items: readRows() }),
  actions: {
    add(state, input: { text: string }) {
      const id = crypto.randomUUID() // made on the server only
      insertRow(id, input.text)
      state.items.push({ id, text: input.text, done: false })
      return id
    }
  }
})
```

```ts
import todos from './todo.server'

todos.optimistic({
  add(state, input, ctx) {
    state.items.push({ id: ctx.callId, text: input.text, done: false })
  }
})
```

| Key       | Meaning                                                                      |
| --------- | ---------------------------------------------------------------------------- |
| `actions` | The only things a browser can call: `(state, input, ctx)`, changing a draft. |
| `load`    | Required. Reads the state from the store's storage when first needed.        |

- Moi stores nothing itself. The store has its own storage, such as a database or a JSON
  file: `load` reads it, and the actions write to it themselves: check the input, write,
  then make the same change to `state`.
- `input` is one JSON value from the caller. `ctx.callId` is the same string in the guess
  and in the server action of one call. `input` and `ctx` can be left out.
- The server action may return a JSON value; the caller's promise resolves with it. It
  throws to refuse; the promise rejects with the message.
- A guess is optional: without it the change shows when the server answers.

### How the build treats a store file

A store is an export of a `.server.ts` file made with `defineStore`. It goes through the same
`.server` import rule as other server files, with two differences:

- The export check (`server/applets/server-exports.ts`) reads the syntax tree and never runs
  the file. It sorts exports into async functions, stores (a direct call of `defineStore`
  imported from `moi/store`), and types, which it skips. It also skips `export * from`. Any
  other export fails the build: named re-exports, sync functions, and a default export that
  is not a store.
- For a store the browser gets `__store('views/todo')`, a handle from the `moi/store`
  runtime. Action names are not needed at build time: the handle is a proxy, and the types
  come from the server file.

In the worker, `moi/store` is a virtual module whose `defineStore` marks the definition as a
store and gives it back. Only a marked export opens as a store. `defineStore` also sets the
types: the export is typed as what the browser gets, so an applet needs no second step to
make a store. `optimistic` is a reserved name; the worker refuses a store with an action of that name.

A default store is named by the module key of its file: `views/todo`. A store exported by
name adds that name: `views/todo#tags`. `#` cannot be in a module key, so the two never
clash. Each store has its own state, `epoch`, `rev`, and queue, also next to others in one
file. A store has one name only: the build refuses to export it twice, and
`views/todo#default` is not valid, because each name would load its own copy of the state.

A store has no `dispose` hook. The worker exits when the server code changes, after 10 minutes
idle, and when the env changes, and the system then closes its files and databases. Before
that it finishes and answers the store requests it already has, then calls the `dispose`
function of each server file that exports one, all within 2 seconds. Actions write to the
storage themselves, so nothing is left to save at that point.

RPC reaches only the named function exports of a module, and a store is an object, so
nothing in a store can be called around the queue. Named functions in the same file are
plain server functions: they run outside the queue and must not touch the store's state.

### Public API (`moi/store`)

```ts
type StoreContext = { callId: string }

// Each action `name(state, input, ctx) => R` becomes `store.name(input) => Promise<R>`.
// The promise rejects when the server refuses the call or the connection is lost.
// `optimistic(guesses)` adds the browser versions of the actions.
function defineStore(definition): Store<State> & Actions & { optimistic }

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

The handle is made when the module is loaded, before the host attaches the bridge, so it
connects on first use (`useStore` or a call).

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
- `syncError` is set when the store cannot be read at all: loading failed on the server.
  A refused action is not a sync error; it rejects its promise.

## How one call runs

Example: window A calls `todos.add({ text: 'Milk' })`.

1. Window A makes a `callId`, puts the call into its list of waiting calls, and runs the
   guess on its copy. The row shows at once with `id = callId`.
2. Window A sends `store:call` on the workspace socket.
3. The Moi server passes the call to the workspace's functions worker.
4. The worker runs calls of one store one at a time. It runs the server action on a draft
   of the real state and gets the patches.
5. If there are patches: the worker keeps the new state and raises `rev` by one. The
   action already wrote the change to its storage. If the action throws, nothing is kept
   in memory.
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
| server to window | `store:snapshot` | `store`, then `epoch`, `rev`, `state` or `error` |
| server to all    | `store:change`   | `store`, `epoch`, `rev`, `patches`, `callId`     |
| server to window | `store:result`   | `store`, `callId`, then `result` or `error`      |

- `store` is the store's name, for example `views/todo` or `views/todo#tags`.
- `epoch` is a random string made when the worker loads the store. `rev` starts at 0.
- `patches` are Immer patches (`op`, `path`, `value`).
- Values are plain JSON. No `Date`, `Map`, `Set`.

Window rules:

- `store:snapshot` with my `epoch` and `rev`: ignore. Otherwise replace the confirmed
  state and take its `epoch` and `rev`. With `error`: set `syncError`.
- `store:change` with my `epoch` and `rev + 1`: apply. With my `epoch` and an old `rev`:
  ignore. Anything else: send `store:open` again, unless one is already on its way. Then
  only remember the newest such change, and send `store:open` once more if the snapshot
  that arrives is older than it or has another `epoch`.
- Socket opens (first time or after a drop): send `store:open` for every store in use.
- Socket closes: reject every waiting call with "Connection lost" and drop its guess.
  Calls are never sent twice, so an action cannot run twice.
- Call while the socket is closed: rejects at once. No offline queue in the first version.

One socket keeps messages in order, so the window needs no buffer and no timers.

There is no close message: a window stays subscribed to a store until its socket closes.

## Where the code lives

```text
browser                               owner's Moi server              functions worker
-------                               ------------------              ----------------
applet bundle
  todo.tsx (guesses)
  moi/store runtime (thin)
        | bridge.storeHub
host: client/features/store           web.ts, 'workspace' channel
  store client per (workspace,store)    | store:* messages
  uses the workspace socket  <------>  server/applets/store.ts  <-->  store part of
                                         relay + pub/sub topic  IPC   functions-worker.ts
                                                                        state, rev, queue,
                                                                        load / actions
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

- `lib/store.ts`: New. Message types and one guard for client messages.
- `server/applets/functions-worker.ts`: New `store` message: load, queue, run with Immer.
- `server/applets/functions.ts`: `callStore()`, reuses `callInSlot` with the new message.
- `server/applets/store.ts`: New. Relay between socket and worker.
- `server/web.ts`: One branch in the `workspace` channel.
- `server/applets/runtime/store.ts`: New. The store handle, hooks, `useAction`, calls `bridge.storeHub`.
- `server/applets/build-applet.ts`: Resolve `moi/store`; each store in a `.server.ts` file becomes a name-only stub.
- `server/applets/server-exports.ts`: New. Sorts the exports of a server file by its syntax tree.
- `server/applets/declarations/store.d.ts`: New. Public types.
- `client/features/store/`: New. Store client, hub, and the hook that attaches the socket.
- `client/app/routes/workspace-route.tsx`: Attach the workspace socket to the hub.
- `server/skills/template.ts`, `lib/moi-context.ts`, `server/sessions/send-message.ts`: Install `STORE.md` and tell the agent its path.
- `client/features/applets/applet-runtime.ts`: `store` on the bridge.
- `skill/references/STORE.md`, `docs/`: Author guide; this file becomes the feature doc.
- `package.json`: Add `immer`.

Immer gives patches on the server, structural sharing in the browser, and async actions,
so there is no hand-written diff or patch code. It is the only new dependency.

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
  Good for thousands of records.
- Last call wins. No merge of text typed by two people.
- No offline queue. A call needs an open socket.
- A call that waits longer than 30 seconds rejects in the window (the worker call timeout).
  If the action finishes later, the worker keeps its change but no `store:change` is sent.
  Windows catch up on the next change: its `rev` does not fit, so they ask for a snapshot.
- An action writes to storage itself. It must do so after all checks and before it changes `state`, so a refused call leaves no trace.
- Return plain values from a action, not parts of `state` (a draft is not valid after the call).
- `moi call-server-fn` does not call store actions.

## Decisions

- One `defineStore` definition per store on the server; storage hooks are not exports. The default export is the recommended place; named exports allow several stores in one file.
- Storage: always the store's own. `load` reads it and the actions write to it. Moi keeps no state file, and there is no `save` hook.
- Actions take one `input` value plus an optional `ctx`.
- Store files live next to the view or widget.
- Immer makes and applies the patches.
- `useStore` returns `{ data, loaded, syncError }`; connection state has its own hook.

## Later

- **Trusted caller identity.** The server action gets `ctx.identityId` (for `authorId`, or
  "only the author may remove"). It needs a small lookup into the collab connection of the
  same socket, and it is empty outside Cloud mode.
