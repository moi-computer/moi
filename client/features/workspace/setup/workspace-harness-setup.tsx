import { useCallback, useEffect, useRef, useState } from 'react'

import { ScreenShell } from '@/client/components/shared/screen-shell'
import { HarnessSetup } from '@/client/features/harness/harness-setup'
import { isAcpHarness, type HarnessType, type LoginHarnessType } from '@/lib/harnesses'
import { useChangeWorkspaceHarness, useWorkspaceHarness } from '../api'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'

type WorkspaceHarnessSetupProps = {
  preselectedHarness?: LoginHarnessType
  readyDefault?: HarnessType
  onError: () => void
  onClose: () => void
}

export function WorkspaceHarnessSetup({
  preselectedHarness,
  readyDefault,
  onError,
  onClose
}: WorkspaceHarnessSetupProps) {
  const { workspaceId, harness } = useWorkspaceLayoutCtx()
  const workspace = useWorkspaceHarness(workspaceId)
  const credentialsError =
    workspace.data?.hasAuthOverrides && workspace.data.availability.status === 'login-required'
      ? new Error('Check your agent credentials under Environment in workspace settings')
      : undefined
  const [initialHarness] = useState(harness)
  const { mutate, error, reset, isPending, variables } = useChangeWorkspaceHarness(workspaceId, {
    harness: initialHarness
  })
  const connect = useCallback(
    (next: HarnessType) => mutate(next, { onSuccess: onClose, onError }),
    [mutate, onClose, onError]
  )

  // Connect a ready default in the background. Only show setup if that fails.
  const initialDefault = useRef(readyDefault)
  useEffect(() => {
    if (!initialDefault.current) return
    connect(initialDefault.current)
    initialDefault.current = undefined
  }, [connect])
  if (readyDefault) return null

  function retry() {
    if (credentialsError) return workspace.refetch()
    if (isAcpHarness(variables)) return connect(variables)
    reset()
  }

  return (
    <ScreenShell
      aria-label="Workspace setup"
      className="absolute inset-0"
      onKeyDown={event => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <HarnessSetup
        preselectedHarness={preselectedHarness}
        onComplete={connect}
        onSkip={onClose}
        pending={credentialsError ? workspace.isFetching : isPending}
        error={credentialsError ?? error ?? undefined}
        onRetry={retry}
      />
    </ScreenShell>
  )
}
