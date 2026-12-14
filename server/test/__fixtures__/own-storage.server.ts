import type { StoreServer } from 'moi/store'

// Stands in for a database table. The actions write to it themselves; there is no save.
const rows: string[] = ['first']

export default {
  load: () => ({ rows: [...rows] }),
  actions: {
    add(state, input: string) {
      if (!input) throw new Error('Text is empty')
      rows.push(input)
      state.rows.push(input)
    }
  }
} satisfies StoreServer<{ rows: string[] }>
