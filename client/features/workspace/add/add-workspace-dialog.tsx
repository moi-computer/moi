import { useState } from 'react'

import { Button } from '@/client/components/ui/button'
import { Dialog, DialogClose, DialogTitle } from '@/client/components/ui/dialog'
import { workspaceDisplayName } from '@/client/features/workspace/workspace-presentation'
import type { WorkspaceSuggestion, HarnessType } from '@/lib/types'

import { WorkspaceAgentSelector } from './workspace-agent-selector'
import { HarnessLoginPanel } from '@/client/features/harness/harness-login-panel'
import { useHarnessStatuses } from '@/client/features/harness/api'
import { getWorkspaceAgentOptions } from './workspace-agent-options'
import { WorkspaceDialogContent } from './workspace-dialog-content'

type AddWorkspaceDialogProps = {
  isPending: boolean
  errorMessage?: string
  onSubmit: (harness: HarnessType) => void
  onSkip?: () => void
  connecting?: boolean
  onClose: () => void
} & (
  | { workspace: WorkspaceSuggestion; workspaceName?: never }
  | { workspace?: never; workspaceName: string }
)

export function AddWorkspaceDialog({
  workspace,
  workspaceName,
  isPending,
  errorMessage,
  onSubmit,
  onSkip,
  connecting = false,
  onClose
}: AddWorkspaceDialogProps) {
  const [open, setOpen] = useState(true)
  const [harness, setHarness] = useState<HarnessType>()
  const [login, setLogin] = useState<'claude-code' | 'codex'>()
  const info = useHarnessStatuses()
  const isChecking = info.isPending || info.isFetching
  const installed = info.isError ? undefined : info.data
  const options = getWorkspaceAgentOptions(installed, workspace?.harnesses).filter(
    ({ harness }) => workspace || harness === 'claude-code' || harness === 'codex'
  )
  const detectionError = !isChecking && !installed ? 'Could not check installed agents.' : undefined

  function selectAgent(agent: HarnessType) {
    if (
      workspaceName &&
      (agent === 'claude-code' || agent === 'codex') &&
      installed?.[agent].availability.status === 'login-required'
    ) {
      setLogin(agent)
    } else onSubmit(agent)
  }

  const skip = onSkip && (
    <Button variant="secondary" disabled={isPending} onClick={onSkip}>
      Skip for now
    </Button>
  )

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && isPending) return
    setOpen(nextOpen)
  }

  function handleOpenChangeComplete(nextOpen: boolean) {
    if (!nextOpen) onClose()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={handleOpenChangeComplete}
    >
      <WorkspaceDialogContent showCloseButton={!isPending}>
        {login ? (
          <>
            <DialogTitle className="sr-only">Connect an agent</DialogTitle>
            <HarnessLoginPanel
              harness={login}
              connectedContent={
                <Button className="mt-6" disabled={isPending} onClick={() => onSubmit(login)}>
                  {isPending ? 'Saving…' : 'Continue'}
                </Button>
              }
            />
            {errorMessage && (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" disabled={isPending} onClick={() => setLogin(undefined)}>
                Back
              </Button>
              {skip}
            </div>
          </>
        ) : (
          <WorkspaceAgentSelector
            title={
              workspace
                ? `Import ${workspaceDisplayName(workspace)}`
                : connecting
                  ? 'Connect an agent'
                  : 'Add shared workspace'
            }
            description={workspaceName ? `Choose an agent for ${workspaceName}` : undefined}
            selectedHarness={harness}
            options={options}
            statuses={installed}
            detectedHarnesses={workspace?.harnesses}
            isLoading={isChecking && !installed}
            isPending={isPending || isChecking || Boolean(detectionError)}
            errorMessage={errorMessage ?? detectionError}
            secondaryAction={
              skip ?? (
                <DialogClose render={<Button variant="secondary" />} disabled={isPending}>
                  Cancel
                </DialogClose>
              )
            }
            primaryLabel={connecting ? 'Connect agent' : 'Add workspace'}
            pendingLabel={isPending ? (connecting ? 'Connecting…' : 'Adding…') : undefined}
            onHarnessChange={setHarness}
            onSubmit={selectAgent}
          />
        )}
      </WorkspaceDialogContent>
    </Dialog>
  )
}
