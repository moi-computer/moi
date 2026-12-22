import { useCallback, useLayoutEffect, useState } from 'react'

import { isLoginHarness } from '@/lib/harnesses'
import { useAppSettings } from '@/client/features/app-settings/api'
import { useHarnessStatuses } from '@/client/features/harness/api'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'
import { appletRuntime } from '@/client/features/applets/applet-runtime'
import type { WorkspaceHarnessState } from './use-workspace-readiness'

type WorkspaceHarnessSetupOptions = {
  harnessState: WorkspaceHarnessState
  isEmpty: boolean
}

export function useWorkspaceHarnessSetup({ harnessState, isEmpty }: WorkspaceHarnessSetupOptions) {
  const { workspaceId, harness } = useWorkspaceLayoutCtx()
  const settings = useAppSettings()
  const unassigned = harnessState === 'unassigned'
  const statuses = useHarnessStatuses({ enabled: unassigned })
  const defaultHarness = unassigned ? settings.data?.defaultHarness : undefined
  const defaultStatus = defaultHarness && statuses.data?.[defaultHarness]?.availability.status
  const availableDefault = defaultStatus === 'available' ? defaultHarness : undefined
  const checkingDefault = unassigned && (settings.isPending || statuses.isPending)
  const [setupState, setSetupState] = useState<'auto' | 'requested' | 'open' | undefined>(
    harnessState === 'ready' ? undefined : 'auto'
  )

  // Opening a workspace can offer setup. Only an explicit action assigns a ready default.
  if (harnessState === 'ready' && setupState) setSetupState(undefined)
  else if (setupState === 'auto' && !checkingDefault) {
    const needsSetup =
      harnessState === 'setup-required' ||
      defaultStatus === 'login-required' ||
      (isEmpty && !availableDefault)
    setSetupState(needsSetup ? 'open' : undefined)
  } else if (setupState === 'requested' && !checkingDefault && !availableDefault) {
    setSetupState('open')
  }

  const requireHarness = useCallback(() => {
    if (harnessState === 'ready') return true
    setSetupState(current => (current === 'open' ? current : 'requested'))
    return false
  }, [harnessState])

  useLayoutEffect(
    () => appletRuntime(workspaceId).guardHarnessActions(requireHarness),
    [workspaceId, requireHarness]
  )

  const onClose = useCallback(() => setSetupState(undefined), [])
  const onError = useCallback(() => setSetupState('open'), [])
  const selected = harness ?? defaultHarness
  const readyDefault = setupState === 'requested' && !checkingDefault ? availableDefault : undefined
  const setup =
    setupState === 'open' || readyDefault
      ? {
          preselectedHarness: isLoginHarness(selected) ? selected : undefined,
          readyDefault,
          onClose,
          onError
        }
      : undefined
  return { setup, requireHarness }
}
