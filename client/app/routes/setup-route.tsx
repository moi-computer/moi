import { Redirect } from 'wouter'
import { homePath, useAppConfig } from '@/client/api/app-config'
import { ScreenShell } from '@/client/components/shared/screen-shell'
import { InvitationPage } from '@/client/features/invitations/invitation-page'
import { OnboardingPage } from '@/client/features/onboarding/onboarding-page'

type SetupRouteProps = { invitationId?: string }

export function SetupRoute({ invitationId }: SetupRouteProps) {
  const { environment, demo } = useAppConfig()
  if (invitationId && (environment !== 'cloud' || demo)) return <Redirect to={homePath()} />
  return (
    <main className="flex h-dvh flex-col overflow-hidden">
      <ScreenShell>
        {invitationId ? (
          <InvitationPage key={invitationId} id={invitationId} />
        ) : (
          <OnboardingPage />
        )}
      </ScreenShell>
    </main>
  )
}
