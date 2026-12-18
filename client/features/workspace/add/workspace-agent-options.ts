import { harnessDescription } from '@/client/lib/harness-presentation'
import { HARNESS_INSTRUCTIONS } from '@/lib/harness-instructions'
import type { BuiltinHarnessType, HarnessStatuses, HarnessType } from '@/lib/types'
import { HARNESS_ORDER, isAcpHarness, orderHarnesses } from '@/lib/harness-types'

type WorkspaceAgentConfig = {
  importOnly: boolean
}

const workspaceAgents: Record<BuiltinHarnessType, WorkspaceAgentConfig> = {
  'claude-code': { importOnly: false },
  codex: { importOnly: false },
  openclaw: { importOnly: true },
  hermes: { importOnly: true }
}

export type { HarnessOption as WorkspaceAgentOption } from '@/client/features/harness/harness-selector'
import type { HarnessOption as WorkspaceAgentOption } from '@/client/features/harness/harness-selector'

export function getWorkspaceAgentOptions(
  statuses?: HarnessStatuses,
  detectedHarnesses: HarnessType[] = []
): WorkspaceAgentOption[] {
  if (!statuses) return []
  const installed = (harness: HarnessType) => {
    const availability = statuses[harness]?.availability
    return (
      !!availability &&
      (availability.status !== 'unavailable' || availability.code !== 'not-installed')
    )
  }
  const builtins = HARNESS_ORDER.filter(
    harness => installed(harness) || !workspaceAgents[harness].importOnly
  ).map(harness => {
    const config = workspaceAgents[harness]
    const instruction = HARNESS_INSTRUCTIONS[harness]
    const disabled =
      !installed(harness) || (config.importOnly && !detectedHarnesses.includes(harness))
    return {
      harness,
      description: harnessDescription(harness),
      disabled,
      disabledReason: disabled ? instruction.reason : undefined,
      disabledCommand: disabled ? instruction.command : undefined
    }
  })
  // ACP harnesses are the user's own list, so each one shows, with the reason it
  // cannot run when its command is missing.
  const acp = orderHarnesses(Object.keys(statuses).filter(isAcpHarness)).map(harness => {
    const availability = statuses[harness]?.availability
    const info = statuses[harness]?.acp
    const disabled = !installed(harness)
    return {
      harness,
      ...(info && { acp: info }),
      description: harnessDescription(harness),
      disabled,
      disabledReason:
        disabled && availability?.status === 'unavailable' ? availability.reason : undefined
    }
  })
  return [...builtins, ...acp]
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
