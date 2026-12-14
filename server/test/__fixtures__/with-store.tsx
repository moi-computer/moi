import { createStore, useAction, useStore, useStoreConnection } from 'moi/store'

import server from './with-store.server'

const todos = createStore(server, {
  add(state, input, ctx) {
    state.items.push({ id: ctx.callId, text: input.text, done: false })
  },
  setDone(state, input) {
    const item = state.items.find(item => item.id === input.id)
    if (item) item.done = input.done
  }
})

export default function StoreFixture() {
  const { data: items, loaded } = useStore(todos, state => state.items)
  const connection = useStoreConnection(todos)
  const add = useAction(todos.add)
  if (!loaded) return null
  return (
    <button disabled={connection !== 'open'} onClick={() => void add.run({ text: 'Milk' })}>
      {items.length} {add.error}
    </button>
  )
}
