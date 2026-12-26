import { isLoginHarness, type HarnessType } from '@/lib/harnesses'
import { ensureDefaultHarness } from '../harness/default'
import type { HarnessAvailability, WorkspaceEntry } from '@/lib/types'
import { harnessStore } from '../harness/auth'
import { hasWorkspaceAuthOverrides } from '../harness/workspace-auth'
import { resolveWorkspaceEnv } from './env'

export async function workspaceOverridesAuth(harness: HarnessType, path: string) {
  return (
    isLoginHarness(harness) && hasWorkspaceAuthOverrides(harness, await resolveWorkspaceEnv(path))
  )
}

export async function workspaceHarnessAvailability(
  ws: WorkspaceEntry,
  fresh = false
): Promise<HarnessAvailability> {
  const { harness } = ws
  if (!harness) return { status: 'login-required', reason: 'Connect an agent to start a chat' }
  const shared = isLoginHarness(harness) && !(await workspaceOverridesAuth(harness, ws.path))
  return harnessStore.getAvailability(shared ? harness : ws, fresh)
}

export async function chooseWorkspaceHarness(path?: string) {
  const { harness, newlySelected } = await ensureDefaultHarness()
  if (!harness) return
  const overrides = path && (await workspaceOverridesAuth(harness, path))
  if (newlySelected && !overrides) return harness
  const target = overrides ? { id: path, path, harness } : harness
  const availability = await harnessStore.getAvailability(target, true)
  if (availability.status === 'available') return harness
}
