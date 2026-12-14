import { createStore, useStore } from 'moi/store'

import server, { countWords } from './with-store-and-fn.server'

const notes = createStore(server)

export default function StoreAndFunctionFixture() {
  const { data } = useStore(notes, state => state.notes)
  return <button onClick={() => void countWords('a b').then(String).then(notes.add)}>{data?.length}</button>
}
