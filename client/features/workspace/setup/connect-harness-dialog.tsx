import { IconBubble } from '@tabler/icons-react'

import { Button } from '@/client/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/client/components/ui/dialog'
import { harnessLabel } from '@/client/lib/harness-presentation'
import { isLoginHarness } from '@/lib/harnesses'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'

type ConnectHarnessButtonProps = { onClick: () => void }

export function ConnectHarnessButton({ onClick }: ConnectHarnessButtonProps) {
  return (
    <div
      data-vivid
      className="flex shrink-0 items-center rounded-md bg-background text-foreground inset-shadow-[0_0_16px_0_color-mix(in_srgb,var(--color-white)_80%,transparent)]"
    >
      <Button variant="ghost" size="sm" onClick={onClick}>
        <IconBubble aria-hidden="true" data-icon="inline-start" stroke={1.75} />
        Add agent
      </Button>
    </div>
  )
}

type ConnectHarnessDialogProps = {
  onClose: () => void
  onContinue: () => void
}

export function ConnectHarnessDialog({ onClose, onContinue }: ConnectHarnessDialogProps) {
  const { harness } = useWorkspaceLayoutCtx()
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogTitle>Connect an agent</DialogTitle>
        <DialogDescription>
          You can use this workspace without an agent. Connect Claude or ChatGPT to chat, build
          views and customize widgets.
        </DialogDescription>
        <Button className="justify-self-end" onClick={onContinue}>
          {isLoginHarness(harness) ? `Set up ${harnessLabel(harness)}` : 'Choose agent'}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
