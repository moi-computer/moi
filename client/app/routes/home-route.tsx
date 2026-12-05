import { Redirect } from 'wouter'
import { useAppConfig } from '@/client/api/app-config'
import { useWorkspaceInvitations, useWorkspaces } from '@/client/features/home/api'
import { useOnboardingSettings } from '@/client/features/onboarding/api'
import { SidebarLayout } from '@/client/app/shell/sidebar-layout'
import { HomePage } from '@/client/features/home/home-page'

// The home route (`/`, or `/demo` in demo mode): the app shell wrapping the workspaces view.
export function HomeRoute() {
  const onboarding = useOnboardingSettings()
  const cloudOnboarding = useAppConfig().environment === 'cloud' && onboarding.showOnboarding
  const workspaces = useWorkspaces(cloudOnboarding)
  const invitations = useWorkspaceInvitations(cloudOnboarding)
  const hasSharedWorkspaces = workspaces.data?.some(workspace => workspace.remote)
  const hasInvitations = Boolean(invitations.data?.invitations.length)
  const canJoin = cloudOnboarding && (hasSharedWorkspaces || hasInvitations)
  if (onboarding.loading) return null
  if (onboarding.showOnboarding && !canJoin) {
    if (cloudOnboarding && (workspaces.isPending || invitations.isPending)) return null
    return <Redirect to="/onboarding" />
  }
  return (
    <SidebarLayout showWorkspaces={false}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <HomePage />
      </div>
    </SidebarLayout>
  )
}
