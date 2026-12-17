import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { stringify } from 'devalue'

import type { StoreServerMessage } from '@/lib/store'
import { isStoreClientMessage } from '@/lib/store'

import {
  callFunction,
  callStore,
  getWorkersDebugSnapshot,
  reloadModules,
  restartWorker
} from '../applets/functions'
import { getStoreReferencePath, handleStoreMessage } from '../applets/store'
import { setEventServer, storeTopic } from '../events'

const FIXTURES = join(import.meta.dir, '__fixtures__')
const STORE = 'with-store'
const TOPIC = storeTopic('ws1', STORE)

// A window: its socket, the topics it subscribed to, and every message it got.
function createWindow() {
  const topics = new Set<string>()
  const received: StoreServerMessage[] = []
  const socket = {
    send: (data: string) => received.push(JSON.parse(data)),
    subscribe: (topic: string) => topics.add(topic)
  }
  const say = (message: object) =>
    handleStoreMessage(socket, JSON.stringify(message), 'ws1', FIXTURES)
  return { topics, received, socket, say }
}

const windows: ReturnType<typeof createWindow>[] = []
function openWindow() {
  const window = createWindow()
  windows.push(window)
  return window
}

let previousFunctionsDir: string | undefined
beforeAll(() => {
  previousFunctionsDir = process.env.MEI_FUNCTIONS_DIR
  process.env.MEI_FUNCTIONS_DIR = FIXTURES
  // Stands in for Bun's pub/sub: deliver to every window subscribed to the topic.
  setEventServer({
    publish: (topic, data) => {
      for (const window of windows) if (window.topics.has(topic)) window.socket.send(data)
    }
  })
})

afterAll(() => {
  restartWorker(FIXTURES)
  if (previousFunctionsDir === undefined) delete process.env.MEI_FUNCTIONS_DIR
  else process.env.MEI_FUNCTIONS_DIR = previousFunctionsDir
})

test('a call reaches every open window as a change and the caller as a result', async () => {
  const a = openWindow()
  const b = openWindow()
  await a.say({ type: 'store:open', store: STORE })
  await b.say({ type: 'store:open', store: STORE })
  expect(a.topics.has(TOPIC)).toBe(true)
  const snapshot = a.received[0]
  if (snapshot?.type !== 'store:snapshot' || 'error' in snapshot) throw new Error('No snapshot')
  expect(snapshot).toMatchObject({ rev: 0, state: { items: [] } })

  await a.say({
    type: 'store:call',
    store: STORE,
    callId: 'c1',
    name: 'add',
    input: { text: 'Milk' }
  })

  const change = {
    type: 'store:change',
    store: STORE,
    epoch: snapshot.epoch,
    rev: 1,
    callId: 'c1',
    patches: [{ op: 'add', path: ['items', 0], value: { id: 't1', text: 'Milk', done: false } }]
  }
  // The caller gets the change before the result.
  expect(a.received.slice(1)).toEqual([
    change,
    { type: 'store:result', store: STORE, callId: 'c1', result: { id: 't1', callId: 'c1' } }
  ] as StoreServerMessage[])
  expect(b.received.slice(1)).toEqual([change] as StoreServerMessage[])
})

test('a refused call changes nothing and only the caller hears about it', async () => {
  const a = openWindow()
  const b = openWindow()
  await a.say({ type: 'store:open', store: STORE })
  await b.say({ type: 'store:open', store: STORE })
  const before = a.received[0]

  await a.say({ type: 'store:call', store: STORE, callId: 'c2', name: 'add', input: { text: '' } })
  await a.say({ type: 'store:call', store: STORE, callId: 'c4', name: 'missing' })

  expect(a.received.slice(1)).toEqual([
    { type: 'store:result', store: STORE, callId: 'c2', error: 'Text is empty' },
    {
      type: 'store:result',
      store: STORE,
      callId: 'c4',
      error: '"missing" is not an action of with-store'
    }
  ])
  expect(b.received).toHaveLength(1)
  await a.say({ type: 'store:open', store: STORE })
  expect(a.received.at(-1)).toEqual(before)
})

