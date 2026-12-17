# Remote store

Use `moi/store` when several people or several windows must see the same data and see each
other's changes at once: a shared task list, a board, a vote. The owner's machine holds the
real state. Every window keeps a copy, shows its own changes immediately, and follows the
server. See `.moi/store.d.ts` for the full API.

For data that a window loads when it needs it and that does not have to update live in
other windows, keep using an ordinary `name.server.ts` file with exported async functions.
A store is the default export of such a file: one store object. A file can hold a store
and exported async functions together; the functions stay ordinary server functions and
must not change the store's state.

Use `moi/collab` presence for temporary activity such as cursors and focus. A store does not
merge text that two people type into the same field; the last call wins.

## Files

A store is one server file next to the view or widget that uses it. The applet imports it:

| File             | Runs in        | Holds                                   |
| ---------------- | -------------- | --------------------------------------- |
| `todo.server.ts` | owner's server | the store: its storage and its actions  |
| `todo.tsx`       | every browser  | the import, and the guesses for actions |

## Server file

The server file default-exports one `defineStore(...)`: the whole store. The store keeps
its data in its own storage. Use a database:

```ts
// .moi/views/todo.server.ts
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { defineStore } from 'moi/store'

export type Todo = { id: string; text: string; done: boolean }
export type TodoState = { items: Todo[] }

mkdirSync('.moi/data', { recursive: true })
const db = new Database('.moi/data/todo.sqlite')
db.run('CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, text TEXT, done INTEGER)')

export default defineStore({
  // Reads the state from the storage. Runs once, when the store is first needed.
  load(): TodoState {
    const rows = db.query('SELECT id, text, done FROM todos ORDER BY rowid').all() as {
      id: string
      text: string
      done: number
    }[]
    return { items: rows.map(row => ({ ...row, done: row.done === 1 })) }
  },

  // Everything a browser can do to the state.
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

Moi does the rest. It calls `load` when the first window asks for the state, runs actions
one at a time, and sends every change to every window.

### Actions

- An action is `(state, input, ctx)`. Change `state` in place. `input` is one JSON value
  from the caller; give it a type. Leave out `input` or `ctx` when they are not needed.
  `state` and `ctx` are typed by `defineStore`. The state type comes from what `load`
  returns, so give it the type: `load(): TodoState`.
- Throw to refuse. Nothing changes and the caller gets the message. Check `input` at the
  top; it comes from a browser.
- The returned value goes to the caller. Return plain values such as an ID, not parts of
  `state`.
- An action may be `async`, but keep it short: actions of one store run one at a time.
  Do slow work before the call.
- One action is one change: `rename({ id, text })`, not `saveItem(item)`. A whole-object
  save writes old values over another person's change.
- The state is an object or an array. Keep it plain JSON: no `Date`, `Map`, `Set`, or class instances.
- Put helpers in plain functions in the same file. Only the keys of `actions` can be
  called from a browser.

### Storage

- `load` is required. Moi stores nothing itself: the store reads and writes its own storage.
- Keep the order in every action: check, write to the storage, change `state`. A throw
  before the write refuses the action and leaves no trace. Nothing may throw after the
  write: the storage would have a change that the windows do not show.
- `state` is what the windows see. The storage is what survives a restart. Each action
  must make the same change to both; a change to only one of them is a bug.
- An action that writes several rows wraps them in one transaction.
- Moi calls `load` once, when the store is first needed. Nothing else reads the storage. After
  you change the database or the file yourself, run `moi bundle --force --only views/<id>` for
  an applet that uses the store. It loads the store again; `moi refresh` does not.
- IDs must come from storage: `load` must return the same IDs after a restart.
- Do not close the database. Moi can stop the server process at any time and there is no
  hook for it, so every action must leave the storage complete.

A small store can use a JSON file in place of a database. Every action then writes the
whole next state before it changes `state`:

```ts
const file = '.moi/data/todo.json'
const write = (next: TodoState) => Bun.write(file, JSON.stringify(next, null, 2))

