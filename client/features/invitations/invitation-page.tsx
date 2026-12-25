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
import { useAcceptInvitation, useInvitation } from './api'

type InvitationPageProps = { id: string }

export function InvitationPage({ id }: InvitationPageProps) {
  const [, navigate] = useLocation()
  const settings = useAppSettings()
  const invitation = useInvitation(id)
  const accept = useAcceptInvitation()
  const saveSettings = useSaveAppSettings()
  const { mutate: save } = saveSettings
  const showOnboarding = settings.data?.showOnboarding
  const destination = accept.data ?? invitation.data?.path

  // Reloading after acceptance can resume the settings save without repeating the join.
  useEffect(() => {
    if (destination && showOnboarding && saveSettings.isIdle) save({ showOnboarding: false })
  }, [destination, showOnboarding, saveSettings.isIdle, save])

  if (settings.isPending || invitation.isPending) return <SetupStatus />
  if (settings.isError) return <SetupStatus error={settings.error} onRetry={settings.refetch} />
  if (destination && !showOnboarding) return <Redirect to={destination} replace />
  if (saveSettings.error)
    return (
      <SetupStatus error={saveSettings.error} onRetry={() => save({ showOnboarding: false })} />
    )
  if (invitation.data?.path) return <SetupStatus />

  const preview = invitation.data?.preview
  const joining = accept.isPending || accept.isSuccess
  return (
    <SetupScreen
      className="max-w-72 gap-4 text-center text-foreground"
      footer={
        <SetupSkipButton disabled={joining} onClick={() => navigate(homePath())}>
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
          <Button
            className="self-center"
            size="lg"
            disabled={joining}
            onClick={() => accept.mutate(id)}
          >
            {joining ? 'Joining…' : 'Join workspace'}
          </Button>
          {accept.error && <SetupError>{accept.error.message}</SetupError>}
        </>
      ) : (
        <SetupError onRetry={invitation.refetch} retrying={invitation.isFetching}>
          {invitation.data?.message ?? invitation.error?.message}
        </SetupError>
      )}
    </SetupScreen>
  )
}
