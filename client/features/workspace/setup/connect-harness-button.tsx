import { IconBubble } from '@tabler/icons-react'

import { Button } from '@/client/components/ui/button'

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
