import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

import { isLoginHarness } from '@/lib/harnesses'
import type { WorkspaceEntry } from '@/lib/types'
import { appletRuntime } from '@/client/features/applets/applet-runtime'
import { useAppSettings } from '@/client/features/app-settings/api'
import { useHarnessStatuses } from '@/client/features/harness/api'
import { useChangeWorkspaceHarness } from '../api'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'
import type { WorkspaceHarnessState } from './use-workspace-readiness'

type WorkspaceHarnessSetupOptions = {
  harnessState: WorkspaceHarnessState
  isEmpty: boolean
}

// Open setup remembers the original assignment so login can't overwrite a change in another tab.
type SetupState = 'auto' | 'requested' | Pick<WorkspaceEntry, 'harness'>

export function useWorkspaceHarnessSetup({ harnessState, isEmpty }: WorkspaceHarnessSetupOptions) {
  const { workspaceId, harness } = useWorkspaceLayoutCtx()
  const settings = useAppSettings()
  const unassigned = harnessState === 'unassigned'
  const statuses = useHarnessStatuses({ enabled: unassigned, refetchOnMount: 'always' })
  const defaultHarness = unassigned ? settings.data?.defaultHarness : undefined
  const defaultStatus = defaultHarness && statuses.data?.[defaultHarness]?.availability.status
  const availableDefault = defaultStatus === 'available' ? defaultHarness : undefined
  const checkingDefault =
    unassigned && (settings.isPending || statuses.isPending || statuses.isFetching)
  const [state, setState] = useState<SetupState | undefined>('auto')
  const open = typeof state === 'object'
  const change = useChangeWorkspaceHarness(workspaceId, open ? state : {})
  const { mutate, reset, isIdle } = change

  if (harnessState === 'ready' && state) setState(undefined)
  else if (state === 'auto' && !checkingDefault) {
    const needsSetup =
      harnessState === 'setup-required' ||
      defaultStatus === 'login-required' ||
      (isEmpty && !availableDefault)
    setState(needsSetup ? { harness } : undefined)
  } else if (state === 'requested' && !checkingDefault && (!availableDefault || change.isError)) {
    setState({ harness })
  }

  const requireHarness = useCallback(() => {
    if (harnessState === 'ready') return true
    setState(current => (typeof current === 'object' ? current : 'requested'))
    return false
  }, [harnessState])

  useLayoutEffect(
    () => appletRuntime(workspaceId).guardHarnessActions(requireHarness),
    [workspaceId, requireHarness]
  )

  const onClose = useCallback(() => {
    reset()
    setState(undefined)
  }, [reset])

  // Only an explicit action assigns an available default.
  useEffect(() => {
    if (state === 'requested' && !checkingDefault && availableDefault && isIdle)
      mutate(availableDefault, { onSuccess: onClose })
  }, [state, checkingDefault, availableDefault, isIdle, mutate, onClose])

  const selected = harness ?? defaultHarness
  const setup = open
    ? { preselectedHarness: isLoginHarness(selected) ? selected : undefined, change, onClose }
    : undefined
  return { setup, setupPending: state === 'auto', requireHarness }
}
