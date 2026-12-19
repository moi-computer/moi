import { expect, test } from 'bun:test'

import type { ReconnectingSocket, SocketListener } from '@/client/runtime/reconnecting-socket'
import type { StoreClientMessage, StoreServerMessage } from '@/lib/store'

import { StoreClient, StoreHub, type Guess } from './store-client'

type Todo = { id: string; text: string }
type State = { items: Todo[]; title: string }

const STORE = 'views/todo'
const addGuess = ((state: State, input: { text: string }, ctx: { callId: string }) => {
  state.items.push({ id: ctx.callId, text: input.text })
}) as unknown as Guess

// A client with an open socket and the first snapshot applied.
function setup(state: State = { items: [], title: 'Todo' }) {
  const sent: StoreClientMessage[] = []
  let online = true
  const client = new StoreClient(STORE, message => {
    if (online) sent.push(message)
    return online
  })
  const receive = (message: StoreServerMessage) => client.receive(message)
  const data = () => client.getView().state as State
  client.socketOpened()
  receive({ type: 'store:snapshot', store: STORE, epoch: 'e1', rev: 0, state })
  const lastCallId = () => {
    const call = sent.at(-1)
    if (call?.type !== 'store:call') throw new Error('No call was sent')
    return call.callId
  }
  return {
    client,
    sent,
    receive,
    data,
    lastCallId,
    setOnline: (value: boolean) => (online = value)
  }
}

const added = (
  rev: number,
  id: string,
  text: string,
  callId: string,
  epoch = 'e1'
): StoreServerMessage => ({
  type: 'store:change',
  store: STORE,
  epoch,
  rev,
  callId,
  patches: [{ op: 'add', path: ['items', rev - 1], value: { id, text } }]
})

test('the first snapshot loads the store', () => {
  const { client, sent } = setup()
  expect(sent).toEqual([{ type: 'store:open', store: STORE }])
  expect(client.getView()).toEqual({ loaded: true, state: { items: [], title: 'Todo' } })
  expect(client.getConnection()).toBe('open')
})

test('a guess shows at once and is replaced by the server change in one step', async () => {
  const { client, receive, data, lastCallId } = setup()
  const views: State[] = []
  client.subscribe(() => views.push(data()))

  const promise = client.call('add', { text: 'Milk' }, addGuess)
  const callId = lastCallId()
  expect(data().items).toEqual([{ id: callId, text: 'Milk' }])

  receive(added(1, 't1', 'Milk', callId))
  expect(data().items).toEqual([{ id: 't1', text: 'Milk' }])
  receive({ type: 'store:result', store: STORE, callId, result: 't1' })
  expect(await promise).toBe('t1')
  // Never a moment with both rows or with none.
  expect(views.map(view => view.items.length)).toEqual([1, 1, 1])
})

test('guesses are run again on top of other windows changes', () => {
  const { client, receive, data, lastCallId } = setup()
  void client.call('add', { text: 'Mine' }, addGuess)
  const callId = lastCallId()
  receive(added(1, 't1', 'Theirs', 'someone-else'))
  expect(data().items).toEqual([
    { id: 't1', text: 'Theirs' },
    { id: callId, text: 'Mine' }
  ])
})

test('a refused call drops its guess and rejects', async () => {
  const { client, receive, data, lastCallId } = setup()
  const promise = client.call('add', { text: '' }, addGuess)
  expect(data().items).toHaveLength(1)
  receive({ type: 'store:result', store: STORE, callId: lastCallId(), error: 'Text is empty' })
  expect(promise).rejects.toThrow('Text is empty')
  expect(data().items).toEqual([])
})

test('a call without a guess changes the screen only when the server answers', () => {
  const { client, receive, data, lastCallId } = setup()
  const before = client.getView()
  void client.call('add', { text: 'Milk' })
  expect(client.getView()).toBe(before)
  receive(added(1, 't1', 'Milk', lastCallId()))
  expect(data().items).toHaveLength(1)
})

test('untouched parts of the state stay the same objects', () => {
  const { receive, data } = setup({ items: [{ id: 't0', text: 'Old' }], title: 'Todo' })
  const first = data().items[0]
  receive({
    type: 'store:change',
    store: STORE,
    epoch: 'e1',
    rev: 1,
    callId: 'x',
    patches: [{ op: 'replace', path: ['title'], value: 'New' }]
  })
  expect(data().title).toBe('New')
  expect(data().items[0]).toBe(first)
})

test('a dropped socket rejects waiting calls and keeps the last state on screen', async () => {
  const { client, receive, data, setOnline } = setup({
    items: [{ id: 't0', text: 'Old' }],
    title: ''
  })
  const promise = client.call('add', { text: 'Milk' }, addGuess)
  setOnline(false)
  client.socketClosed()
  expect(promise).rejects.toThrow('Connection lost')
  expect(client.getConnection()).toBe('closed')
  expect(client.getView().loaded).toBe(true)
  expect(data().items).toEqual([{ id: 't0', text: 'Old' }])
  expect(client.call('add', { text: 'Milk' })).rejects.toThrow('Not connected')

  // Back online with nothing changed: the view object itself is kept.
  const view = client.getView()
  setOnline(true)
  client.socketOpened()
  receive({ type: 'store:snapshot', store: STORE, epoch: 'e1', rev: 0, state: data() })
  expect(client.getView()).toBe(view)
})

