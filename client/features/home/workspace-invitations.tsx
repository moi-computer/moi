import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'wouter'
import { Button } from '@/client/components/ui/button'
import { toast } from '@/client/components/ui/toast'
import { pendingInvitationsQuery, useAcceptInvitation } from '../invitations/api'
import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

export function WorkspaceInvitations() {
  const [, navigate] = useLocation()
  const query = useQuery(pendingInvitationsQuery)
  const accept = useAcceptInvitation()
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
            disabled={accept.isPending}
            onClick={() =>
              accept.mutate(invitation.id, {
                onSuccess: path => navigate(path),
                onError: error => toast.add({ type: 'error', title: error.message })
              })
            }
          >
            Join
          </Button>
        </WorkspaceListRow>
      ))}
    </WorkspaceListSection>
  )
}
