import { createStore } from 'moi/store'

import * as server from './todo.store.server'

export const todos = createStore({
  server,
  client: {
    add(state, input, ctx) {
      state.items.push({ id: ctx.callId, text: input.text, done: false })
    },
    setDone(state, input) {
      const item = state.items.find(item => item.id === input.id)
      if (item) item.done = input.done
    }
  }
})
