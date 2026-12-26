import { IconMail } from '@tabler/icons-react'
import { useEffect } from 'react'
import { useLocation } from 'wouter'
import { homePath } from '@/client/api/app-config'
import { isNotFound } from '@/client/api/http'
import {
  SetupError,
  SetupScreen,
  SetupSkipButton,
  SetupStatus
} from '@/client/components/shared/setup-screen'
import { Button } from '@/client/components/ui/button'
import { useAppSettings } from '../app-settings/api'
import { WorkspaceOpenError } from '../workspace/workspace-error-states'
import { useInvitation, useJoinWorkspace } from './api'

type InvitationPageProps = { id: string }

export function InvitationPage({ id }: InvitationPageProps) {
  const [, navigate] = useLocation()
  const settings = useAppSettings()
  const invitation = useInvitation(id)
  const showOnboarding = settings.data?.showOnboarding
  const remote = invitation.data?.remote
  const { join, isIdle, isPending, error, saveError } = useJoinWorkspace({
    remote,
    completeOnboarding: showOnboarding,
    replace: true
  })

  // An accepted email link resumes the join without another click.
  useEffect(() => {
    if (remote && settings.isSuccess && isIdle) join(id)
  }, [remote, settings.isSuccess, isIdle, join, id])

  if (settings.isPending || invitation.isPending) return <SetupStatus />
  if (settings.isError) return <SetupStatus error={settings.error} onRetry={settings.refetch} />
  if (saveError) return <SetupStatus error={saveError} onRetry={() => join(id)} />
  if (remote || isNotFound(error)) {
    if (error)
      return <WorkspaceOpenError error={error} retrying={isPending} onRetry={() => join(id)} />
    return <SetupStatus />
  }

  const preview = invitation.data?.preview
  return (
    <SetupScreen
      className="max-w-72 gap-4 text-center text-foreground"
      footer={
        <SetupSkipButton disabled={isPending} onClick={() => navigate(homePath())}>
          {showOnboarding ? undefined : 'Go to Home'}
        </SetupSkipButton>
      }
    >
      {preview ? (
        <>
          <header className="space-y-2">
            <IconMail aria-hidden="true" size={56} stroke={0.5} className="mx-auto" />
            <h1 className="text-base font-medium tracking-tight wrap-anywhere">
              {preview.inviterEmail} invited you to {preview.workspaceName}
            </h1>
          </header>
          <Button className="self-center" size="lg" disabled={isPending} onClick={() => join(id)}>
            {isPending ? 'Joining…' : 'Join workspace'}
          </Button>
          {error && <SetupError>{error.message}</SetupError>}
        </>
      ) : (
        <SetupError onRetry={invitation.refetch} retrying={invitation.isFetching}>
          {invitation.data?.message ?? invitation.error?.message}
        </SetupError>
      )}
    </SetupScreen>
  )
}
