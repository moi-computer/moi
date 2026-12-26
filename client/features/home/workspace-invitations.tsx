import { useQuery } from '@tanstack/react-query'
import { Button } from '@/client/components/ui/button'
import { toast } from '@/client/components/ui/toast'
import { pendingInvitationsQuery, useJoinWorkspace } from '../invitations/api'
import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

export function WorkspaceInvitations() {
  const query = useQuery(pendingInvitationsQuery)
  const { join, isPending } = useJoinWorkspace({
    onError: error => toast.add({ type: 'error', title: error.message })
  })
  const invitations = query.isSuccess ? query.data : []
  if (!invitations.length) return null
  return (
    <WorkspaceListSection title="Invitations">
      {invitations.map(invitation => (
        <WorkspaceListRow key={invitation.id}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{invitation.workspaceName}</p>
            <p className="text-xs text-muted-foreground">Invited by {invitation.inviter.name}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => join(invitation.id)}
          >
            Join
          </Button>
        </WorkspaceListRow>
      ))}
    </WorkspaceListSection>
  )
}
