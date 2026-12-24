import { homePath, useAppConfig } from '@/client/api/app-config'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { workspaceApiBase } from '@/lib/workspace-config'
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useSearch } from 'wouter'
import { SidebarLayout } from '../shell/sidebar-layout'
import { openRemoteWorkspace } from '@/client/features/workspace/api'
import { WorkspaceOpenError } from '@/client/features/workspace/workspace-error-states'
import {
  WorkspaceLoadingState,
  WorkspaceFallbackScreen
} from '@/client/features/workspace/workspace-fallback-screen'

type OpenRemoteWorkspaceProps = { ownerId: string; workspaceId: string }
export function OpenRemoteWorkspace({ ownerId, workspaceId }: OpenRemoteWorkspaceProps) {
  const cloud = useAppConfig().environment === 'cloud'
  const [location, navigate] = useLocation()
  const search = useSearch()
  const client = useQueryClient()
  const remote = { user_id: ownerId, workspace_id: workspaceId }
  const opening = useQuery({
    queryKey: ['open-remote-workspace', ownerId, workspaceId],
    queryFn: () => openRemoteWorkspace(client, remote),
    enabled: cloud,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0
  })
  const localId = opening.data?.id
  useEffect(() => {
    if (!cloud) {
      navigate(homePath(), { replace: true })
      return
    }
    if (!localId) return
    const destination = location.replace(/^\/workspace\/[^/]+/, `/workspace/${localId}`)
    client.setQueryData(
      workspaceKeys.verifiedRemoteAccess(localId),
      workspaceApiBase(workspaceId, ownerId)
    )
    navigate(`${destination}${search ? `?${search}` : ''}`, { replace: true })
  }, [client, localId, workspaceId, ownerId, navigate, cloud, location, search])

  return (
    <SidebarLayout>
      <WorkspaceFallbackScreen showPanel={opening.isError}>
        {opening.isError ? (
          <WorkspaceOpenError
            error={opening.error}
            retrying={opening.isFetching}
            onRetry={() => void opening.refetch()}
          />
        ) : (
          <WorkspaceLoadingState />
        )}
      </WorkspaceFallbackScreen>
    </SidebarLayout>
  )
}
