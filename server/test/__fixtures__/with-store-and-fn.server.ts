import type { StoreServer } from 'moi/store'

// A plain server function next to a store: callable over RPC, outside the store's queue.
export async function countWords(text: string) {
  return text.split(/\s+/).filter(Boolean).length
}

export default {
  initial: { notes: [] },
  actions: {
    add(state, input: string) {
      state.notes.push(input)
    }
  }
} satisfies StoreServer<{ notes: string[] }>
