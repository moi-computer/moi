import { switchableHarnesses, type HarnessType } from '@/lib/harnesses'
import { getAppSettings, setDefaultHarness } from '../app-settings'
import { harnessStore } from './auth'
import { registeredHarnessIds } from './registry'

type DefaultHarnessOptions = {
  checkedIds?: string[]
  loggedOut?: HarnessType
}

export async function ensureDefaultHarness({ checkedIds, loggedOut }: DefaultHarnessOptions = {}) {
  const candidates = switchableHarnesses(checkedIds ?? registeredHarnessIds()).filter(
    id => id !== loggedOut
  )
  // Expiry keeps the saved choice. Only removal or explicit logout replaces it.
  function savedChoice() {
    const { defaultHarness } = getAppSettings()
    return candidates.find(id => id === defaultHarness)
  }

  let saved = savedChoice()
  if (!checkedIds && !saved) {
    await Promise.all(candidates.map(id => harnessStore.getAvailability(id, true)))
    // A manual selection during the checks wins.
    saved = savedChoice()
  }
  if (saved) return { harness: saved, newlySelected: false }
  const harness = candidates.find(id => harnessStore.current(id)?.status === 'available')
  setDefaultHarness(harness)
  return { harness, newlySelected: true }
}
