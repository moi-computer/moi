import { useEffect, useMemo } from 'react'
import { remoteDetails, readCachedWorkspaceDetails } from '../workspace/remote-workspace-cache'
import { useLocation } from 'wouter'
import { homePath } from '@/client/api/app-config'
import { toast } from '@/client/components/ui/toast'
import { workspaceApiBase } from '@/lib/workspace-config'
import { workspaceInfoOptions } from '../workspace/api'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { jsonRequest, requestJson, requestVoid } from '@/client/api/http'
import { trashedWorkspacesKey, workspaceKeys } from '@/client/api/workspace-keys'
import { useAcpHarnessInfo } from '@/client/features/harness/api'
import { BROWSER_TAB_ID } from '@/client/lib/browser-tab-id'
import { harnessIcon } from '@/client/lib/harness-presentation'
import type { WorkspaceSuggestion, WorkspaceEntry } from '@/lib/types'

// A workspace in a list, with the harness logo its icon falls back to.
export type WorkspaceListItem = WorkspaceEntry & { fallbackIcon: string }

function useWithFallbackIcons(
  entries: WorkspaceEntry[] | undefined
): WorkspaceListItem[] | undefined {
  const acpInfo = useAcpHarnessInfo(entries?.map(entry => entry.harness) ?? [])
  return useMemo(
    () =>
      entries?.map(entry => ({
        ...entry,
        fallbackIcon: harnessIcon(entry.harness ?? 'claude-code', acpInfo(entry.harness))
      })),
    [entries, acpInfo]
  )
}

export function useWorkspaces() {
  const client = useQueryClient()
  const { data: remembered } = useQuery(remoteDetails)
  const list = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: ({ signal }) => requestJson<WorkspaceEntry[]>('/api/workspaces', { signal }),
    staleTime: 5 * 60_000
  })
  const merged = useMemo(
    () =>
      list.data?.map(entry => {
        if (!entry.remote) return entry
        const base = workspaceApiBase(entry.remote.workspace_id, entry.remote.user_id)
        const cached = readCachedWorkspaceDetails(base, remembered)
        return cached ? { ...entry, ...cached } : entry
      }),
    [list.data, remembered]
  )
  const data = useWithFallbackIcons(merged)
  useEffect(() => {
    const known = client.getQueryData(remoteDetails.queryKey)
    for (const { remote } of list.data ?? []) {
      if (!remote) continue
      const base = workspaceApiBase(remote.workspace_id, remote.user_id)
      if (!readCachedWorkspaceDetails(base, known))
        void client.prefetchQuery(workspaceInfoOptions(base))
    }
  }, [client, list.data])
  return { ...list, data }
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
  const trash = useQuery<WorkspaceEntry[]>({
    queryKey: trashedWorkspacesKey,
    queryFn: () => requestJson('/api/workspaces/trash'),
    staleTime: 60_000
  })
  return { ...trash, data: useWithFallbackIcons(trash.data) }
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
