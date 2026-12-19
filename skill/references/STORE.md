# Live store

A live store holds shared applet data for a workspace. Everyone who has the applet open can
change the same data and sees each other's changes in real time: a shared task list, a
board, a vote. Moi provides the connection; there is nothing to set up. Import `defineStore`
and the hooks from `moi/store`. See `.moi/store.d.ts` for the full API.

Terms in this guide:

- **Live store**, or **store**: the shared data together with the actions that change it.
- **State**: the store's data, one plain JSON object or array.
- **Action**: a named function on the server that changes the state. Actions are the only
  way to change it.
- **Storage**: where the store saves its data, such as a database or a JSON file.
- **Optimistic update**: an optional browser version of an action. It shows the change on
  the caller's screen at once, before the server answers.

## Limitations

1. **Last call wins.** A store does not merge edits. When two people type into the same
   field, the later call replaces the earlier text.
2. **Not for rapid updates.** Do not call an action on every pointer move, drag step, or
   keystroke: each call is saved and sent to everyone. Debounce such calls, or call once when
   the person finishes.
3. **Not for temporary activity.** Cursors, focus, selection, and "who is editing this" are
   presence, not store data. Use `moi/collab` for them where it is available.
4. **Small data.** Everyone who opens the applet receives the whole state. Use a store for
   thousands of records, not for an archive.
5. **No offline mode.** Actions reject while the connection is not open.
6. **30 seconds for a call.** A call that takes longer rejects in the browser.
7. **The state is a plain JSON object or array.** No `Date`, `Map`, `Set` or class instances.
8. **No agent interface yet.** You cannot call store actions: there is no CLI for them, and
   `moi call-server-fn` runs server functions only. To change the data yourself, write to the
   storage, then run `moi bundle --force --only views/<id>` (or `widgets/<id>`) for an applet
   that uses the store. This loads the store again; `moi refresh` does not.

## Files

A store is one server file next to the view or widget that uses it. The applet imports it:

| File             | Runs in     | Holds                                       |
| ---------------- | ----------- | ------------------------------------------- |
| `todo.server.ts` | the server  | the store: its storage and its actions      |
| `todo.tsx`       | the browser | the import, and optional optimistic updates |

## Server file

The server file default-exports one store: `export default defineStore({ … })`. Moi does not
save the data. The store code saves it in its own storage, such as a database.

```ts
// .moi/views/todo.server.ts
import { Database } from 'bun:sqlite'
import { defineStore } from 'moi/store'

export type Todo = { id: string; text: string; done: boolean }
export type TodoState = { items: Todo[] }

const db = new Database('.moi/todo.sqlite') // open it and create the table.

export default defineStore({
  load(): TodoState {
    const rows = db.query('SELECT id, text, done FROM todos ORDER BY rowid').all() as {
      id: string
      text: string
      done: number
    }[]
    return { items: rows.map(row => ({ ...row, done: row.done === 1 })) }
  },

  actions: {
    add(state, input: { text: string }) {
      // 1. Check.
      const text = input.text.trim()
      if (!text) throw new Error('Text is empty')
      // 2. Write to the database.
      const id = crypto.randomUUID()
      db.run('INSERT INTO todos (id, text, done) VALUES (?, ?, 0)', [id, text])
      // 3. Make the same change to the state.
      state.items.push({ id, text, done: false })
      return id
    },
    setDone(state, input: { id: string; done: boolean }) {
      const item = state.items.find(item => item.id === input.id)
      if (!item) throw new Error('Task not found')
      db.run('UPDATE todos SET done = ? WHERE id = ?', [input.done ? 1 : 0, input.id])
      item.done = input.done
    },
    remove(state, input: { id: string }) {
      db.run('DELETE FROM todos WHERE id = ?', [input.id])
      state.items = state.items.filter(item => item.id !== input.id)
    }
  }
})
```

Moi does the rest. It calls `load` when the store is first needed after each server start, runs the actions
one at a time, and shows every change to everyone who has the applet open.

