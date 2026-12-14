import { defineStore } from 'moi/store'

// No load and save: Moi keeps this state itself, in `data/counter-store.json`.
export default defineStore({
  initial: { count: 0 },
  actions: {
    add(state, input: number) {
      state.count += input
    },
    addTwice(state, input: number) {
      this.add(state, input)
      this.add(state, input)
    },
    async addSlowly(state, input: number) {
      await Bun.sleep(200)
      state.count += input
    }
  }
})
