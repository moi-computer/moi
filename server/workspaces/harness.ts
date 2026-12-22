import {
  isLoginHarness,
  isSwitchableHarness,
  LOGIN_HARNESSES,
  orderHarnesses,
  type HarnessType
} from '@/lib/harnesses'
import { registeredHarnessIds } from '../harness/registry'
import type { HarnessAvailability, WorkspaceEntry } from '@/lib/types'
import { harnessStore } from '../harness/auth'
import { hasWorkspaceAuthOverrides } from '../harness/workspace-auth'
import { resolveWorkspaceEnv } from './env'

export async function workspaceHarnessAvailability(
  ws: WorkspaceEntry,
  fresh = false
): Promise<HarnessAvailability> {
  const { harness } = ws
  if (!harness) return { status: 'login-required', reason: 'Connect an agent to start a chat' }
  if (isLoginHarness(harness)) {
    const env = await resolveWorkspaceEnv(ws.path)
    if (!hasWorkspaceAuthOverrides(harness, env))
      return harnessStore.getAvailability(harness, fresh)
  }
  return harnessStore.getAvailability(ws, fresh)
}

type WorkspaceHarnessOptions = {
  path?: string
  detectedHarness?: HarnessType
  remote?: boolean
}

export async function chooseWorkspaceHarness({
  path,
  detectedHarness,
  remote
}: WorkspaceHarnessOptions = {}) {
  const env = path ? await resolveWorkspaceEnv(path) : {}
  // Shared references only support the built-in login providers on first registration.
  const candidates = remote
    ? LOGIN_HARNESSES
    : orderHarnesses(registeredHarnessIds()).filter(isSwitchableHarness)
  const results = await Promise.all(
    candidates.map(harness =>
      harnessStore.getAvailability(
        path && hasWorkspaceAuthOverrides(harness, env) ? { id: path, path, harness } : harness
      )
    )
  )
  const ready = candidates.filter((_, index) => results[index].status === 'available')
  return ready.find(id => id === detectedHarness) ?? ready.at(0)
}
