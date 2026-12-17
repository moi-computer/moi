// Browser-only runtime of `moi/store` (docs/remote-store.md). The store logic
// and the socket belong to the host; this file is the applet-facing surface.
import { useRef, useState, useSyncExternalStore } from 'react'
import type { StoreConnection, StoreView } from 'moi/store'
import type { Guess, StoreClient, StoreHub } from '../../../client/features/store/store-client'

import { __getBridge } from './moi'

type Bridge = { readonly storeHub?: StoreHub }
type Client = Pick<StoreClient, 'subscribe' | 'getView' | 'getConnection' | 'call'>
type Action = (input?: unknown) => Promise<unknown>

const UNAVAILABLE = 'Remote store is unavailable'
const unavailableView = { loaded: false, state: undefined, syncError: UNAVAILABLE }
const unavailable: Client = {
  subscribe: () => () => {},
  getView: () => unavailableView,
  getConnection: () => 'closed',
  call: () => Promise.reject(new Error(UNAVAILABLE))
}

// Handle → its lazy connection. A handle is made while the applet module is
// evaluated, before the host attaches the bridge, so nothing connects until
// the first hook or action call.
const connections = new WeakMap<object, () => Client>()

// What the build puts in place of each store a server file exports: `__store(name)`.
// The browser never runs `defineStore`; it gets only the store's name.
export function __store(name?: string) {
  const guesses: Record<string, Guess | undefined> = {}
  let client: Client | undefined
  let warned = false
  const connect = (): Client => {
    if (client) return client
    const hub = (__getBridge() as Bridge | null)?.storeHub
    if (!hub || !name) {
      if (!warned) console.warn(`[moi/store] ${UNAVAILABLE}. Stores stay empty and actions reject.`)
      warned = true
      // Not kept: the host may attach the bridge after an early call.
      return unavailable
    }
    return (client = hub.open(name))
  }
  // Adds the browser versions of the actions, shown until the server answers.
  const optimistic = (added: Record<string, Guess | undefined>) =>
    void Object.assign(guesses, added)

  // The browser does not know the server's action names, so every other
  // property of the handle is an action. The server refuses a name it does not have.
  const actions = new Map<string, Action>()
  const handle = new Proxy<Record<string, Action>>(
    {},
    {
      get(_target, name) {
        // Not `then` or `toJSON`: `await` and `JSON.stringify` look for them
        // on any object and would call them as actions.
        if (typeof name !== 'string' || name === 'then' || name === 'toJSON') return undefined
        if (name === 'optimistic') return optimistic
        let action = actions.get(name)
        if (!action) {
          // Bound, so one guess can call another with `this`, like actions do.
          action = input => connect().call(name, input, guesses[name]?.bind(guesses))
          actions.set(name, action)
        }
        return action
      }
    }
  )
  connections.set(handle, connect)
  return handle
}

function clientOf(store: object): Client {
  return connections.get(store)?.() ?? unavailable
}

export function useStore(store: object, select?: (state: unknown) => unknown): StoreView<unknown> {
  const client = clientOf(store)
  // The last answer, reused while nothing it depends on changed, so the
  // component renders again only for a new selected value.
  const last = useRef<{ view: unknown; select: unknown; out: StoreView<unknown> }>(undefined)
  const getSnapshot = (): StoreView<unknown> => {
    const view = client.getView()
    const previous = last.current
    if (previous && previous.view === view && previous.select === select) return previous.out
    const data = view.loaded ? (select ? select(view.state) : view.state) : undefined
    const out =
      previous &&
      previous.out.loaded === view.loaded &&
      previous.out.syncError === view.syncError &&
      Object.is(previous.out.data, data)
        ? previous.out
        : ({ loaded: view.loaded, data, syncError: view.syncError } as StoreView<unknown>)
    last.current = { view, select, out }
    return out
  }
  return useSyncExternalStore(client.subscribe, getSnapshot, getSnapshot)
}

export function useStoreConnection(store: object): StoreConnection {
  const client = clientOf(store)
  return useSyncExternalStore(client.subscribe, client.getConnection, client.getConnection)
}

// Pending and error state of one action for one component. `run` never throws.
export function useAction(action: (...args: unknown[]) => Promise<unknown>) {
  const [state, setState] = useState<{ pending: number; error?: string }>({ pending: 0 })
  const run = async (...args: unknown[]) => {
    setState(current => ({ pending: current.pending + 1 }))
    try {
      const result = await action(...args)
      setState(current => ({ ...current, pending: current.pending - 1 }))
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setState(current => ({ pending: current.pending - 1, error: message }))
      return undefined
    }
  }
  return { run, isPending: state.pending > 0, error: state.error }
}
