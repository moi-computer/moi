import type { ReactNode } from 'react'
import { homePath } from '@/client/api/app-config'
import { HttpError } from '@/client/api/http'
import { useLocation } from 'wouter'
import { IconFolderOff } from '@tabler/icons-react'

import { SetupError, SetupHeader } from '@/client/components/shared/setup-screen'
import { Button } from '@/client/components/ui/button'
import { useDeleteWorkspace } from '@/client/features/home/api'
import type { HarnessAvailability } from '@/lib/types'

type RetryProps = {
  retrying: boolean
  onRetry: () => void
}

type HarnessCheckFailedStateProps = RetryProps

export function HarnessCheckFailedState(props: HarnessCheckFailedStateProps) {
  return (
    <WorkspaceErrorMessage title="Could not check your agent" {...props}>
      Could not check this workspace’s agent. Try again.
    </WorkspaceErrorMessage>
  )
}

type WorkspaceFolderMissingStateProps = {
  workspaceId: string
}

export function WorkspaceFolderMissingState({ workspaceId }: WorkspaceFolderMissingStateProps) {
  const deleteWorkspace = useDeleteWorkspace()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <IconFolderOff size={56} stroke={0.5} className="text-muted-foreground" aria-hidden />
      <SetupHeader title="The workspace folder is missing" />
      <Button
        variant="secondary"
        disabled={deleteWorkspace.isPending}
        onClick={() => deleteWorkspace.mutate(workspaceId)}
      >
        {deleteWorkspace.isPending ? 'Deleting workspace…' : 'Delete workspace'}
      </Button>
      {deleteWorkspace.error && <SetupError>{deleteWorkspace.error.message}</SetupError>}
    </div>
  )
}

type HarnessUnavailableStateProps = RetryProps & {
  iconUrl?: string
  availability: Exclude<HarnessAvailability, { status: 'available' }>
}

export function HarnessUnavailableState({
  iconUrl,
  availability,
  ...retry
}: HarnessUnavailableStateProps) {
  const needsTerminalLogin = availability.status === 'login-required'
  return (
    <WorkspaceErrorMessage
      title={needsTerminalLogin ? 'Connect your agent' : 'Your agent is unavailable'}
      iconUrl={iconUrl}
      {...retry}
    >
      {availability.reason}
      {needsTerminalLogin && (
        <>
          <br />
          <br />
          Complete sign-in in your agent’s terminal, then try again.
        </>
      )}
    </WorkspaceErrorMessage>
  )
}

type WorkspaceOpenErrorProps = RetryProps & { error: Error }

export function WorkspaceOpenError({ error, retrying, onRetry }: WorkspaceOpenErrorProps) {
  if (error instanceof HttpError && error.status === 404) return <WorkspaceUnavailableState />
  return (
    <WorkspaceErrorMessage title="Couldn’t open workspace" retrying={retrying} onRetry={onRetry}>
      {error.message}
    </WorkspaceErrorMessage>
  )
}

export function WorkspaceUnavailableState() {
  const [, navigate] = useLocation()
  return (
    <WorkspaceErrorMessage
      title="Workspace not found or you don’t have access"
      retrying={false}
      onRetry={() => navigate(homePath())}
      actionLabel="Back to home"
    />
  )
}

type WorkspaceErrorMessageProps = RetryProps & {
  title: string
  iconUrl?: string
  children?: ReactNode
  actionLabel?: string
}

export function WorkspaceErrorMessage({
  title,
  iconUrl,
  children,
  retrying,
  onRetry,
  actionLabel
}: WorkspaceErrorMessageProps) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-md">
        <SetupError retrying={retrying} onRetry={onRetry} actionLabel={actionLabel}>
          <SetupHeader title={title} iconUrl={iconUrl}>
            {children && <p className="wrap-anywhere whitespace-pre-wrap">{children}</p>}
          </SetupHeader>
        </SetupError>
      </div>
    </div>
  )
}
