import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { jsonRequest } from '@/client/api/http'
import { CloudApiError, cloudRequest } from '@/client/features/account/api'
import { parseRemoteWorkspaceTarget, workspaceAddress } from '@/lib/workspace-config'

type WorkspaceInvitation = {
  id: string
  workspaceName: string
  inviter: { name: string }
}

export const pendingInvitationsQuery = queryOptions({
  queryKey: ['pending-invitations'],
  queryFn: async ({ signal }) => {
    const response = await cloudRequest('/api/workspaces/invitations', { signal })
    const { invitations } = (await response.json()) as { invitations: WorkspaceInvitation[] }
    return invitations
  },
  staleTime: 60_000,
  refetchOnWindowFocus: true,
  retry: false
})

function remoteWorkspacePath(remote: unknown) {
  const target = parseRemoteWorkspaceTarget(remote)
  return `/workspace/${workspaceAddress(target.workspace_id, target.user_id)}`
}

export function useInvitation(id: string) {
  return useQuery({
    queryKey: ['invitation', id],
    queryFn: async ({ signal }) => {
      try {
        const response = await cloudRequest(`/api/invitations/${encodeURIComponent(id)}`, {
          signal
        })
        const data = (await response.json()) as
          | { inviterEmail: string; workspaceName: string }
          | { remote: unknown }
        return 'remote' in data ? { path: remoteWorkspacePath(data.remote) } : { preview: data }
      } catch (error) {
        if (error instanceof CloudApiError && error.status === 404)
          throw new Error('This invitation is no longer available')
        throw error
      }
    },
    gcTime: 0,
    retry: false
  })
}

export function useAcceptInvitation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const response = await cloudRequest(
        `/api/invitations/${encodeURIComponent(id)}/accept`,
        jsonRequest('POST', {})
      )
      const { remote } = (await response.json()) as { remote: unknown }
      return remoteWorkspacePath(remote)
    },
    onSuccess: async (_, id) => {
      const { queryKey } = pendingInvitationsQuery
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, list => list?.filter(invitation => invitation.id !== id))
    }
  })
}
