// Remote store relay (docs/remote-store.md): passes `store:*` messages from a
// workspace socket to the workspace's functions worker and the answers back.
// It keeps no state; the worker holds every store.
import {
  isStoreClientMessage,
  type StoreCallReply,
  type StoreServerMessage,
  type StoreSnapshot
} from '@/lib/store'

import type { HarnessType } from '@/lib/types'
import { join } from 'node:path'

import { remoteStoreEnabled } from '../app-config'
import { publishStoreMessage, storeTopic } from '../events'
import { STORE_REFERENCE_SOURCE_PATH } from '../skills/template'
import { skillsDirFor } from '../workspaces/init'
import { callStore } from './functions'

// The installed author guide, told to the agent while the experiment is on.
export async function getStoreReferencePath(
  workspacePath: string,
  harness?: HarnessType
): Promise<string | undefined> {
  if (!remoteStoreEnabled()) return undefined
  const skill = join(skillsDirFor(workspacePath, harness), 'moi-workspace')
  const path = join(skill, 'references', 'STORE.md')
  if (await Bun.file(path).exists()) return path
  // A skill installed while the experiment was off has no guide yet: add it.
  if (!(await Bun.file(join(skill, 'SKILL.md')).exists())) return undefined
  const copied = await Bun.write(path, Bun.file(STORE_REFERENCE_SOURCE_PATH)).catch(() => undefined)
  return copied === undefined ? undefined : path
}

export type StoreSocket = {
  send: (data: string) => unknown
  subscribe: (topic: string) => unknown
}

const DISABLED = 'Remote store is off. Start Moi with --experimental-remote-store'
const INVALID = 'Invalid store or action name'

function send(ws: StoreSocket, message: StoreServerMessage) {
  ws.send(JSON.stringify(message))
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error')

export async function handleStoreMessage(
  ws: StoreSocket,
  text: string,
  workspaceId: string,
  workspacePath: string
): Promise<void> {
  let message: unknown
  try {
    message = JSON.parse(text)
  } catch {
    return
  }
  if (!isStoreClientMessage(message)) {
    // A name the wire format refuses: answer, so the window does not wait forever.
    const { type, store, callId } = (message ?? {}) as Record<string, unknown>
    if (typeof store !== 'string') return
    if (type === 'store:open') {
      send(ws, { type: 'store:snapshot', store, error: INVALID })
    } else if (type === 'store:call' && typeof callId === 'string') {
      send(ws, { type: 'store:result', store, callId, error: INVALID })
    }
    return
  }
  const { store } = message

  // Experiment off: answer with an error, so the window does not wait forever.
  // The worker is never asked.
  if (!remoteStoreEnabled()) {
    if (message.type === 'store:open') {
      send(ws, { type: 'store:snapshot', store, error: DISABLED })
    } else {
      send(ws, { type: 'store:result', store, callId: message.callId, error: DISABLED })
    }
    return
  }

  if (message.type === 'store:open') {
    try {
      const snapshot = JSON.parse(
        await callStore(workspacePath, { module: store })
      ) as StoreSnapshot
      // Subscribe and answer in one step: every change after this snapshot
      // reaches the socket, and none before it.
      ws.subscribe(storeTopic(workspaceId, store))
      send(ws, { type: 'store:snapshot', store, ...snapshot })
    } catch (error) {
      send(ws, { type: 'store:snapshot', store, error: errorMessage(error) })
    }
    return
  }

  const { callId, name, input } = message
  try {
    const reply = JSON.parse(
      await callStore(workspacePath, { module: store, name, input, callId })
    ) as StoreCallReply
    // The change goes to every window first, the caller included; then the
    // caller alone gets the result.
    if (reply.patches.length > 0) {
      const { epoch, rev, patches } = reply
      publishStoreMessage(workspaceId, { type: 'store:change', store, epoch, rev, patches, callId })
    }
    send(ws, { type: 'store:result', store, callId, result: reply.result })
  } catch (error) {
    send(ws, { type: 'store:result', store, callId, error: errorMessage(error) })
  }
}