test('calls of one store run one at a time, in arrival order', async () => {
  const a = openWindow()
  await a.say({ type: 'store:open', store: STORE })
  await Promise.all([
    a.say({
      type: 'store:call',
      store: STORE,
      callId: 's1',
      name: 'slowAdd',
      input: { text: 'slow' }
    }),
    a.say({ type: 'store:call', store: STORE, callId: 's2', name: 'add', input: { text: 'fast' } })
  ])
  const order = a.received.filter(message => message.type === 'store:change').map(m => m.callId)
  expect(order).toEqual(['s1', 's2'])
})

test('calls sent without waiting keep the order they were sent in', async () => {
  const a = openWindow()
  await a.say({ type: 'store:open', store: STORE })
  const ids = Array.from({ length: 20 }, (_, index) => `o${index}`)
  await Promise.all(
    ids.map(callId =>
      a.say({ type: 'store:call', store: STORE, callId, name: 'add', input: { text: callId } })
    )
  )
  const order = a.received.filter(message => message.type === 'store:change').map(m => m.callId)
  expect(order).toEqual(ids)
})

test('a result that points into the state arrives as plain data', async () => {
  const a = openWindow()
  await a.say({ type: 'store:call', store: STORE, callId: 'f1', name: 'first' })
  expect(a.received).toEqual([
    {
      type: 'store:result',
      store: STORE,
      callId: 'f1',
      result: { id: 't1', text: 'Milk', done: false }
    }
  ])
})

test('only store modules and their actions can be addressed', async () => {
  const a = openWindow()
  // Text that is not a message is dropped.
  await handleStoreMessage(a.socket, 'not json', 'ws1', FIXTURES)
  await handleStoreMessage(a.socket, 'null', 'ws1', FIXTURES)
  expect(a.received).toEqual([])
  // A name the wire format refuses is answered, so the window does not wait.
  const error = 'Invalid store or action name'
  await a.say({ type: 'store:open', store: 'todo store' })
  await a.say({ type: 'store:open', store: 'todo..server' })
  await a.say({ type: 'store:call', store: STORE, callId: 'bad', name: 'add-item' })
  expect(a.received.splice(0)).toEqual([
    { type: 'store:snapshot', store: 'todo store', error },
    { type: 'store:snapshot', store: 'todo..server', error },
    { type: 'store:result', store: STORE, callId: 'bad', error }
  ])
  // Storage hooks and inherited object keys are not actions.
  for (const name of ['load', 'constructor']) {
    await a.say({ type: 'store:call', store: STORE, callId: name, name, input: { items: [] } })
  }
  expect(a.received.map(message => 'error' in message && message.error)).toEqual([
    '"load" is not an action of with-store',
    '"constructor" is not an action of with-store'
  ])

  expect(isStoreClientMessage({ type: 'store:open', store: 'views/todo.v2' })).toBe(true)
  expect(isStoreClientMessage({ type: 'store:open', store: 'views/todo' })).toBe(true)
  expect(isStoreClientMessage({ type: 'store:open', store: '../todo' })).toBe(false)
  expect(isStoreClientMessage({ type: 'store:open', store: 'views/todo#tags' })).toBe(true)
  // The default store has one name only, or it would be loaded twice.
  expect(isStoreClientMessage({ type: 'store:open', store: 'views/todo#default' })).toBe(false)
  expect(isStoreClientMessage({ type: 'store:open', store: 'views/todo#' })).toBe(false)
  expect(isStoreClientMessage({ type: 'store:call', store: STORE, name: 'add' })).toBe(false)
})

