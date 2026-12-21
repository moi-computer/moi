import { useState } from 'react'

import { Button } from '@/client/components/ui/button'
import { Dialog, DialogClose } from '@/client/components/ui/dialog'
import { workspaceDisplayName } from '@/client/features/workspace/workspace-display-name'
import type { WorkspaceSuggestion, HarnessType } from '@/lib/types'

import { WorkspaceAgentSelector } from './workspace-agent-selector'
import { useHarnessStatuses } from '@/client/features/harness/api'
import { WorkspaceDialogContent } from './workspace-dialog-content'

type AddWorkspaceDialogProps = {
  isPending: boolean
  errorMessage?: string
  onSubmit: (harness: HarnessType) => void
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
  onClose
}: AddWorkspaceDialogProps) {
  const [open, setOpen] = useState(true)
  const [harness, setHarness] = useState<HarnessType>()
  const harnesses = useHarnessStatuses()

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
        <WorkspaceAgentSelector
          title={workspace ? `Import ${workspaceDisplayName(workspace)}` : 'Add shared workspace'}
          description={workspaceName ? `Choose an agent for ${workspaceName}` : undefined}
          selectedHarness={harness}
          harnesses={harnesses}
          shared={!workspace}
          detectedHarnesses={workspace?.harnesses}
          isPending={isPending}
          errorMessage={errorMessage}
          secondaryAction={
            <DialogClose render={<Button variant="secondary" />} disabled={isPending}>
              Cancel
            </DialogClose>
          }
          primaryLabel="Add workspace"
          pendingLabel={isPending ? 'Adding…' : undefined}
          onHarnessChange={setHarness}
          onSubmit={onSubmit}
        />
      </WorkspaceDialogContent>
    </Dialog>
  )
}
