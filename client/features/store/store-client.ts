// Browser side of the remote store (docs/remote-store.md). Plain logic, no
// React: one StoreClient per store, one StoreHub per workspace socket.
import { applyPatches, enablePatches, produce } from 'immer'

import type { ReconnectingSocket } from '@/client/runtime/reconnecting-socket'
import type { StoreClientMessage, StoreServerMessage } from '@/lib/store'

enablePatches()

export type StoreConnection = 'connecting' | 'open' | 'closed'

// What `useStore` reads. A new object only when one of its fields changed.
export type StoreView = { loaded: boolean; state: unknown; syncError?: string }

// The browser's version of an action: runs on a draft of the state on screen.
export type Guess = (state: never, input: never, ctx: { callId: string }) => unknown

type Position = { epoch: string; rev: number }
type WaitingCall = { callId: string; input: unknown; guess?: Guess }
type Settle = { resolve: (result: unknown) => void; reject: (error: Error) => void }

export class StoreClient {
  // The server's state as far as this window has it.
  private confirmed: unknown
  private epoch: string | undefined
  private rev = 0
  private loaded = false
  private syncError: string | undefined
  // The last change that did not fit: a `store:open` is on its way to catch up
  // with it. Undefined: changes apply one by one.
  private catchingUp: Position | undefined
  // This window's calls the server has not answered yet, oldest first.
  private waiting: WaitingCall[] = []
  private promises = new Map<string, Settle>()
  private view: StoreView = { loaded: false, state: undefined }
  private connection: StoreConnection = 'connecting'
  private listeners = new Set<() => void>()

  constructor(
    private readonly store: string,
    private readonly send: (message: StoreClientMessage) => boolean
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  getView = (): StoreView => this.view
  getConnection = (): StoreConnection => this.connection

  async call(name: string, value: unknown, guess?: Guess): Promise<unknown> {
    // A copy, as the server gets it: Immer freezes what a guess puts in the state,
    // and the caller may change its object later.
    const input: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value))
    const callId = crypto.randomUUID()
    const message = { type: 'store:call', store: this.store, callId, name, input }
    // No offline queue: a call needs an open socket.
    if (this.connection !== 'open' || !this.send(message as StoreClientMessage)) {
      throw new Error('Not connected')
    }
    this.waiting.push({ callId, input, guess })
    this.refresh()
    return new Promise((resolve, reject) => this.promises.set(callId, { resolve, reject }))
  }

  socketOpened() {
    this.connection = 'open'
    this.requestSnapshot()
    this.refresh()
  }

  // Waiting calls are never sent again, so an action cannot run twice. The
  // last known state stays on screen until the next snapshot.
  socketClosed() {
    this.connection = 'closed'
    for (const { reject } of this.promises.values()) reject(new Error('Connection lost'))
    this.promises.clear()
    this.waiting = []
    this.catchingUp = undefined
    this.refresh()
  }

  receive(message: StoreServerMessage) {
    if (message.type === 'store:snapshot') {
      const skipped = this.catchingUp
      this.catchingUp = undefined
      if ('error' in message) {
        this.syncError = message.error
      } else {
        this.syncError = undefined
        // Nothing changed while this window was away: keep the same objects.
        if (!this.loaded || message.epoch !== this.epoch || message.rev !== this.rev) {
          this.confirmed = message.state
          this.epoch = message.epoch
          this.rev = message.rev
          this.loaded = true
        }
        // Read before the change that went by: ask once more.
        if (skipped && this.isBehind(skipped)) this.requestSnapshot()
      }
    } else if (message.type === 'store:change') {
      if (!this.isBehind(message)) return
      if (message.epoch !== this.epoch || message.rev !== this.rev + 1 || !this.apply(message)) {
        // Not the next change of the copy this window has: read it all again.
        // One request at a time: a new worker sends many such changes before
        // its first snapshot arrives.
        const asked = this.catchingUp !== undefined
        this.catchingUp = message
        if (!asked) this.requestSnapshot()
        return
      }
      // The caller's own change: its guess leaves in the same step the real
      // change lands.
      this.dropWaiting(message.callId)
    } else {
      this.dropWaiting(message.callId)
      const settle = this.promises.get(message.callId)
      this.promises.delete(message.callId)
      if (message.error === undefined) settle?.resolve(message.result)
      else settle?.reject(new Error(message.error))
    }
    this.refresh()
  }

  // The server has a change this window's copy does not. Epochs have no order:
  // another epoch always counts.
  private isBehind(change: Position): boolean {
    return change.epoch !== this.epoch || change.rev > this.rev
  }

  private requestSnapshot() {
    this.send({ type: 'store:open', store: this.store })
  }

  private apply(change: Extract<StoreServerMessage, { type: 'store:change' }>): boolean {
    try {
      this.confirmed = applyPatches(this.confirmed as object, change.patches)
      this.rev = change.rev
      this.syncError = undefined
      return true
    } catch {
      return false
    }
  }

  private dropWaiting(callId: string) {
    this.waiting = this.waiting.filter(call => call.callId !== callId)
  }

  // State on screen = confirmed state + the guess of every waiting call, in order.
  private refresh() {
    let state = this.confirmed
    if (this.loaded) {
      for (const { callId, input, guess } of this.waiting) {
        if (!guess) continue
        try {
          state = produce(state, (draft: unknown) => {
            guess(draft as never, input as never, { callId })
          })
        } catch {
          // A guess that does not fit the newer state shows nothing.
        }
      }
    }
    const { view, loaded, syncError } = this
    if (view.loaded !== loaded || view.state !== state || view.syncError !== syncError) {
      this.view = { loaded, state, syncError }
    }
    for (const listener of this.listeners) listener()
  }
}

// All stores of one workspace share that workspace's events socket.
export class StoreHub {
  private clients = new Map<string, StoreClient>()
  private socket: ReconnectingSocket | undefined

  open(store: string): StoreClient {
    let client = this.clients.get(store)
    if (!client) {
      client = new StoreClient(store, message => this.socket?.send(message) ?? false)
      this.clients.set(store, client)
    }
    // Ask again on every open: a reloaded applet gets a store that failed before.
    if (this.socket?.isOpen) client.socketOpened()
    return client
  }

  // Returns the function that detaches the socket again.
  attach(socket: ReconnectingSocket): () => void {
    this.socket = socket
    const unsubscribe = socket.subscribe({
      open: () => this.clients.forEach(client => client.socketOpened()),
      close: () => this.clients.forEach(client => client.socketClosed()),
      message: message => {
        if (typeof message.type !== 'string' || !message.type.startsWith('store:')) return
        const storeMessage = message as StoreServerMessage
        this.clients.get(storeMessage.store)?.receive(storeMessage)
      }
    })
    if (socket.isOpen) this.clients.forEach(client => client.socketOpened())
    return () => {
      unsubscribe()
      if (this.socket !== socket) return
      this.socket = undefined
      this.clients.forEach(client => client.socketClosed())
    }
  }
}

const hubs = new Map<string, StoreHub>()

export function storeHub(workspaceId: string): StoreHub {
  let hub = hubs.get(workspaceId)
  if (!hub) {
    hub = new StoreHub()
    hubs.set(workspaceId, hub)
  }
  return hub
}
