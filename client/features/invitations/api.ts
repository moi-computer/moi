import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { useCallback, useRef } from 'react'
import { useLocation } from 'wouter'
import { isNotFound, jsonRequest } from '@/client/api/http'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { CloudApiError, cloudRequest } from '@/client/features/account/api'
import { useSaveAppSettings } from '@/client/features/app-settings/api'
import { ensureLocalWorkspace } from '@/client/features/workspace/api'
import {
  parseRemoteWorkspaceTarget,
  type RemoteWorkspaceTarget,
  workspaceApiBase
} from '@/lib/workspace-config'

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

async function removePendingInvitation(client: QueryClient, id: string) {
  const { queryKey } = pendingInvitationsQuery
  await client.cancelQueries({ queryKey })
  client.setQueryData(queryKey, list => list?.filter(invitation => invitation.id !== id))
}

const invitationKey = (id: string) => ['invitation', id] as const
const unavailableMessage = 'This invitation is no longer available'

function isMissingInvitation(error: unknown) {
  return error instanceof CloudApiError && error.status === 404
}

export function useInvitation(id: string) {
  return useQuery({
    queryKey: invitationKey(id),
    queryFn: async ({ client, signal }) => {
      try {
        const response = await cloudRequest(`/api/invitations/${encodeURIComponent(id)}`, {
          signal
        })
        const data = (await response.json()) as
          | { inviterEmail: string; workspaceName: string }
          | { remote: unknown }
        return 'remote' in data
          ? { remote: parseRemoteWorkspaceTarget(data.remote) }
          : { preview: data }
      } catch (error) {
        if (!isMissingInvitation(error)) throw error
        await removePendingInvitation(client, id)
        return { message: unavailableMessage }
      }
    },
    gcTime: 0,
    retry: false
  })
}

async function acceptInvitation(id: string) {
  const response = await cloudRequest(
    `/api/invitations/${encodeURIComponent(id)}/accept`,
    jsonRequest('POST', {})
  )
  const { remote } = (await response.json()) as { remote: unknown }
  return parseRemoteWorkspaceTarget(remote)
}

type JoinWorkspaceOptions = {
  remote?: RemoteWorkspaceTarget
  completeOnboarding?: boolean
  replace?: boolean
  onError?: (error: Error) => void
}

export function useJoinWorkspace({
  remote,
  completeOnboarding,
  replace,
  onError
}: JoinWorkspaceOptions = {}) {
  const client = useQueryClient()
  const [, navigate] = useLocation()
  const save = useSaveAppSettings()
  // A retry after acceptance only has to finish setup on this machine.
  const accepted = useRef(new Map<string, RemoteWorkspaceTarget>())
  const { mutate, isIdle, isPending, error } = useMutation({
    mutationFn: async (id: string) => {
      const target = remote ?? accepted.current.get(id) ?? (await acceptInvitation(id))
      accepted.current.set(id, target)
      if (completeOnboarding) await save.mutateAsync({ showOnboarding: false })
      const localId = await ensureLocalWorkspace(client, target)
      return { localId, target }
    },
    onSettled: async (_, error, id) => {
      if (isMissingInvitation(error)) {
        const queryKey = invitationKey(id)
        await client.cancelQueries({ queryKey })
        client.setQueriesData({ queryKey }, { message: unavailableMessage })
      } else if (error && !isNotFound(error)) return
      await removePendingInvitation(client, id)
    }
  })

  const join = useCallback(
    (id: string) =>
      mutate(id, {
        onSuccess: ({ localId, target }) => {
          client.setQueryData(
            workspaceKeys.verifiedRemoteAccess(localId),
            workspaceApiBase(target.workspace_id, target.user_id)
          )
          navigate(`/workspace/${localId}`, { replace })
        },
        onError
      }),
    [client, mutate, navigate, replace, onError]
  )

  return { join, isIdle, isPending, error, saveError: save.error }
}
