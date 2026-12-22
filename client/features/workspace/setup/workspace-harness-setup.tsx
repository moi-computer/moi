import { useCallback, useState } from 'react'

import { ScreenShell } from '@/client/components/shared/screen-shell'
import { HarnessSetup } from '@/client/features/harness/harness-setup'
import { isLoginHarness, type LoginHarnessType } from '@/lib/harnesses'
import { useChangeWorkspaceHarness, useWorkspaceHarness } from '../api'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'

type WorkspaceHarnessSetupProps = { onClose: () => void }

export function WorkspaceHarnessSetup({ onClose }: WorkspaceHarnessSetupProps) {
  const { workspaceId, harness } = useWorkspaceLayoutCtx()
  const workspace = useWorkspaceHarness(workspaceId)
  const credentialsError =
    workspace.data?.hasAuthOverrides && workspace.data.availability.status === 'login-required'
      ? new Error('Check your agent credentials under Environment in workspace settings')
      : undefined
  const [initialHarness] = useState(harness)
  const { mutate, error, reset, isPending } = useChangeWorkspaceHarness(workspaceId, {
    harness: initialHarness
  })
  const connect = useCallback(
    (next: LoginHarnessType) => mutate(next, { onSuccess: onClose }),
    [mutate, onClose]
  )

  return (
    <ScreenShell
      aria-label="Workspace setup"
      className="absolute inset-0"
      onKeyDown={event => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <HarnessSetup
        preselectedHarness={isLoginHarness(initialHarness) ? initialHarness : undefined}
        onComplete={connect}
        onSkip={onClose}
        pending={credentialsError ? workspace.isFetching : isPending}
        error={credentialsError ?? error ?? undefined}
        onRetry={credentialsError ? () => workspace.refetch() : reset}
      />
    </ScreenShell>
  )
}
