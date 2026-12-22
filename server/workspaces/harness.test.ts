import { expect, spyOn, test } from 'bun:test'
import { harnessStore } from '../harness/auth'
import * as registry from '../harness/registry'
import { chooseWorkspaceHarness } from './harness'

test('local workspaces can select ready ACP agents, shared references cannot', async () => {
  const ids = spyOn(registry, 'registeredHarnessIds').mockReturnValue([
    'claude-code',
    'codex',
    'acp:demo'
  ])
  const availability = spyOn(harnessStore, 'getAvailability').mockImplementation(async id =>
    id === 'acp:demo' ? { status: 'available' } : { status: 'login-required', reason: 'Signed out' }
  )
  try {
    expect(await chooseWorkspaceHarness()).toBe('acp:demo')
    expect(await chooseWorkspaceHarness({ remote: true })).toBeUndefined()
    availability.mockResolvedValue({ status: 'available' })
    expect(await chooseWorkspaceHarness()).toBe('claude-code')
    expect(await chooseWorkspaceHarness({ detectedHarness: 'acp:demo' })).toBe('acp:demo')
  } finally {
    availability.mockRestore()
    ids.mockRestore()
  }
})
