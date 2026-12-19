# Live store

A live store holds shared applet data for a workspace. Everyone who has the applet open can
change the same data and sees each other's changes in real time: a shared task list, a
board, a vote. Moi provides the workspace directory, React context, and socket connection.
Import it from `moi/store`. See `.moi/store.d.ts` for the full API.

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
   keystroke: each call is saved and sent to everyone. For the rapid actions prefer debounce.
3. **Not for temporary activity.** Cursors, focus, selection, and "who is editing this" are
   presence, not store data. Use `moi/collab` for them.
4. **Small data.** Everyone who opens the applet receives the whole state. Use a store for
   thousands of records, not for an archive.
5. **No offline mode.** Actions reject while the connection is not open.
6. **30 seconds for a call.** A call that takes longer rejects in the browser.

## Files

A store is one server file next to the view or widget that uses it. The applet imports it:

| File             | Runs in     | Holds                                       |
| ---------------- | ----------- | ------------------------------------------- |
| `todo.server.ts` | the server  | the store: its storage and its actions      |
| `todo.tsx`       | the browser | the import, and optional optimistic updates |

## Server file

The server file exports named `defineStore(...)`. However, prefer to use one default export for
the whole store if possible. Moi does not save the data. The store code should saves data in storage, e.g. database.

```ts
// .moi/views/todo.server.ts
import { Database } from 'bun:sqlite'
import { defineStore } from 'moi/store'

export type Todo = { id: string; text: string; done: boolean }
export type TodoState = { items: Todo[] }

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

Moi does the rest. It calls `load` once, when the store is first needed, runs the actions
one at a time, and shows every change to everyone who has the applet open.

The same file can also export async functions. They stay ordinary
[server functions](../SKILL.md#server-functions) and must not change the store's data.

### Actions

- An action get `state` and `input` params. Change `state` in place. `input` is one JSON value
  from the caller; give it a type.
- Throw to refuse. Nothing changes and the caller gets the message. Check `input` at the
  top; it comes from a browser.
- The returned value goes to the caller. Return plain values such as an ID, not parts of
  `state`.
- An action may be `async`, but keep it short: the actions of one store run one at a time.
- Prefer one action is one change: `rename({ id, text })`, not `saveItem(item)`. A whole-object
  save writes old values over another person's change.
- To change many records at once, write one action that takes the whole list, such as
  `addMany({ items })`, and saves it in one transaction.
- The state is an object or an array. Keep it plain JSON: no `Date`, `Map`, `Set`, or class
  instances.
- Put helpers in plain functions in the same file. A browser can call only the keys of
  `actions`.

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

## Using the store in an applet

The default export of the server file is the store. Import it and use it; there is nothing
to create:

```ts
// .moi/views/todo.tsx
import todos from './todo.server'

// Optional. Optimistic updates: what the caller sees until the server answers.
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

- The import is safe, as with server functions: no server code reaches the browser.
- An optimistic update has the same name as its server action, is synchronous, and uses
  browser code only.
- `optimistic` is a reserved name. Do not name an action `optimistic`.

## A whole view example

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

  if (syncError) return <p>{syncError}</p>
  if (!loaded) return <p>Loading</p>

  return (
    <div>
      <form onSubmit={event => {
          event.preventDefault()
          add.run({ text })
        }}
      >
        <Input value={text} onChange={event => setText(event.target.value)} label="New task" />
        <AddButton />
      </form>
      {add.error && <p className="text-destructive">{add.error}</p>}
      {items.map(item => (
        <div key={item.id}>
          <Checkbox checked={item.done}
            onCheckedChange={done => todos.setDone({ id: item.id, done: done === true })}
          />
          <span>{item.text}</span>
          <ButtononClick={() => todos.remove({ id: item.id })}>
            Remove
          </Button>
        </div>
      ))}
    </div>
  )
}
```

- `syncError` means the store cannot be read at all, for example `load` threw. A refused
  action is not a sync error.
- An action is a plain async function: `await todos.add({ text })` resolves with the
  server's return value and rejects when the server refuses. It also works outside React.
- `useAction(todos.add)` keeps `isPending` and `error` for one form. Its `run` never throws.
- `useStoreConnection(store)` is `'connecting'`, `'open'`, or `'closed'`. Actions reject
  while it is not `'open'`. Read it in a small component, so a reconnect does not render
  the whole view again.
- When the connection drops, the last data stays on screen and `loaded` stays `true`.
