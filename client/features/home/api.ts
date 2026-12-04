import {
  type CachedWorkspaceDetails,
  workspaceDetailsKey,
  readCachedWorkspaceDetails,
  thumbnailUrl
} from '../workspace/remote-workspace-cache'
import { useLocation } from 'wouter'
import { homePath } from '@/client/api/app-config'
import { toast } from '@/client/components/ui/toast'
import { workspaceApiBase } from '@/lib/workspace-config'
import { workspaceInfoOptions } from '../workspace/api'
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueries,
  useQueryClient
} from '@tanstack/react-query'

import { jsonRequest, requestJson, requestVoid } from '@/client/api/http'
import { trashedWorkspacesKey, workspaceKeys } from '@/client/api/workspace-keys'
import { BROWSER_TAB_ID } from '@/client/lib/browser-tab-id'
import type { WorkspaceSuggestion, WorkspaceEntry } from '@/lib/types'

export function useWorkspaces() {
  const client = useQueryClient()
  const list = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: ({ signal }) => requestJson<WorkspaceEntry[]>('/api/workspaces', { signal }),
    staleTime: 5 * 60_000
  })
  const bases = [
    ...new Set(
      list.data?.flatMap(({ remote }) =>
        remote ? [workspaceApiBase(remote.workspace_id, remote.user_id)] : []
      )
    )
  ]
  const workspaceQueries = useQueries({
    queries: bases.map(base => remoteWorkspaceDetailsOptions(client, base))
  })
  const byBase = new Map(bases.map((base, index) => [base, workspaceQueries[index]?.data]))
  const data = list.data?.map(entry => {
    if (!entry.remote) return entry
    const base = workspaceApiBase(entry.remote.workspace_id, entry.remote.user_id)
    const cached = byBase.get(base)
    if (!cached) return entry
    const { thumbnails, ...details } = cached
    return {
      ...entry,
      ...details,
      preview: { thumbnails: thumbnails.map(path => thumbnailUrl(base, path)) }
    }
  })
  return { ...list, data }
}

function remoteWorkspaceDetailsOptions(client: QueryClient, base: string) {
  return {
    queryKey: workspaceDetailsKey(base),
    initialData: () => readCachedWorkspaceDetails(base),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const owner = await client.fetchQuery(workspaceInfoOptions(base))
      if (owner.isRemote) throw new Error('Expected owner workspace')
      return (
        client.getQueryData<CachedWorkspaceDetails>(workspaceDetailsKey(base)) ?? {
          name: owner.name,
          icon: owner.icon,
          theme: owner.theme,
          thumbnails: []
        }
      )
    }
  }
}

export function useWorkspaceSuggestions() {
  return useQuery<WorkspaceSuggestion[]>({
    queryKey: workspaceKeys.suggestions,
    queryFn: () => requestJson('/api/workspaces/suggestions')
  })
}

const REORDER_KEY = ['workspaces-reorder']

export function useReorderWorkspaces() {
  const queryClient = useQueryClient()
  return useMutation<WorkspaceEntry[], Error, string[], { previous?: WorkspaceEntry[] }>({
    mutationKey: REORDER_KEY,
    mutationFn: ids =>
      requestJson(
        '/api/workspaces/order',
        jsonRequest('PUT', { ids, origin: BROWSER_TAB_ID }),
        'Failed to reorder spaces'
      ),
    onMutate: async ids => {
      // Exact: only pause the workspace list itself — a prefix cancel would
      // abort unrelated in-flight fetches (transcripts, widgets) that never
      // retry on their own.
      await queryClient.cancelQueries({ queryKey: workspaceKeys.all, exact: true })
      const previous = queryClient.getQueryData<WorkspaceEntry[]>(workspaceKeys.all)
      if (previous) {
        const byId = new Map(previous.map(entry => [entry.id, entry]))
        const ordered = ids
          .map(id => byId.get(id))
          .filter((entry): entry is WorkspaceEntry => Boolean(entry))
        if (ordered.length === previous.length) {
          queryClient.setQueryData(workspaceKeys.all, ordered)
        }
      }
      return { previous }
    },
    onError: (_error, _ids, context) => {
      if (context?.previous) queryClient.setQueryData(workspaceKeys.all, context.previous)
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
    },
    onSuccess: entries => {
      // An earlier drag's response must not land over a newer optimistic order.
      if (queryClient.isMutating({ mutationKey: REORDER_KEY }) > 1) return
      queryClient.setQueryData(workspaceKeys.all, entries)
    }
  })
}

export function useDeleteWorkspace(action: 'delete' | 'leave' = 'delete') {
  const [, navigate] = useLocation()
  const queryClient = useQueryClient()
  return useMutation<void, Error, string>({
    mutationFn: workspaceId =>
      requestVoid(
        `/api/workspaces/${workspaceId}`,
        { method: 'DELETE' },
        `Failed to ${action} workspace`
      ),
    onSuccess: (_result, workspaceId) => {
      queryClient.setQueryData<WorkspaceEntry[]>(workspaceKeys.all, previous =>
        (previous ?? []).filter(workspace => workspace.id !== workspaceId)
      )
      queryClient.invalidateQueries({ queryKey: workspaceKeys.suggestions })
      if (action === 'delete') queryClient.invalidateQueries({ queryKey: trashedWorkspacesKey })
      navigate(homePath())
    },
    onError: error => {
      if (action === 'leave')
        toast.add({ title: 'Couldn’t leave workspace', description: error.message, type: 'error' })
    }
  })
}

export function useTrashedWorkspaces() {
  return useQuery<WorkspaceEntry[]>({
    queryKey: trashedWorkspacesKey,
    queryFn: () => requestJson('/api/workspaces/trash'),
    staleTime: 60_000
  })
}

export function useRestoreWorkspace() {
  const queryClient = useQueryClient()
  return useMutation<WorkspaceEntry, Error, string>({
    mutationFn: workspaceId =>
      requestJson(
        `/api/workspaces/trash/${encodeURIComponent(workspaceId)}/restore`,
        { method: 'POST' },
        'Failed to restore workspace'
      ),
    onSuccess: (_entry, workspaceId) => {
      queryClient.setQueryData<WorkspaceEntry[]>(trashedWorkspacesKey, previous =>
        (previous ?? []).filter(workspace => workspace.id !== workspaceId)
      )
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
    },
    // A workspace that can no longer be restored is about to leave trash.
    onError: () => void queryClient.invalidateQueries({ queryKey: trashedWorkspacesKey })
  })
}
