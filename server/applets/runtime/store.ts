// Browser-only runtime of `moi/store` (docs/remote-store.md). The store logic
// and the socket belong to the host; this file is the applet-facing surface.
import { useRef, useState, useSyncExternalStore } from 'react'
import type { StoreConnection, StoreView } from 'moi/store'
import type { Guess, StoreClient, StoreHub } from '../../../client/features/store/store-client'

import { STORE_RESERVED_NAMES } from '../../../lib/store'
import { __getBridge } from './moi'

type Bridge = { readonly store?: StoreHub }
// A `.server` import: stubs that know their module and function name (rpc.ts).
type ServerStubs = Record<string, { __rpc?: { module: string; name: string } }>
type Definition = { server: ServerStubs; client?: Record<string, Guess | undefined> }
type Client = Pick<StoreClient, 'subscribe' | 'getView' | 'getConnection' | 'call'>

const UNAVAILABLE = 'Remote store is unavailable'
const unavailableView = { loaded: false, state: undefined, syncError: UNAVAILABLE }
const unavailable: Client = {
  subscribe: () => () => {},
  getView: () => unavailableView,
  getConnection: () => 'closed',
  call: () => Promise.reject(new Error(UNAVAILABLE))
}

// Handle → its lazy connection. `createStore` runs while the applet module is
// evaluated, before the host attaches the bridge, so nothing connects until
// the first hook or action call.
const connections = new WeakMap<object, () => Client>()

export function createStore(definition: Definition) {
  const module = Object.values(definition.server)[0]?.__rpc?.module
  let client: Client | undefined
  const connect = (): Client => {
    if (client) return client
    const hub = (__getBridge() as Bridge | null)?.store
    if (!hub || !module) {
      console.warn(`[moi/store] ${UNAVAILABLE}. Stores stay empty and actions reject.`)
      return (client = unavailable)
    }
    return (client = hub.open(module))
  }

  const handle: Record<string, (input?: unknown) => Promise<unknown>> = {}
  for (const name of Object.keys(definition.server)) {
    if (STORE_RESERVED_NAMES.includes(name)) continue
    handle[name] = input => connect().call(name, input, definition.client?.[name])
  }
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
