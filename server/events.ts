import type { CollabServerMessage } from '@/lib/collab/types'
import { isSharedWorkspaceEvent, type ServerEvent } from '@/lib/events'
import type { StoreServerMessage } from '@/lib/store'

export const EVENTS_TOPIC = 'events'
export const HARNESS_EVENTS_TOPIC = 'harness-events'
export const workspaceEventsTopic = (workspaceId: string) => `workspace-events:${workspaceId}`

type EventPublisher = { publish: (topic: string, data: string) => unknown }
let publisher: EventPublisher | null = null

export function setEventServer(server: EventPublisher) {
  publisher = server
}

export function publishWorkspacePresence(workspaceId: string, message: CollabServerMessage) {
  publisher?.publish(workspaceEventsTopic(workspaceId), JSON.stringify(message))
}

// One topic per store: only sockets that opened the store get its changes.
export const storeTopic = (workspaceId: string, store: string) => `store:${workspaceId}:${store}`

export function publishStoreMessage(workspaceId: string, message: StoreServerMessage) {
  publisher?.publish(storeTopic(workspaceId, message.store), JSON.stringify(message))
}

export function publishEvent(msg: ServerEvent) {
  if (isSharedWorkspaceEvent(msg)) {
    const { workspaceId, ...event } = msg
    publisher?.publish(workspaceEventsTopic(workspaceId), JSON.stringify(event))
    if (msg.type === 'workspace-config:changed') {
      publisher?.publish(EVENTS_TOPIC, JSON.stringify({ type: 'workspaces-list:changed' }))
    }
  } else {
    const harness = msg.type === 'harness:changed' || msg.type === 'workspace-harness:switched'
    publisher?.publish(harness ? HARNESS_EVENTS_TOPIC : EVENTS_TOPIC, JSON.stringify(msg))
  }
}
