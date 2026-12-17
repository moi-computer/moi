import { useStore } from 'moi/store'

import { notes, tags } from './two-stores.server'

export default function TwoStoresFixture() {
  const first = useStore(notes, state => state.items)
  const second = useStore(tags, state => state.items)
  return <button onClick={() => void tags.add('new')}>{first.data?.length ?? second.data?.length}</button>
}