export default defineStore({
  async load(): Promise<TodoState> {
    const saved = Bun.file(file)
    return (await saved.exists()) ? await saved.json() : { items: [] }
  },
  actions: {
    async add(state, input: { text: string }) {
      const text = input.text.trim()
      if (!text) throw new Error('Text is empty')
      const item = { id: crypto.randomUUID(), text, done: false }
      await write({ items: [...state.items, item] })
      state.items.push(item)
      return item.id
    }
  }
})
```

### Several stores in one file

Keep one store per file, as the default export. Use several only when they share storage
and different screens need different parts of it: each store is loaded and sent to the
windows on its own. Export them by name:

```ts
// .moi/views/board.server.ts
export const cards = defineStore({ load: readCards, actions: { … } })
export const members = defineStore({ load: readMembers, actions: { … } })
```

```ts
import { cards, members } from './board.server'
```

- Write `defineStore(...)` directly in the export or in a `const` of the same file. The
  build does not follow helpers that return a store, or re-exports.
- Export each store under one name.
- Stores do not see each other's state, and their actions can run at the same time. Data
  that must change together belongs in one store.

## Using the store in an applet

The default export of the server file is the store. Import it and use it; there is nothing
to create:

```ts
// .moi/views/todo.tsx
import todos from './todo.server'

// Optional. The guesses: what the screen shows until the server answers.
// Call it once, at the top of the applet, outside the component.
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

- The import gives the browser the store's name and types only. No server code reaches it.
- A guess has the same name as its server action, is synchronous, and uses browser code only.
- A guess is optional. Without it the change shows when the server answers. A store with
  no guesses needs no `optimistic` call at all.
- `optimistic` is a reserved name. Do not name an action `optimistic`.
- A guess can run several times. Do not make random values in it; use `ctx.callId` when a
  new row needs an ID. The row gets the real ID when the server answers.
- Types come from the server file. Do not annotate guess parameters.

## A whole view

```tsx
// .moi/views/todo.tsx
import { useState } from 'react'
import { useAction, useStore, useStoreConnection } from 'moi/store'

import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Input } from '../ui/input'

import todos from './todo.server'

export default function TodoView() {
  const { data: items, loaded, syncError } = useStore(todos, state => state.items)
  const [text, setText] = useState('')
  const add = useAction(todos.add)

  if (syncError) return <p className="text-destructive">{syncError}</p>
  if (!loaded) return <p>Loading</p>

  return (
    <div className="flex flex-col gap-2 p-4">
      <form
        className="flex gap-2"
        onSubmit={event => {
          event.preventDefault()
          setText('')
          void add.run({ text })
        }}
      >
        <Input value={text} onChange={event => setText(event.target.value)} aria-label="New task" />
        <AddButton />
      </form>
      {add.error && <p className="text-destructive">{add.error}</p>}
      {items.map(item => (
        <div key={item.id} className="flex items-center gap-2">
          <Checkbox
            checked={item.done}
            onCheckedChange={done => void todos.setDone({ id: item.id, done: done === true })}
          />
          <span className="flex-1">{item.text}</span>
          <Button variant="ghost" onClick={() => void todos.remove({ id: item.id })}>
            Remove
          </Button>
        </div>
      ))}
    </div>
  )
}

function AddButton() {
  const connection = useStoreConnection(todos)
  return (
    <Button type="submit" disabled={connection !== 'open'}>
      Add
    </Button>
  )
}
```

- `useStore(store, select)` returns `{ data, loaded, syncError }`. Check `loaded` before
  using `data`. Select the smallest part a component needs; it renders again only when
  that part changes. Return an existing part of the state from the selector, not a new
  array or object.
- `syncError` means the store cannot be read at all, for example `load` threw. A refused
  action is not a sync error.
- An action is a plain async function: `await todos.add({ text })` resolves with the
  server's return value and rejects when the server refuses. It also works outside React.
- `useAction(todos.add)` keeps `isPending` and `error` for one form. Its `run` never throws.
- `useStoreConnection(store)` is `'connecting'`, `'open'`, or `'closed'`. Actions reject
  while it is not `'open'`; there is no offline queue. Read it in a small component, so a
  reconnect does not render the whole view again.
- When the connection drops, the last data stays on screen and `loaded` stays `true`.

## Limits

- The whole state is kept in memory and sent to each window. Use it for hundreds of
  records, not for an archive.
- The state in memory is loaded again from storage after the server code changes or the
  server restarts.
- A call that takes longer than 30 seconds rejects in the browser.
