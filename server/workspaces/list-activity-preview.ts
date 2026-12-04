import { publishEvent } from '../events'
import { harnessFor } from '../harness/registry'
import type { WorkspaceActivityPreview } from '../harness/types'
import type { WorkspaceEntry } from '@/lib/types'

// A slow agent can finish after the list has rendered. Share the lookup across
// list requests and publish only if the late result changes what the card shows.
type Activity = {
  last: WorkspaceActivityPreview
  pending?: Promise<WorkspaceActivityPreview>
}
const activity = new Map<string, Activity>()

export async function listActivityPreview(ws: WorkspaceEntry, includeMessage: boolean) {
  const key = JSON.stringify([ws.path, ws.harness, ws.agentId, includeMessage])
  const entry: Activity = activity.get(key) ?? { last: {} }
  activity.set(key, entry)
  if (!entry.pending) {
    let late = false
    const pending = harnessFor(ws)
      .workspacePreview(ws, includeMessage)
      .then(next => {
        const changed =
          next.firstUserMessage !== entry.last.firstUserMessage ||
          next.updatedAt !== entry.last.updatedAt
        entry.last = next
        if (late && changed) publishEvent({ type: 'workspaces-list:changed' })
        return next
      })
      .catch(() => entry.last)
    entry.pending = Promise.race([
      pending,
      Bun.sleep(100).then(() => {
        late = true
        return entry.last
      })
    ])
    void pending.finally(() => {
      entry.pending = undefined
    })
  }
  return entry.pending
}
