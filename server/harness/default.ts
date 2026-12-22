import { isSwitchableHarness, switchableHarnesses, type HarnessType } from '@/lib/harnesses'
import { getAppSettings, setDefaultHarness } from '../app-settings'
import { harnessStore } from './auth'
import { isRegisteredHarness, registeredHarnessIds } from './registry'

export function savedDefaultHarness() {
  const { defaultHarness } = getAppSettings()
  if (isSwitchableHarness(defaultHarness) && isRegisteredHarness(defaultHarness))
    return defaultHarness
}

// Only explicit logout can replace a saved agent that is still registered.
export function selectDefaultHarness(ids: string[], loggedOut?: HarnessType) {
  const saved = savedDefaultHarness()
  if (saved && saved !== loggedOut) return saved
  const next = switchableHarnesses(ids).find(id => harnessStore.current(id)?.status === 'available')
  setDefaultHarness(next)
  return next
}

export async function findAvailableDefault(loggedOut?: HarnessType) {
  const candidates = registeredHarnessIds().filter(
    id => isSwitchableHarness(id) && id !== loggedOut
  )
  await Promise.all(candidates.map(id => harnessStore.getAvailability(id, true)))
  return selectDefaultHarness(candidates, loggedOut)
}