test('a repeated change is ignored and a gap or a new epoch asks for a snapshot', () => {
  const { sent, receive, data } = setup()
  receive(added(1, 't1', 'One', 'x'))
  receive(added(1, 't1', 'One', 'x'))
  expect(data().items).toHaveLength(1)
  expect(sent).toHaveLength(1)

  receive(added(3, 't3', 'Three', 'x'))
  expect(data().items).toHaveLength(1)
  expect(sent).toHaveLength(2)
  expect(sent.at(-1)).toEqual({ type: 'store:open', store: STORE })
  receive({
    type: 'store:snapshot',
    store: STORE,
    epoch: 'e1',
    rev: 3,
    state: { items: [], title: 'Todo' }
  })

  receive(added(1, 't9', 'Other', 'x', 'e2'))
  expect(sent).toHaveLength(3)
  receive({
    type: 'store:snapshot',
    store: STORE,
    epoch: 'e2',
    rev: 4,
    state: { items: [], title: 'Fresh' }
  })
  expect(data()).toEqual({ items: [], title: 'Fresh' })
})

test('one snapshot request is in flight at a time and a stale answer asks again', () => {
  const { sent, receive, data } = setup()
  const snapshot = (rev: number): StoreServerMessage => ({
    type: 'store:snapshot',
    store: STORE,
    epoch: 'e2',
    rev,
    state: {
      items: Array.from({ length: rev }, (_, index) => ({ id: `t${index + 1}`, text: 'Item' })),
      title: 'Todo'
    }
  })

  // A new worker: 32 changes go by before the first answer.
  for (let rev = 1; rev <= 32; rev++) receive(added(rev, `t${rev}`, 'Item', 'x', 'e2'))
  expect(sent).toHaveLength(2)

  // Read before the last two changes: the window asks once more.
  receive(snapshot(30))
  expect(sent).toHaveLength(3)
  expect(sent.at(-1)).toEqual({ type: 'store:open', store: STORE })

  receive(snapshot(32))
  expect(data().items).toHaveLength(32)
  receive(added(33, 't33', 'Item', 'x', 'e2'))
  expect(data().items).toHaveLength(33)
  expect(sent).toHaveLength(3)
})

test('a failed snapshot or a dropped socket ends the wait for an answer', () => {
  const { client, sent, receive } = setup()
  receive(added(3, 't3', 'Three', 'x'))
  receive({ type: 'store:snapshot', store: STORE, error: 'timed out' })
  receive(added(4, 't4', 'Four', 'x'))
  expect(sent).toHaveLength(3)

  // Reconnected and in step again: the change missed on the old socket is forgotten.
  receive(added(9, 't9', 'Nine', 'x'))
  expect(sent).toHaveLength(3)
  client.socketClosed()
  client.socketOpened()
  expect(sent).toHaveLength(4)
  receive({
    type: 'store:snapshot',
    store: STORE,
    epoch: 'e1',
    rev: 2,
    state: { items: [], title: 'Todo' }
  })
  expect(sent).toHaveLength(4)
})

test('a failed load shows as a sync error', () => {
  const client = new StoreClient(STORE, () => true)
  client.socketOpened()
  client.receive({ type: 'store:snapshot', store: STORE, error: 'load failed' })
  expect(client.getView()).toEqual({ loaded: false, state: undefined, syncError: 'load failed' })
})

test('a change that applies clears an old sync error', () => {
  const { client, receive } = setup()
  receive({ type: 'store:snapshot', store: STORE, error: 'timed out' })
  expect(client.getView().syncError).toBe('timed out')
  receive(added(1, 't1', 'Milk', 'x'))
  expect(client.getView().syncError).toBeUndefined()
})

test('the object a caller passes stays its own', () => {
  const { client, data } = setup()
  const todo = { id: 't1', text: 'Milk' }
  const push = ((state: State, input: Todo) => void state.items.push(input)) as unknown as Guess
  void client.call('add', todo, push)
  todo.text = ''
  void client.call('add', { id: 't2', text: 'Bread' }, push)
  expect(data().items.map(item => item.text)).toEqual(['Milk', 'Bread'])
})

test('an input that is not JSON rejects the call and sends nothing', async () => {
  const { client, sent } = setup()
  await expect(client.call('add', { id: 1n })).rejects.toThrow()
  expect(sent).toHaveLength(1)
})

test('opening a store again asks the server again', () => {
  const sent: object[] = []
  let listener: SocketListener | undefined
  const socket = {
    isOpen: true,
    send: (message: object) => sent.push(message) > 0,
    subscribe: (next: SocketListener) => {
      listener = next
      return () => {}
    }
    // Only the parts of the socket the hub uses.
  } as unknown as ReconnectingSocket
  const hub = new StoreHub()
  hub.attach(socket)
  const deliver = (message: StoreServerMessage) => listener?.message?.(message)

  const client = hub.open('todo')
  deliver({ type: 'store:snapshot', store: 'todo', error: 'Broken file' })
  expect(client.getView().syncError).toBe('Broken file')

  expect(hub.open('todo')).toBe(client)
  expect(sent).toEqual([
    { type: 'store:open', store: 'todo' },
    { type: 'store:open', store: 'todo' }
  ])
  deliver({
    type: 'store:snapshot',
    store: 'todo',
    epoch: 'e1',
    rev: 0,
    state: {}
  })
  expect(client.getView()).toEqual({ loaded: true, state: {}, syncError: undefined })
})