test('a file that is not a store definition answers the open with an error', async () => {
  const a = openWindow()
  await a.say({ type: 'store:open', store: 'broken-store' })
  expect(a.received).toEqual([
    {
      type: 'store:snapshot',
      store: 'broken-store',
      error: 'broken-store.server.ts must default-export a store: defineStore({ actions: { … } })'
    }
  ])
  await a.say({ type: 'store:open', store: 'no-load-store' })
  expect(a.received.at(-1)).toEqual({
    type: 'store:snapshot',
    store: 'no-load-store',
    error: 'no-load-store must define load'
  })
})

test('stores of one file have their own state, changes, and queue', async () => {
  const a = openWindow()
  const b = openWindow()
  const [notes, tags] = ['two-stores#notes', 'two-stores#tags']
  await a.say({ type: 'store:open', store: notes })
  await b.say({ type: 'store:open', store: tags })
  expect(a.received.splice(0)).toMatchObject([{ store: notes, state: { items: ['note'] } }])
  expect(b.received.splice(0)).toMatchObject([{ store: tags, state: { items: ['tag'] } }])

  // A slow action of one store does not hold up the other.
  let slowDone = false
  const slow = a
    .say({ type: 'store:call', store: notes, callId: 'm1', name: 'addSlowly', input: 'slow' })
    .then(() => (slowDone = true))
  await b.say({ type: 'store:call', store: tags, callId: 'm2', name: 'add', input: 'fast' })
  expect(slowDone).toBe(false)
  await slow

  expect(a.received).toMatchObject([
    { type: 'store:change', store: notes, callId: 'm1', rev: 1 },
    { type: 'store:result', store: notes, callId: 'm1' }
  ])
  expect(b.received).toMatchObject([
    { type: 'store:change', store: tags, callId: 'm2', rev: 1 },
    { type: 'store:result', store: tags, callId: 'm2' }
  ])
})

test('only an export made with defineStore opens as a store', async () => {
  const a = openWindow()
  for (const store of ['two-stores', 'two-stores#count', 'two-stores#missing']) {
    await a.say({ type: 'store:open', store })
  }
  const shape = 'defineStore({ actions: { … } })'
  expect(a.received.map(message => 'error' in message && message.error)).toEqual([
    `two-stores.server.ts must default-export a store: ${shape}`,
    `two-stores.server.ts must export a store "count": ${shape}`,
    `two-stores.server.ts must export a store "missing": ${shape}`
  ])
})

test('the actions of a store write to its storage themselves', async () => {
  const a = openWindow()
  const store = 'own-storage'
  await a.say({ type: 'store:open', store })
  expect(a.received.splice(0)).toMatchObject([{ rev: 0, state: { rows: ['first'] } }])
  await a.say({ type: 'store:call', store, callId: 'o1', name: 'add', input: 'second' })
  await a.say({ type: 'store:call', store, callId: 'o2', name: 'add', input: '' })
  expect(a.received.splice(0)).toMatchObject([
    { type: 'store:change', callId: 'o1', rev: 1 },
    { type: 'store:result', callId: 'o1' },
    { type: 'store:result', callId: 'o2', error: 'Text is empty' }
  ])
  // The refused call changed nothing.
  await a.say({ type: 'store:open', store })
  expect(a.received.at(-1)).toMatchObject({ rev: 1, state: { rows: ['first', 'second'] } })
})

test('a change is kept when the returned value is not JSON', async () => {
  const a = openWindow()
  const call = { type: 'store:call', store: 'own-storage', name: 'addAndReturnBigInt' }
  await a.say({ type: 'store:open', store: 'own-storage' })
  await a.say({ ...call, callId: 'b1', input: 'big' })
  expect(a.received.slice(1)).toMatchObject([
    { type: 'store:change', callId: 'b1', patches: [{ op: 'add', value: 'big' }] },
    { type: 'store:result', callId: 'b1' }
  ])
  expect(a.received.at(-1)).not.toHaveProperty('error')
})

test('a state that is not an object or an array answers the open with an error', async () => {
  const a = openWindow()
  await a.say({ type: 'store:open', store: 'number-store' })
  expect(a.received).toEqual([
    {
      type: 'store:snapshot',
      store: 'number-store',
      error: 'number-store: the state must be an object or an array'
    }
  ])
})

