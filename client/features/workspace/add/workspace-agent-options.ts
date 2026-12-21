import { harnessPresentation } from '@/client/lib/harness-presentation'
import { HARNESS_INSTRUCTIONS } from '@/lib/harness-instructions'
import type { HarnessStatuses, HarnessType } from '@/lib/types'
import {
  HARNESS_ORDER,
  isAcpHarness,
  isSwitchableHarness,
  orderHarnesses
} from '@/lib/harness-types'

export type { HarnessOption as WorkspaceAgentOption } from '@/client/features/harness/harness-selector'
import type { HarnessOption as WorkspaceAgentOption } from '@/client/features/harness/harness-selector'

// Settings keeps the current harness visible even if it has been removed.
function listedHarnesses(statuses?: HarnessStatuses, current?: HarnessType) {
  return orderHarnesses([
    ...HARNESS_ORDER,
    ...Object.keys(statuses ?? {}).filter(isAcpHarness),
    ...(current ? [current] : [])
  ])
}

export function getSwitchableHarnessOptions(current: HarnessType, statuses?: HarnessStatuses) {
  return listedHarnesses(statuses, current)
    .filter(isSwitchableHarness)
    .map(harness => harnessPresentation(harness, statuses?.[harness]))
}

export function getWorkspaceAgentOptions(
  statuses?: HarnessStatuses,
  detectedHarnesses: HarnessType[] = []
): WorkspaceAgentOption[] {
  if (!statuses) return []
  const options: WorkspaceAgentOption[] = []
  for (const harness of listedHarnesses(statuses)) {
    const status = statuses[harness]
    const availability = status?.availability
    const installed =
      !!availability &&
      (availability.status !== 'unavailable' || availability.code !== 'not-installed')
    const importOnly = harness === 'openclaw' || harness === 'hermes'
    if (importOnly && !installed) continue
    const disabled = !installed || (importOnly && !detectedHarnesses.includes(harness))
    const instruction = disabled ? HARNESS_INSTRUCTIONS[harness] : undefined
    options.push({
      ...harnessPresentation(harness, status),
      disabled,
      disabledReason:
        instruction?.reason ??
        (disabled && availability?.status === 'unavailable' ? availability.reason : undefined),
      disabledCommand: instruction?.command
    })
  }
  return options
}

export function resolveWorkspaceHarnessSelection(
  options: WorkspaceAgentOption[],
  selectedHarness?: HarnessType,
  statuses?: HarnessStatuses,
  detectedHarnesses: readonly HarnessType[] = []
): HarnessType | undefined {
  const selectable = options.filter(option => !option.disabled).map(option => option.harness)
  if (selectedHarness && selectable.includes(selectedHarness)) return selectedHarness

  const connected = selectable.filter(
    harness => statuses?.[harness]?.availability.status === 'available'
  )
  const candidates = connected.length ? connected : selectable
  return (
    detectedHarnesses.find(harness => candidates.includes(harness)) ?? orderHarnesses(candidates)[0]
  )
}
