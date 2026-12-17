import { afterEach, expect, spyOn, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ReconnectingSocket, SocketListener } from '@/client/runtime/reconnecting-socket'
import type { StoreClientMessage, StoreServerMessage } from '@/lib/store'

import { StoreHub } from '../../../client/features/store/store-client'
import { __attachBridge } from './moi'
import { __store, useStore, useStoreConnection } from './store'

type State = { items: string[] }
const STORE = 'views/todo'

// A hub on a socket that is open and records what the browser sends.
function attachHub() {
  const sent: StoreClientMessage[] = []
  let listener: SocketListener = {}
  const socket = {
    isOpen: true,
    send: (message: StoreClientMessage) => sent.push(message) > 0,
    subscribe: (next: SocketListener) => {
      listener = next
      return () => {}
    }
  } as unknown as ReconnectingSocket
  const hub = new StoreHub()
  hub.attach(socket)
  __attachBridge({ storeHub: hub } as never)
  return { sent, receive: (message: StoreServerMessage) => listener.message?.(message) }
}

afterEach(() => __attachBridge({}))

test('actions go over the socket and hooks show the state with guesses', async () => {
  const { sent, receive } = attachHub()
  // What the build makes of `import todos from './todo.server'`.
  const todos = __store(STORE)
  todos.optimistic?.({
    add: ((state: State, input: string) => void state.items.push(input)) as never
  })
  // The same function every time, so hooks can depend on it; and not a promise.
  expect(todos.add).toBe(todos.add)
  expect(todos.then).toBeUndefined()
  expect(JSON.stringify({ todos })).toBe('{"todos":{}}')

  function View() {
    const { data, loaded } = useStore(todos, state => (state as State).items)
    const connection = useStoreConnection(todos)
    return <p>{loaded ? `${(data as string[]).join(',')} ${connection}` : 'loading'}</p>
  }
  expect(renderToStaticMarkup(<View />)).toBe('<p>loading</p>')
  expect(sent).toEqual([{ type: 'store:open', store: STORE }])

  receive({ type: 'store:snapshot', store: STORE, epoch: 'e', rev: 0, state: { items: ['Milk'] } })
  const promise = todos.add?.('Bread')
  expect(sent[1]).toMatchObject({ type: 'store:call', store: STORE, name: 'add', input: 'Bread' })
  expect(renderToStaticMarkup(<View />)).toBe('<p>Milk,Bread open</p>')

  const callId = sent[1]?.type === 'store:call' ? sent[1].callId : ''
  receive({ type: 'store:result', store: STORE, callId, error: 'No bread' })
  expect(promise).rejects.toThrow('No bread')
  expect(renderToStaticMarkup(<View />)).toBe('<p>Milk open</p>')
})

test('one guess can call another with this', () => {
  const { receive } = attachHub()
  const guesses = {
    add(state: State, input: string) {
      state.items.push(input)
    },
    addTwice(state: State, input: string) {
      this.add(state, input)
      this.add(state, input)
    }
  }
  const todos = __store(STORE)
  todos.optimistic?.(guesses as never)
  function View() {
    const { data } = useStore(todos, state => (state as State).items)
    return <p>{(data as string[] | undefined)?.join(',')}</p>
  }
  renderToStaticMarkup(<View />)
  receive({ type: 'store:snapshot', store: STORE, epoch: 'e', rev: 0, state: { items: [] } })
  void todos.addTwice?.('Milk')
  expect(renderToStaticMarkup(<View />)).toBe('<p>Milk,Milk</p>')
})

test('a call before the host attaches the bridge does not break the store', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const todos = __store(STORE)
    await expect(todos.add?.('early')).rejects.toThrow('Remote store is unavailable')
    const { sent } = attachHub()
    void todos.add?.('Milk')
    expect(sent.at(-1)).toMatchObject({ type: 'store:call', name: 'add', input: 'Milk' })
  } finally {
    warn.mockRestore()
  }
})

test('without the host store the hooks stay empty and actions reject', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const todos = __store()
    function View() {
      const { loaded, syncError } = useStore(todos)
      return <p>{String(loaded) + syncError + useStoreConnection(todos)}</p>
    }
    expect(renderToStaticMarkup(<View />)).toBe('<p>falseRemote store is unavailableclosed</p>')
    expect(todos.add?.('x')).rejects.toThrow('Remote store is unavailable')
    expect(warn).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
  }
})
