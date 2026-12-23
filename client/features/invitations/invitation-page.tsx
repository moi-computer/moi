import { IconMail } from '@tabler/icons-react'
import { useEffect } from 'react'
import { Redirect, useLocation } from 'wouter'
import { homePath } from '@/client/api/app-config'
import {
  SetupError,
  SetupScreen,
  SetupSkipButton,
  SetupStatus
} from '@/client/components/shared/setup-screen'
import { Button } from '@/client/components/ui/button'
import { useAppSettings, useSaveAppSettings } from '../app-settings/api'
import { useInvitation, useJoinWorkspace } from './api'

type InvitationPageProps = { id: string }

export function InvitationPage({ id }: InvitationPageProps) {
  const [, navigate] = useLocation()
  const settings = useAppSettings()
  const invitation = useInvitation(id)
  const join = useJoinWorkspace()
  const { mutate: save, isIdle, error } = useSaveAppSettings()
  const onboarding = settings.data?.showOnboarding
  const destination = join.data ?? invitation.data?.path

  // Reloading after acceptance can resume the settings save without repeating the join.
  useEffect(() => {
    if (destination && onboarding && isIdle) save({ showOnboarding: false })
  }, [destination, onboarding, isIdle, save])

  if (settings.isPending || invitation.isPending) return <SetupStatus />
  if (settings.isError) return <SetupStatus error={settings.error} onRetry={settings.refetch} />
  if (destination && !onboarding) return <Redirect to={destination} replace />
  if (error) return <SetupStatus error={error} onRetry={() => save({ showOnboarding: false })} />
  if (invitation.data?.path) return <SetupStatus />

  const preview = invitation.data?.preview
  const joining = join.isPending || join.isSuccess
  return (
    <SetupScreen
      className="max-w-72 gap-4 text-center text-foreground"
      footer={
        <SetupSkipButton disabled={joining} onClick={() => navigate(homePath())}>
          {onboarding ? undefined : 'Go to Home'}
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
          <Button
            className="self-center"
            size="lg"
            disabled={joining}
            onClick={() => join.mutate(id)}
          >
            {joining ? 'Joining…' : 'Join workspace'}
          </Button>
          {join.error && <SetupError>{join.error.message}</SetupError>}
        </>
      ) : (
        <SetupError onRetry={invitation.refetch} retrying={invitation.isFetching}>
          {invitation.error?.message}
        </SetupError>
      )}
    </SetupScreen>
  )
}