The same file can also export async functions. They stay ordinary
[server functions](../SKILL.md#server-functions) and must not change the store's data.

### Actions

- An action gets `state` and `input` params. Change `state` in place. `input` is one JSON value
  from the caller.
- Throw to refuse. Nothing changes and the caller gets the message. Check `input` at the
  top; it comes from a browser.
- The returned value goes to the caller. Return plain values such as an ID, not parts of
  `state`.
- An action may be `async`, but keep it short: the actions of one store run one at a time.
- Prefer one action per change: `rename({ id, text })`, not `saveItem(item)`. A whole-object
  save writes old values over another person's change.
- To change many records at once, write one action that takes the whole list, such as
  `addMany({ items })`, and saves it in one transaction.

### Storage

- `load` is required. Moi saves nothing itself: the store reads and writes its own storage.
- Keep this order in every action: check, write to the storage, change `state`. A throw
  before the write refuses the action and leaves no trace. Nothing may throw after the
  write: the storage would hold a change that nobody sees.
- `state` is what people see. The storage is what survives a restart. Each action must make
  the same change to both; a change to only one of them is a bug.
- The server can restart at any time, and `load` then runs again. So every action must
  leave the storage complete, and IDs must come from the storage: `load` returns the same
  IDs after a restart.

### Several stores in one file

One store per file, as the default export, is the norm. Use named exports only when several
stores share one storage and different screens need different parts of it:

```ts
// .moi/views/board.server.ts
export const cards = defineStore({ load: readCards, actions: { … } })
export const members = defineStore({ load: readMembers, actions: { … } })
```

```tsx
import { cards, members } from './board.server'
```

- Call `defineStore(...)` directly in the export, as above. Do not make a store in a helper
  function, and do not re-export one from another file: the build rejects both.
- Export each store under one name.
- Stores do not see each other's state. Data that must change together belongs in one store.

## Using the store in an applet

The default export of the server file is the store. Import it and use it; there is nothing
to create:

```tsx
import todos from './todo.server'

// Optional. Optimistic updates: what the caller sees until the server answers.
// Define them once at the top of the applet outside the component.
todos.optimistic({
  add(state, input, ctx) {
    // The server makes the real ID. Until then the row uses the call ID.
    state.items.push({ id: ctx.callId, text: input.text.trim(), done: false })
  },
  setDone(state, input) {
    const item = state.items.find(item => item.id === input.id)
    if (item) item.done = input.done
  },
  remove(state, input) {
    state.items = state.items.filter(item => item.id !== input.id)
  }
})
```

- The import is safe, as with server functions: no server code reaches the browser.
- An optimistic update has the same name as its server action, is synchronous, and uses
  browser code only.
- An optimistic update can run several times for one call. Do not make random values in it;
  use ctx.callId when a new row needs an ID.
- `optimistic` is a reserved name. Do not name an action `optimistic`.

## React API

### `useStore`

```tsx
import { useStore } from 'moi/store'
import todos from './todo.server'

export default function TodoView() {
  const { data: items, loaded, syncError } = useStore(todos, state => state.items)

  if (syncError) return <p>{syncError}</p>
  if (!loaded) return <p>Loading</p>
  // ...
}
```

Check `loaded` before using `data`. Select the smallest part a component needs; it renders again only when
that part changes. Return an existing part of the state from the selector, not a new array or object.
`syncError` means the store cannot be read at all, for example `load` threw. A refused action is not a sync error.

### `useAction`

```tsx
import { useAction } from 'moi/store'

export default function TodoView() {
  const add = useAction(todos.add)
  return (
    <div>
      <Button disabled={add.isPending} onClick={() => void add.run({ text: 'Milk' })}>
        Add
      </Button>
      {add.error && <p>{add.error}</p>}
    </div>
  )
}
```

Use `useAction` when the UI shows the pending or error state. A direct call rejects when the server refuses; nothing shows the error unless you catch it. An action is a plain async function: `await todos.add({ text })` resolves with the
server's return value and rejects when the server refuses. It also works outside React.
`useAction()` keeps `isPending` and `error` for one form. Its `run` never throws.

### `useStoreConnection`

```tsx
import { useStoreConnection } from 'moi/store'

function AddButton() {
  const connection = useStoreConnection(todos)
  return <Button disabled={connection !== 'open'}>Add</Button>
}
```

`useStoreConnection()` is 'connecting', 'open', or 'closed'. Actions reject while it is not 'open'.
Read it in a small component, so a reconnect does not render the whole view again.
