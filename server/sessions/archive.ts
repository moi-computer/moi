import type { WorkspaceEntry } from '@/lib/types'
import { viewTabId } from '@/lib/workspace-tabs'
import { harnessFor } from '../harness/registry'
import { clearSelectedSession } from './selected'
import { readWorkspaceState } from '../workspace-state'
import { broadcast } from '../state'

export async function archiveWorkspaceSession(
  ws: WorkspaceEntry,
  sessionId: string,
  stoppedSessionId?: string
) {
  const harness = harnessFor(ws)
  if (!harness.archiveSession) throw new Error('Chat archiving is not supported')
  if (sessionId !== stoppedSessionId) await harness.interrupt(ws.id, sessionId)
  await harness.archiveSession(ws, sessionId)
  await clearSelectedSession(ws, sessionId)
  broadcast(ws.id, { type: 'session:archived', sessionId })
}

export async function archiveViewSessions(
  ws: WorkspaceEntry,
  viewId: string,
  stoppedSessionId?: string
) {
  if (!ws.harness) return
  const tabId = viewTabId(viewId)
  const { sessions } = await readWorkspaceState(ws)
  for (const [sessionId, session] of Object.entries(sessions)) {
    if (session.tabId === tabId) await archiveWorkspaceSession(ws, sessionId, stoppedSessionId)
  }
}
