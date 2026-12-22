import { homedir } from 'node:os'
import type { LoginHarnessType } from '@/lib/harnesses'
import { agentCommand } from '../agent-launcher'
import { requireHarnessExecutable } from './executable'
import { findAvailableDefault, savedDefaultHarness } from './default'
import { harnessStore } from './auth'
import { harnessFor } from './registry'

const pending = new Map<LoginHarnessType, Promise<void>>()

export function logoutHarness(id: LoginHarnessType): Promise<void> {
  const existing = pending.get(id)
  if (existing) return existing
  const logout = logoutAccount(id).finally(() => pending.delete(id))
  pending.set(id, logout)
  return logout
}

async function logoutAccount(id: LoginHarnessType) {
  // A cached working account may have since been replaced by an API key.
  const current = await harnessStore.getAvailability(id, true)
  if (current.status !== 'available' || !current.canLogout) {
    throw new Error('This account cannot be logged out from Moi')
  }

  const args = id === 'claude-code' ? ['auth', 'logout'] : ['logout']
  const child = Bun.spawn(agentCommand([requireHarnessExecutable(id), ...args]), {
    cwd: homedir(),
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    timeout: 15_000
  })
  if ((await child.exited) !== 0) throw new Error('Couldn’t log out. Try again')

  // Long-lived agents can otherwise keep using the old account after logout.
  harnessFor(id).onLogout?.()
  harnessStore.invalidateHarness(id)
  const next = await harnessStore.refresh(id)
  if (next.status === 'available' && next.canLogout) throw new Error('Couldn’t log out. Try again')
  const saved = savedDefaultHarness()
  if (!saved || saved === id) await findAvailableDefault(id)
}
