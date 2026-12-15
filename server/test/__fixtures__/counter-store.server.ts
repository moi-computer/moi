import { join } from 'node:path'
import { defineStore } from 'moi/store'

// Keeps its state in a JSON file: `load` reads it and every action writes it.
const file = join(import.meta.dir, 'data', 'counter-store.json')

export default defineStore({
  async load(): Promise<{ count: number }> {
    const saved = Bun.file(file)
    return (await saved.exists()) ? await saved.json() : { count: 0 }
  },
  actions: {
    async add(state, input: number) {
      await Bun.write(file, JSON.stringify({ count: state.count + input }))
      state.count += input
    },
    async addTwice(state, input: number) {
      await this.add(state, input)
      await this.add(state, input)
    },
    async addSlowly(state, input: number) {
      await Bun.sleep(200)
      await this.add(state, input)
    }
  }
})
