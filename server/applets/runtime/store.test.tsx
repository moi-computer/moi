import { afterEach, expect, spyOn, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ReconnectingSocket, SocketListener } from '@/client/runtime/reconnecting-socket'
import type { StoreClientMessage, StoreServerMessage } from '@/lib/store'

import { StoreHub } from '../../../client/features/store/store-client'
import { __attachBridge } from './moi'
import { rpc } from './rpc'
import { createStore, useStore, useStoreConnection } from './store'

type State = { items: string[] }
const STORE = 'views/todo.store'

// What the build plugin makes of `import * as server from './todo.store.server'`.
const server = { load: rpc(STORE, 'load'), save: rpc(STORE, 'save'), add: rpc(STORE, 'add') }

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
  __attachBridge({ store: hub } as never)
  return { sent, receive: (message: StoreServerMessage) => listener.message?.(message) }
}

afterEach(() => __attachBridge({}))

test('actions go over the socket and hooks show the state with guesses', async () => {
  const { sent, receive } = attachHub()
  const todos = createStore({
    server,
    client: { add: ((state: State, input: string) => void state.items.push(input)) as never }
  })
  // Reserved names are not actions.
  expect(Object.keys(todos)).toEqual(['add'])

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

test('without the host store the hooks stay empty and actions reject', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const todos = createStore({ server })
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
