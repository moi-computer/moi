import type { StoreServer } from 'moi/store'

type Todo = { id: string; text: string; done: boolean }
type TodoState = { items: Todo[] }

// Stands in for a file or database: survives only inside one worker process.
let saved: TodoState = { items: [] }
let nextId = 1

export default {
  load: () => saved,
  save(state) {
    if (state.items.some(item => item.text === 'unsavable')) throw new Error('Disk is full')
    saved = state
  },
  actions: {
    add(state, input: { text: string }, ctx) {
      if (!input.text) throw new Error('Text is empty')
      const id = `t${nextId++}`
      state.items.push({ id, text: input.text, done: false })
      return { id, callId: ctx.callId }
    },
    setDone(state, input: { id: string; done: boolean }) {
      const item = state.items.find(item => item.id === input.id)
      if (!item) throw new Error('Task not found')
      item.done = input.done
    },
    // Returns a part of the draft: the worker must copy it before the draft ends.
    first(state) {
      return state.items[0]
    },
    async slowAdd(state, input: { text: string }) {
      await new Promise(resolve => setTimeout(resolve, 50))
      state.items.push({ id: `t${nextId++}`, text: input.text, done: false })
    }
  }
} satisfies StoreServer<TodoState>
