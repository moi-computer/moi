// Wire format of the remote store (docs/remote-store.md). Every message rides
// the workspace events socket and starts with `"type":"store:`.
import type { Patch } from 'immer'
import type { JsonValue } from 'moi'

export type StoreClientMessage =
  | { type: 'store:open'; store: string }
  | { type: 'store:close'; store: string }
  | { type: 'store:call'; store: string; callId: string; name: string; input?: JsonValue }

// `epoch` names one loaded copy of the store in the worker; `rev` counts its changes.
export type StoreSnapshot = { epoch: string; rev: number; state: JsonValue }

export type StoreServerMessage =
  | ({ type: 'store:snapshot'; store: string } & (StoreSnapshot | { error: string }))
  | {
      type: 'store:change'
      store: string
      epoch: string
      rev: number
      patches: Patch[]
      callId: string
    }
  | { type: 'store:result'; store: string; callId: string; result?: JsonValue; error?: string }

// What the worker answers for one action call.
export type StoreCallReply = { epoch: string; rev: number; patches: Patch[]; result?: JsonValue }

// Exports of a `.store.server.ts` file that are not actions.
export const STORE_RESERVED_NAMES = ['load', 'save', 'dispose']

// A store is a server module whose key ends with `.store`, e.g. `views/todo.store`.
export function isStoreKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_$-]+(?:\/[A-Za-z0-9_$-]+)*\.store$/.test(value)
}

function isActionName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_$]+$/.test(value) &&
    !STORE_RESERVED_NAMES.includes(value)
  )
}

export function isStoreClientMessage(value: unknown): value is StoreClientMessage {
  if (typeof value !== 'object' || value === null) return false
  const message = value as { type?: unknown; store?: unknown; callId?: unknown; name?: unknown }
  if (!isStoreKey(message.store)) return false
  if (message.type === 'store:open' || message.type === 'store:close') return true
  return (
    message.type === 'store:call' &&
    typeof message.callId === 'string' &&
    message.callId.length > 0 &&
    message.callId.length <= 64 &&
    isActionName(message.name)
  )
}
