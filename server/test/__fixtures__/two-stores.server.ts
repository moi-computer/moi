import { defineStore } from 'moi/store'

// Two stores in one file. Each has its own state, revision, and queue.
export const notes = defineStore({
  load: () => ({ items: ['note'] }),
  actions: {
    add(state, input: string) {
      state.items.push(input)
    },
    async addSlowly(state, input: string) {
      await Bun.sleep(200)
      state.items.push(input)
    }
  }
})

export const tags = defineStore({
  load: () => ({ items: ['tag'] }),
  actions: {
    add(state, input: string) {
      state.items.push(input)
    }
  }
})

export async function count() {
  return 2
}
