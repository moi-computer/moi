import type { WorkspaceEntry, HarnessType } from '@/lib/types'
import { isSwitchableHarness } from '@/lib/harness-types'
import { harnessFor, isRegisteredHarness } from '../harness/registry'
import { harnessStore } from '../harness/auth'
import { getWorkspaceSkillsStatus } from '../skills/update'
import { publishEvent } from '../events'
import { updateWorkspaceState } from '../workspace-state'
import { getWorkspace, updateWorkspaceHarness } from './registry'
import { HarnessTransitionError, withHarnessTransition } from './harness-transition'
import { installWorkspaceSkills } from '../skills/workspace'

// Keep successful preparation for this server lifetime; failed attempts can retry.
const preparation = new Map<string, Promise<void>>()
export function prepareWorkspaceHarness(ws: WorkspaceEntry): Promise<void> {
  const key = `${ws.path}:${ws.harness ?? 'claude-code'}`
  let pending = preparation.get(key)
  if (!pending) {
    pending = getWorkspaceSkillsStatus(ws.path, ws.harness)
      .then(async status => {
        if (status.skills.some(skill => !skill.installed))
          await installWorkspaceSkills(ws.path, ws.harness)
      })
      .catch(error => {
        preparation.delete(key)
        throw error
      })
    preparation.set(key, pending)
  }
  return pending
}

export async function changeWorkspaceHarness(ws: WorkspaceEntry, next: HarnessType) {
  return withHarnessTransition(ws, async () => {
    const current = await getWorkspace(ws.id)
    if (!current) throw new HarnessTransitionError('Workspace not found')
    const previousHarness = current.harness ?? 'claude-code'
    const harness = harnessFor(current)
    if (!isSwitchableHarness(previousHarness) || !isSwitchableHarness(next))
      throw new HarnessTransitionError('This workspace’s agent cannot be changed')
    // An ACP harness must be in the user's harness list.
    if (!isRegisteredHarness(next)) throw new HarnessTransitionError('This agent is not set up')
    if (next === previousHarness) {
      // A synced reference has no saved choice until the member picks an agent.
      return current.remote && !current.harness ? updateWorkspaceHarness(ws.id, next) : current
    }
    if (harness.activeSessions().some(session => session.workspaceId === ws.id))
      throw new HarnessTransitionError('Wait for the agent to finish before changing it')
    const before = await updateWorkspaceState(current, state => {
      const before = structuredClone(state)
      state.chatDefaults = {}
      state.selected = {}
      delete state.pinnedSessionId
      for (const view of Object.values(state.pendingViews)) {
        delete view.buildSessionId
        view.status = 'draft'
        delete view.error
      }
      return before
    })
    let updated: WorkspaceEntry
    try {
      updated = await updateWorkspaceHarness(ws.id, next)
    } catch (error) {
      await updateWorkspaceState(current, state => Object.assign(state, before)).catch(error => {
        console.error('Could not restore workspace state', error)
      })
      throw error
    }
    // Capture and dispose the old runtime before allowing another transition.
    // stopWorkspace only signals local processes; it does not wait for their exit.
    try {
      harness.stopWorkspace?.(current.path)
    } catch (error) {
      console.error('Could not stop previous workspace runtime', error)
    }
    harnessStore.invalidate(current)
    publishEvent({ type: 'workspace-harness:switched', workspaceId: ws.id, harness: next })
    return updated
  })
}
