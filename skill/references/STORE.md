# Remote store

Use `moi/store` when several people or several windows must see the same data and see each
other's changes at once: a shared task list, a board, a vote. The owner's machine holds the
real state. Every window keeps a copy, shows its own changes immediately, and follows the
server. See `.moi/store.d.ts` for the full API.

Keep using plain `.server.ts` functions for data that one person reads and writes. Use
`moi/collab` presence for temporary activity such as cursors and focus. A store does not
merge text that two people type into the same field; the last call wins.

## Files

A store is two files with the same base name, next to the view or widget that uses it:

| File                   | Runs in        | Holds                                |
| ---------------------- | -------------- | ------------------------------------ |
| `todo.store.server.ts` | owner's server | `load`, `save`, the real actions     |
| `todo.store.ts`        | every browser  | `createStore` and the action guesses |

The names must end with `.store.server.ts` and `.store.ts`.

## Server file

```ts
// .moi/views/todo.store.server.ts
import { mkdir } from 'node:fs/promises'

export type Todo = { id: string; text: string; done: boolean }
export type TodoState = { items: Todo[] }

const FILE = '.moi/data/todo.json'

// Runs once, when the store is first needed.
export async function load(): Promise<TodoState> {
  const file = Bun.file(FILE)
  return (await file.exists()) ? await file.json() : { items: [] }
}

// Runs after every action that changed something, before anyone sees the change.
export async function save(state: TodoState) {
  await mkdir('.moi/data', { recursive: true })
  await Bun.write(FILE, JSON.stringify(state, null, 2))
}

export async function add(state: TodoState, input: { text: string }) {
  const text = input.text.trim()
  if (!text) throw new Error('Text is empty')
  const id = crypto.randomUUID()
  state.items.push({ id, text, done: false })
  return id
}

export async function setDone(state: TodoState, input: { id: string; done: boolean }) {
  const item = state.items.find(item => item.id === input.id)
  if (!item) throw new Error('Task not found')
  item.done = input.done
}

export async function remove(state: TodoState, input: { id: string }) {
  state.items = state.items.filter(item => item.id !== input.id)
}
```

- `load`, `save`, and `dispose` are reserved names. Every other export is an action.
- An action is `async (state, input, ctx)`. Change `state` in place. `input` is one JSON
  value from the caller. Leave out `input` or `ctx` when the action does not need them.
- Throw to refuse. Nothing changes and the caller gets the message. Check `input` at the
  top; it comes from a browser.
- The returned value goes to the caller. Return plain values such as an ID, not parts of
  `state`.
- Only `save` writes to storage. An action must not write files or database rows itself:
  a refused action must leave no trace.
- `save(state, patches)` also receives the [Immer patches](https://immerjs.github.io/immer/patches/)
  of the call, so a database store can write only the rows that changed. If `save` throws,
  the call is refused.
- Keep the state plain JSON: no `Date`, `Map`, `Set`, or class instances.
- IDs must come from storage. `load` must return the same IDs after a restart.
- Actions of one store run one at a time. Keep them short; do slow work before the call.
- One action is one change: `rename({ id, text })`, not `saveItem(item)`. A whole-object
  save writes old values over another person's change.

## Browser file

```ts
// .moi/views/todo.store.ts
import { createStore } from 'moi/store'

import * as server from './todo.store.server'

export type { Todo, TodoState } from './todo.store.server'

export const todos = createStore({
  server,
  // Guesses: what the screen shows until the server answers.
  client: {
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
  }
})
```

- A guess has the same name as its server action, is synchronous, and uses browser code only.
- A guess is optional. Without it the change shows when the server answers.
- A guess can run several times. Do not make random values in it; use `ctx.callId` when a
  new row needs an ID. The row gets the real ID when the server answers.
- Types come from the server file. Do not annotate guess parameters.

## Using a store

```tsx
// .moi/views/todo.tsx
import { useState } from 'react'
import { useAction, useStore, useStoreConnection } from 'moi/store'

import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Input } from '../ui/input'
import { todos } from './todo.store'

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
- The state is loaded again after the server code changes or the server restarts. Anything
  that must last has to be written by `save`.
- A call that takes longer than 30 seconds rejects in the browser.
