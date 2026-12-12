import { useAction, useStore, useStoreConnection } from 'moi/store'

import { todos } from './todo.store'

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
