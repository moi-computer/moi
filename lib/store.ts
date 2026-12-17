// Wire format of the remote store (docs/remote-store.md). Every message rides
// the workspace events socket and has a `type` that starts with `store:`.
import type { Patch } from 'immer'
import type { JsonValue } from 'moi'

export type StoreClientMessage =
  | { type: 'store:open'; store: string }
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

// A store is named by the key of its server module: `views/todo` for the default
// export, `views/todo#tags` for the export `tags`.
export function storeName(module: string, exportName: string): string {
  return exportName === 'default' ? module : `${module}#${exportName}`
}

export function parseStoreName(value: unknown): { module: string; exportName: string } | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^([A-Za-z0-9_$-]+(?:[./][A-Za-z0-9_$-]+)*)(?:#([A-Za-z0-9_$]+))?$/.exec(value)
  // One store, one name: `views/todo#default` would be a second copy of `views/todo`.
  if (!match?.[1] || match[2] === 'default') return undefined
  return { module: match[1], exportName: match[2] ?? 'default' }
}

function isActionName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_$]+$/.test(value)
}

export function isStoreClientMessage(value: unknown): value is StoreClientMessage {
  if (typeof value !== 'object' || value === null) return false
  const message = value as { type?: unknown; store?: unknown; callId?: unknown; name?: unknown }
  if (!parseStoreName(message.store)) return false
  if (message.type === 'store:open') return true
  return (
    message.type === 'store:call' &&
    typeof message.callId === 'string' &&
    message.callId.length > 0 &&
    message.callId.length <= 64 &&
    isActionName(message.name)
  )
}
