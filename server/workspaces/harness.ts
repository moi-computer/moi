import { isLoginHarness, type HarnessType } from '@/lib/harnesses'
import { findAvailableDefault, savedDefaultHarness } from '../harness/default'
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
  const saved = savedDefaultHarness()
  const harness = saved ?? (await findAvailableDefault())
  if (!harness) return
  const target =
    path && (await workspaceOverridesAuth(harness, path)) ? { id: path, path, harness } : harness
  if (!saved && target === harness) return harness
  const availability = await harnessStore.getAvailability(target, true)
  if (availability.status === 'available') return harness
}
