import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconSearch } from '@tabler/icons-react'
import { Button } from '@/client/components/ui/button'
import { Spinner } from '@/client/components/ui/spinner'
import type { LoginHarnessType } from '@/lib/harnesses'
import type { IdeaDiscovery, OnboardingIdea } from '@/lib/onboarding'
import { usePreloadWorkspaceFonts } from '@/client/runtime/workspace-theme'
import {
  SetupError,
  SetupHeader,
  SetupScreen,
  SetupSkipButton
} from '@/client/components/shared/setup-screen'
import { OnboardingIdeaFolder } from './onboarding-idea-folder'
import { cancelDiscovery, useOnboardingJob, useStartFromScratch } from './api'

type StartingPointProps = {
  harness: LoginHarnessType
  onFinish: (workspaceId?: string) => void
  finishing: boolean
  finishError?: string
}
export function StartingPoint({ harness, onFinish, finishing, finishError }: StartingPointProps) {
  const [discovery, setDiscovery] = useState<IdeaDiscovery>()
  const [selection, setSelection] = useState<{ ideaId: string; operationId: string }>()
  const [retry, setRetry] = useState(false)
  const ideas = useOnboardingJob('discover', discovery)
  const build = useOnboardingJob(
    'create',
    discovery && selection ? { ...discovery, ...selection } : undefined,
    retry
  )
  useEffect(() => {
    if (!discovery) return
    return () => {
      void cancelDiscovery(discovery.runId).catch(() => {})
    }
  }, [discovery])
  const openedWorkspace = useRef<string | undefined>(undefined)
  const workspaceId = build.data?.status === 'done' ? build.data.workspaceId : undefined
  useEffect(() => {
    if (!workspaceId || openedWorkspace.current === workspaceId) return
    openedWorkspace.current = workspaceId
    onFinish(workspaceId)
  }, [workspaceId, onFinish])
  const startFromScratch = useStartFromScratch(onFinish, async () => {
    if (!discovery) return
    await cancelDiscovery(discovery.runId)
    setDiscovery(undefined)
  })
  function findIdeas() {
    startFromScratch.reset()
    setDiscovery({ harness, runId: crypto.randomUUID() })
  }
  function select(ideaId: string) {
    setSelection(current => current ?? { ideaId, operationId: crypto.randomUUID() })
  }
  function retryCreation() {
    if (workspaceId) onFinish(workspaceId)
    else if (retry) void build.refetch()
    else setRetry(true)
  }
  const busy = finishing || startFromScratch.isPending
  const footer = !selection && (
    <SetupSkipButton disabled={busy} onClick={() => startFromScratch.mutate(harness)}>
      {startFromScratch.isPending ? (
        <>
          <Spinner stroke={1.5} />
          Creating workspace…
        </>
      ) : undefined}
    </SetupSkipButton>
  )
  const discovering = discovery && !busy && !startFromScratch.isError
  if (ideas.data?.status === 'done' && (selection || discovering)) {
    const error = build.error?.message ?? build.data?.error ?? finishError
    return (
      <IdeaOptions
        ideas={ideas.data.ideas ?? []}
        selectedIdeaId={selection?.ideaId}
        onSelect={select}
        failure={
          error
            ? { message: error, onRetry: retryCreation, retrying: busy || build.isFetching }
            : undefined
        }
        footer={footer}
      />
    )
  }

  const error = startFromScratch.error?.message ?? finishError
  const discoveryFailed = discovering && (ideas.error || ideas.data?.error)
  return (
    <SetupScreen className="max-w-sm" footer={footer}>
      <SetupHeader title="Choose a starting point">
        <p className="text-sm text-muted-foreground">
          Moi can look through your recent conversations, emails, and connected apps to suggest
          ideas for you to build
        </p>
      </SetupHeader>
      <div className="flex flex-col items-center gap-3">
        {discoveryFailed ? (
          <SetupError onRetry={findIdeas} retrying={busy}>
            We couldn’t find ideas this time. Try again, or start on your own.
          </SetupError>
        ) : discovering ? (
          <DiscoveryProgress message={ideas.data?.progress?.message} />
        ) : (
          <Button size="lg" disabled={busy || !!startFromScratch.data} onClick={findIdeas}>
            <IconSearch stroke={1.5} aria-hidden="true" />
            Find ideas
          </Button>
        )}
        {error && <SetupError>{error}</SetupError>}
      </div>
    </SetupScreen>
  )
}

type DiscoveryProgressProps = { message?: string }
function DiscoveryProgress({ message }: DiscoveryProgressProps) {
  return (
    <div
      role="status"
      aria-label="Finding ideas"
      className="flex h-9 max-w-full min-w-0 items-center text-sm text-muted-foreground"
    >
      <span className="shimmer truncate" title={message}>
        {message ?? 'Taking a first look…'}
      </span>
    </div>
  )
}

type IdeaOptionsProps = {
  ideas: OnboardingIdea[]
  selectedIdeaId?: string
  onSelect: (id: string) => void
  failure?: { message: string; onRetry: () => void; retrying: boolean }
  footer: ReactNode
}
export function IdeaOptions({
  ideas,
  selectedIdeaId,
  onSelect,
  failure,
  footer
}: IdeaOptionsProps) {
  usePreloadWorkspaceFonts()
  const selectedState = failure && !failure.retrying ? 'failed' : 'building'
  return (
    <SetupScreen className="max-w-6xl" footer={footer}>
      <SetupHeader title="Choose a starting point">
        <p className="text-sm text-muted-foreground">
          Pick an idea to build, you can change and add things as you go
        </p>
      </SetupHeader>
      <div className="grid grid-cols-1 items-start gap-10 px-3 pt-4 pb-8 lg:grid-cols-3 lg:gap-8">
        {ideas.map(idea => (
          <OnboardingIdeaFolder
            key={idea.id}
            idea={idea}
            state={
              !selectedIdeaId ? 'available' : selectedIdeaId === idea.id ? selectedState : 'hidden'
            }
            onSelect={() => onSelect(idea.id)}
          />
        ))}
      </div>
      {failure && (
        <SetupError onRetry={failure.onRetry} retrying={failure.retrying}>
          {failure.message}
        </SetupError>
      )}
    </SetupScreen>
  )
}
