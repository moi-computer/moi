import { useState } from 'react'
import { useLocation } from 'wouter'
import { parseRemoteWorkspaceTarget } from '@/lib/workspace-config'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { jsonRequest } from '@/client/api/http'
import { Button } from '@/client/components/ui/button'
import { cloudRequest } from '@/client/features/account/api'
import type { HarnessType } from '@/lib/types'
import { AddWorkspaceDialog } from '@/client/features/workspace/add/add-workspace-dialog'
import { useUiStore } from '@/client/store/ui'
import { useWorkspaceInvitations, invitationsKey, type WorkspaceInvitation } from './api'
import { openRemoteWorkspace } from '@/client/features/workspace/add/api'

import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

export function WorkspaceInvitations() {
  const client = useQueryClient()
  const [, navigate] = useLocation()
  const [choice, setChoice] = useState<WorkspaceInvitation>()
  const query = useWorkspaceInvitations()
  const add = useMutation({
    mutationFn: async ({
      invitationId,
      harness
    }: {
      invitationId: string
      harness?: HarnessType
    }) => {
      const response = await cloudRequest(
        `/api/invitations/${encodeURIComponent(invitationId)}/accept`,
        jsonRequest('POST', {})
      )
      const { remote } = (await response.json()) as { remote: unknown }
      const target = parseRemoteWorkspaceTarget(remote)
      return openRemoteWorkspace(client, target, harness)
    },
    onSuccess: (entry, { harness }) => {
      void client.invalidateQueries({ queryKey: invitationsKey })
      if (!harness) useUiStore.getState().setWorkspaceUi(entry.id, { dismissedAgentSetup: true })
      setChoice(undefined)
      navigate(`/workspace/${entry.id}`)
    }
  })
  const invitations = query.isSuccess ? query.data.invitations : []
  return (
    <>
      {invitations.length > 0 && (
        <WorkspaceListSection title="Invitations">
          {invitations.map(invitation => (
            <WorkspaceListRow key={invitation.id}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{invitation.workspaceName}</p>
                <p className="text-xs text-muted-foreground">
                  Invited by {invitation.inviter.name}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setChoice(invitation)}>
                Add
              </Button>
            </WorkspaceListRow>
          ))}
        </WorkspaceListSection>
      )}
      {choice && (
        <AddWorkspaceDialog
          workspaceName={choice.workspaceName}
          isPending={add.isPending}
          errorMessage={add.error?.message}
          onSubmit={harness => add.mutate({ invitationId: choice.id, harness })}
          onSkip={() => add.mutate({ invitationId: choice.id })}
          onClose={() => {
            add.reset()
            setChoice(undefined)
          }}
        />
      )}
    </>
  )
}
