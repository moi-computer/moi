import { toast } from '@/client/components/ui/toast'
import { useLocation } from 'wouter'
import { parseRemoteWorkspaceTarget } from '@/lib/workspace-config'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { jsonRequest } from '@/client/api/http'
import { Button } from '@/client/components/ui/button'
import { cloudRequest } from '@/client/features/account/api'
import { openRemoteWorkspace } from '@/client/features/workspace/api'

import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

type WorkspaceInvitation = {
  id: string
  workspaceName: string
  inviter: { name: string }
}
const invitationsKey = ['workspace-invitations']

export function WorkspaceInvitations() {
  const client = useQueryClient()
  const [, navigate] = useLocation()
  const query = useQuery({
    queryKey: invitationsKey,
    queryFn: async () =>
      (await (await cloudRequest('/api/workspaces/invitations')).json()) as {
        invitations: WorkspaceInvitation[]
      },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false
  })
  const add = useMutation({
    mutationFn: async (invitationId: string) => {
      const response = await cloudRequest(
        `/api/invitations/${encodeURIComponent(invitationId)}/accept`,
        jsonRequest('POST', {})
      )
      const { remote } = (await response.json()) as { remote: unknown }
      const target = parseRemoteWorkspaceTarget(remote)
      void client.invalidateQueries({ queryKey: invitationsKey })
      return openRemoteWorkspace(client, target)
    },
    onError: error => toast.add({ type: 'error', title: error.message }),
    onSuccess: entry => {
      navigate(`/workspace/${entry.id}`)
    }
  })
  const invitations = query.isSuccess ? query.data.invitations : []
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
            disabled={add.isPending}
            onClick={() => add.mutate(invitation.id)}
          >
            Add
          </Button>
        </WorkspaceListRow>
      ))}
    </WorkspaceListSection>
  )
}
