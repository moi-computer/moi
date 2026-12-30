import { IconAlertCircle, IconCircleCheck } from '@tabler/icons-react'

import { ScreenShell } from '@/client/components/shared/screen-shell'
import { SetupHeader } from '@/client/components/shared/setup-screen'
import { Button } from '@/client/components/ui/button'
import { Spinner } from '@/client/components/ui/spinner'
import type { WorkspaceBuildState } from './use-workspace-build-screen'

const buildMessages = {
  building: {
    title: 'Putting everything in place',
    description:
      'This may take a few minutes. You’ll see new tabs appear as your workspace takes shape.'
  },
  ready: {
    title: 'Ready to explore!',
    description:
      'Take a look around the tabs, or head to overview to explore your widgets and chat with your agent.'
  },
  failed: {
    title: 'We couldn’t finish setting things up',
    description:
      'Your brief is saved. Head to overview to see what happened and pick up where the agent left off.'
  }
}

type WorkspaceBuildScreenProps = {
  state: WorkspaceBuildState
  onShowOverview: () => void
}

export function WorkspaceBuildScreen({ state, onShowOverview }: WorkspaceBuildScreenProps) {
  const { title, description } = buildMessages[state]
  return (
    <ScreenShell>
      <div className="flex flex-1 flex-col items-center justify-center gap-6 p-6">
        <div
          role="status"
          className="flex w-full max-w-xs flex-col items-center gap-4 wrap-anywhere"
        >
          {state === 'building' ? (
            <Spinner aria-hidden className="size-6" stroke={1.5} />
          ) : state === 'ready' ? (
            <IconCircleCheck aria-hidden size={56} stroke={0.5} />
          ) : (
            <IconAlertCircle aria-hidden size={56} stroke={0.5} />
          )}
          <SetupHeader title={title}>
            <p className="text-sm text-muted-foreground">{description}</p>
          </SetupHeader>
        </div>
        <Button onClick={onShowOverview}>Go to overview</Button>
      </div>
    </ScreenShell>
  )
}
