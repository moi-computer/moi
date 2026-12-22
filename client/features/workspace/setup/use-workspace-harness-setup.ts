import { useCallback, useLayoutEffect, useState } from 'react'

import { appletRuntime } from '@/client/features/applets/applet-runtime'

type WorkspaceHarnessSetupOptions = {
  workspaceId: string
  needsHarnessSetup: boolean
  isEmpty: boolean
}

export function useWorkspaceHarnessSetup({
  workspaceId,
  needsHarnessSetup,
  isEmpty
}: WorkspaceHarnessSetupOptions) {
  const [setupStep, setSetupStep] = useState<'prompt' | 'setup' | undefined>(
    needsHarnessSetup && isEmpty ? 'setup' : undefined
  )

  // Another tab can finish setup while this prompt or picker is open.
  if (!needsHarnessSetup && setupStep) setSetupStep(undefined)

  const requireHarness = useCallback(() => {
    if (!needsHarnessSetup) return true
    setSetupStep(current => current ?? 'prompt')
    return false
  }, [needsHarnessSetup])

  useLayoutEffect(
    () => appletRuntime(workspaceId).guardHarnessActions(requireHarness),
    [workspaceId, requireHarness]
  )

  const closeSetup = useCallback(() => setSetupStep(undefined), [])
  return { setupStep, requireHarness, openSetup: () => setSetupStep('setup'), closeSetup }
}
