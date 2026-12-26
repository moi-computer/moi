import { Redirect } from 'wouter'
import { homePath, useAppConfig } from '@/client/api/app-config'
import { ScreenShell } from '@/client/components/shared/screen-shell'
import { InvitationPage } from '@/client/features/invitations/invitation-page'

type InvitationRouteProps = { id: string }

export function InvitationRoute({ id }: InvitationRouteProps) {
  const { environment, demo } = useAppConfig()
  if (environment !== 'cloud' || demo) return <Redirect to={homePath()} />
  return (
    <main className="flex h-dvh flex-col overflow-hidden">
      <ScreenShell>
        <InvitationPage id={id} />
      </ScreenShell>
    </main>
  )
}
