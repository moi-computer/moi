import { workspaceApiBase } from '@/lib/workspace-config'
import { useAppletUrl } from '@/client/features/applets/api'
import { viewTabId } from '@/lib/workspace-tabs'
import type { SpeedMode } from '@/lib/types'
import type {
  CompiledView,
  MessageAttachment,
  PendingView,
  ViewInfo,
  WorkspaceState
} from '@/lib/types'
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient
} from '@tanstack/react-query'
import { useMemo } from 'react'
import { jsonRequest, requestJson } from '@/client/api/http'
import { workspaceKeys } from '@/client/api/workspace-keys'
import {
  getCachedWorkspaceState,
  useWorkspaceState,
  useWorkspaceStateWrite
} from '@/client/features/workspace/workspace-state'
import { useWorkspaceEvent } from '@/client/runtime/use-client-events'

// Compiled views first, then the views still being built (from the workspace
// state), in creation order. A view that just compiled shows once.
export function mergeViews(
  compiled: CompiledView[] | undefined,
  pending: WorkspaceState['pendingViews'] | undefined
): ViewInfo[] | undefined {
  if (!compiled || !pending) return undefined
  const ids = new Set(compiled.map(view => view.id))
  const building = Object.entries(pending)
    .filter(([id]) => !ids.has(id))
    .map(([id, view]): PendingView => ({ id, ...view }))
  return [...compiled, ...building]
}

export function getCachedViews(
  queryClient: QueryClient,
  workspaceId: string,
  apiBase: string
): ViewInfo[] | undefined {
  return mergeViews(
    queryClient.getQueryData<CompiledView[]>(workspaceKeys.views(workspaceId, apiBase)),
    getCachedWorkspaceState(queryClient, workspaceId)?.pendingViews
  )
}

const selectPendingViews = (state: WorkspaceState) => state.pendingViews

export function useViews(workspaceId: string, apiBase: string | undefined) {
  const queryClient = useQueryClient()
  useWorkspaceEvent(workspaceId, event => {
    if (event.type === 'views-list:changed' && apiBase) {
      const queryKey = workspaceKeys.views(workspaceId, apiBase)
      // A stale list request must not overwrite the owner’s update.
      void queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, event.views)
    }
    if (event.type === 'view:deleted') {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.views(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.sessions(workspaceId) })
    }
  })
  // Include the address so a cached registry entry can start the read early
  // without filling the cache for a different owner if the entry is stale.
  const compiled = useQuery({
    queryKey: workspaceKeys.views(workspaceId, apiBase),
    queryFn: apiBase
      ? async ({ signal }) =>
          (await requestJson<{ views: CompiledView[] }>(`${apiBase}/views`, { signal })).views
      : skipToken,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true
  })
  const pending = useWorkspaceState(workspaceId, selectPendingViews)
  const data = useMemo(() => mergeViews(compiled.data, pending.data), [compiled.data, pending.data])
  return {
    data,
    isError: compiled.isError,
    isFetching: compiled.isFetching,
    refetch: compiled.refetch
  }
}
function useViewMutation<T, Input>(workspaceId: string, mutationFn: (input: Input) => Promise<T>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.views(workspaceId) })
  })
}
export function useRenameView(workspaceId: string) {
  const url = useAppletUrl('view')
  return useViewMutation(workspaceId, ({ viewId, title }: { viewId: string; title: string }) =>
    requestJson<ViewInfo>(url(viewId), jsonRequest('PATCH', { title }), 'Couldn’t rename view')
  )
}
export function useCreateView(workspaceId: string) {
  const local = workspaceApiBase(workspaceId)
  return useViewMutation(workspaceId, () =>
    requestJson<PendingView>(`${local}/views`, jsonRequest('POST'), 'Couldn’t create view')
  )
}
export function useSaveViewDraft(workspaceId: string) {
  const local = workspaceApiBase(workspaceId)
  return useViewMutation(
    workspaceId,
    ({ viewId, requirements }: { viewId: string; requirements: string }) =>
      requestJson<PendingView>(
        `${local}/views/${viewId}`,
        jsonRequest('PATCH', { requirements }),
        'Couldn’t save view requirements'
      )
  )
}
export type SubmitViewInput = {
  viewId: string
  requirements: string
  sessionId: string
  optimisticId: string
  attachments?: MessageAttachment[]
  model?: string
  effort?: string
  speedMode?: SpeedMode
  stream?: boolean
}
export function useSubmitView(workspaceId: string) {
  const local = workspaceApiBase(workspaceId)
  return useWorkspaceStateWrite<
    SubmitViewInput,
    {
      viewId: string
      sessionId: string
      state: WorkspaceState
    }
  >(workspaceId, {
    request: ({ viewId, ...input }) =>
      requestJson(
        `${local}/views/${viewId}/submit`,
        jsonRequest('POST', input),
        'Couldn’t start view chat'
      ),
    optimistic: (draft, { viewId, sessionId, requirements }) => {
      const tabId = viewTabId(viewId)
      if (!draft.pinnedSessionId) {
        draft.selected[tabId] = sessionId
        draft.sessions[sessionId] = { ...draft.sessions[sessionId], tabId }
      }
      const view = draft.pendingViews[viewId]
      if (view?.status === 'draft')
        Object.assign(view, {
          status: 'starting',
          requirements,
          buildSessionId: draft.pinnedSessionId ?? sessionId
        })
    },
    errorTitle: 'Couldn’t start view chat'
  })
}
