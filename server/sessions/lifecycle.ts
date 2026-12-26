import { updateWorkspaceState, type WorkspaceRef } from '../workspace-state'
import { broadcast } from '../state'
import { renameBuildSession } from './pending-views'
import { rememberSessionRename, renameSessionSelection } from './selected'
import { renameSessionEntry } from './store'

// When a harness replaces a temporary chat id, update tabs, pins, forks and
// pending views in one write so a crash cannot leave them pointing at different ids.
export async function renameSessionReferences(ws: WorkspaceRef, from: string, to: string) {
  if (from === to) return
  rememberSessionRename(ws.id, from, to)
  await updateWorkspaceState(ws, state => {
    renameSessionEntry(state, from, to)
    renameSessionSelection(state, from, to)
    renameBuildSession(state, from, to)
  })
  broadcast(ws.id, { type: 'session:renamed', from, to })
}
