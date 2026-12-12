type Todo = { id: string; text: string; done: boolean }
type TodoState = { items: Todo[] }

// Stands in for a file or database: survives only inside one worker process.
let saved: TodoState = { items: [] }
let nextId = 1

export async function load(): Promise<TodoState> {
  return saved
}

export async function save(state: TodoState) {
  if (state.items.some(item => item.text === 'unsavable')) throw new Error('Disk is full')
  saved = state
}

export async function add(state: TodoState, input: { text: string }, ctx: { callId: string }) {
  if (!input.text) throw new Error('Text is empty')
  const id = `t${nextId++}`
  state.items.push({ id, text: input.text, done: false })
  return { id, callId: ctx.callId }
}

export async function setDone(state: TodoState, input: { id: string; done: boolean }) {
  const item = state.items.find(item => item.id === input.id)
  if (!item) throw new Error('Task not found')
  item.done = input.done
}

// Returns a part of the draft: the worker must copy it before the draft ends.
export async function first(state: TodoState) {
  return state.items[0]
}

export async function slowAdd(state: TodoState, input: { text: string }) {
  await new Promise(resolve => setTimeout(resolve, 50))
  state.items.push({ id: `t${nextId++}`, text: input.text, done: false })
}