test('a new worker loads the state from the storage of the store', async () => {
  const file = join(FIXTURES, 'data', 'counter-store.json')
  await rm(file, { force: true })
  try {
    const a = openWindow()
    await a.say({ type: 'store:open', store: 'counter-store' })
    expect(a.received[0]).toMatchObject({ rev: 0, state: { count: 0 } })
    await a.say({ type: 'store:call', store: 'counter-store', callId: 'n1', name: 'add', input: 2 })
    expect(await Bun.file(file).json()).toEqual({ count: 2 })

    restartWorker(FIXTURES)
    await a.say({ type: 'store:open', store: 'counter-store' })
    expect(a.received.at(-1)).toMatchObject({ rev: 0, state: { count: 2 } })

    // One action can call another with `this`.
    const twice = { type: 'store:call', store: 'counter-store', callId: 'n2', name: 'addTwice' }
    await a.say({ ...twice, input: 1 })
    expect(await Bun.file(file).json()).toEqual({ count: 4 })
  } finally {
    await rm(join(FIXTURES, 'data'), { recursive: true, force: true })
  }
})

const worker = () => getWorkersDebugSnapshot().find(slot => slot.workspacePath === FIXTURES)

test.each([
  ['server code changes', () => reloadModules(['counter-store'], FIXTURES)],
  ['the env changes', () => restartWorker(FIXTURES)]
])('an action running when %s is saved, announced, and answered', async (_reason, replace) => {
  // Start empty: no worker with the store in memory, no data file.
  restartWorker(FIXTURES)
  await rm(join(FIXTURES, 'data'), { recursive: true, force: true })
  try {
    const a = openWindow()
    await a.say({ type: 'store:open', store: 'counter-store' })
    const call = { type: 'store:call', store: 'counter-store', name: 'addSlowly' }
    const calling = a.say({ ...call, callId: 's1', input: 3 })
    while (worker()?.pending !== 1) await Bun.sleep(1)
    replace()
    // A plain function call starts the next worker, and that one is replaced
    // too. The store still waits for the first worker's write.
    await callFunction('with-store-and-fn', 'countWords', stringify(['a b']), FIXTURES)
    reloadModules(['counter-store'], FIXTURES)
    await a.say({ type: 'store:open', store: 'counter-store' })
    await calling
    expect(a.received.slice(1)).toMatchObject([
      { type: 'store:change', callId: 's1', rev: 1 },
      { type: 'store:result', callId: 's1' },
      { type: 'store:snapshot', rev: 0, state: { count: 3 } }
    ])
    expect(a.received.at(-2)).not.toHaveProperty('error')
  } finally {
    restartWorker(FIXTURES)
    await rm(join(FIXTURES, 'data'), { recursive: true, force: true })
  }
})

test('the agent is told about the author guide only when the skill has it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'moi-store-guide-'))
  try {
    // No skill installed: nothing to tell the agent about.
    expect(await getStoreReferencePath(root)).toBeUndefined()

    // A skill from before the remote store: the guide is not added here.
    const skill = join(root, '.claude', 'skills', 'moi-workspace')
    await Bun.write(join(skill, 'SKILL.md'), 'skill')
    const path = join(skill, 'references', 'STORE.md')
    expect(await getStoreReferencePath(root)).toBeUndefined()
    expect(await Bun.file(path).exists()).toBe(false)

    await Bun.write(path, 'guide')
    expect(await getStoreReferencePath(root)).toBe(path)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a worker killed while it starts fails its request and the next one works', async () => {
  restartWorker(FIXTURES)
  const first = callStore(FIXTURES, { store: STORE })
  while (!worker()) await Bun.sleep(1)
  expect(worker()?.ready).toBe(false)
  restartWorker(FIXTURES)

  expect(first).rejects.toThrow('Functions worker exited')
  expect(JSON.parse(await callStore(FIXTURES, { store: STORE }))).toHaveProperty('state')
})
