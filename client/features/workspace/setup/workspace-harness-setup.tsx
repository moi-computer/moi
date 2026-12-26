import { useCallback } from 'react'

import { ScreenShell } from '@/client/components/shared/screen-shell'
import { HarnessSetup } from '@/client/features/harness/harness-setup'
import { isAcpHarness, type HarnessType, type LoginHarnessType } from '@/lib/harnesses'
import { type useChangeWorkspaceHarness, useWorkspaceHarness } from '../api'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'

type WorkspaceHarnessSetupProps = {
  preselectedHarness?: LoginHarnessType
  change: ReturnType<typeof useChangeWorkspaceHarness>
  onClose: () => void
}

export function WorkspaceHarnessSetup({
  preselectedHarness,
  change,
  onClose
}: WorkspaceHarnessSetupProps) {
  const { workspaceId } = useWorkspaceLayoutCtx()
  const workspace = useWorkspaceHarness(workspaceId)
  const credentialsError =
    workspace.data?.hasAuthOverrides && workspace.data.availability.status === 'login-required'
      ? new Error('Check your agent credentials under Environment in workspace settings')
      : undefined
  const { mutate, error, reset, isPending, variables } = change
  const connect = useCallback(
    (next: HarnessType) => mutate(next, { onSuccess: onClose }),
    [mutate, onClose]
  )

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
