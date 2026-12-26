import { harnessPresentation } from '@/client/lib/harness-presentation'
import type { HarnessStatuses } from '@/lib/types'
import { isAcpHarness, LOGIN_HARNESSES, orderHarnesses, type HarnessType } from '@/lib/harnesses'

export function getSwitchableHarnessOptions(
  current: HarnessType | undefined,
  statuses?: HarnessStatuses
) {
  // Keep the current ACP harness visible even if it has been removed.
  return orderHarnesses([
    ...LOGIN_HARNESSES,
    ...Object.keys(statuses ?? {}).filter(isAcpHarness),
    ...(isAcpHarness(current) ? [current] : [])
  ]).map(harness => harnessPresentation(harness, statuses?.[harness]))
}
