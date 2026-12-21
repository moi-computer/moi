import { defineStore } from 'moi/store'

// Stands in for a database table. The actions write to it themselves.
const rows: string[] = ['first']

export default defineStore({
  load: () => ({ rows: [...rows] }),
  actions: {
    add(state, input: string) {
      if (!input) throw new Error('Text is empty')
      rows.push(input)
      state.rows.push(input)
    },
    addAndReturnBigInt(state, input: string) {
      rows.push(input)
      state.rows.push(input)
      return 1n
    }
  }
})
