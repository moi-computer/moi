import { useEffect } from 'react'
import { matchQuery, useQueryClient, type QueryClient, type Query } from '@tanstack/react-query'
import { useClientEvent } from '@/client/runtime/use-client-events'
import type { HarnessType } from '@/lib/harnesses'
import type { WorkspaceLayoutResponse } from '@/lib/types'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { liveStore } from '@/client/features/chat/chat-store'
import { changeWorkspaceStateCache } from './workspace-state'

export async function receiveWorkspaceHarness(
  queryClient: QueryClient,
  id: string,
  harness: HarnessType
) {
  const cached = queryClient.getQueryData<WorkspaceLayoutResponse>(workspaceKeys.layout(id))
  let previous = cached?.harness
  try {
    const key = `moi:workspace-harness:${id}`
    previous = (sessionStorage.getItem(key) as HarnessType | null) ?? previous
    sessionStorage.setItem(key, harness)
  } catch {
    /* Cached layout still detects live changes when storage is unavailable. */
  }
  if (cached && !cached.harness) {
    // First assignment keeps the existing drafts, selections and pinned chat.
    const queryKey = workspaceKeys.layout(id)
    void queryClient.cancelQueries({ queryKey, exact: true })
    queryClient.setQueryData(queryKey, { ...cached, harness })
    await Promise.all(
      [
        workspaceKeys.harness(id),
        workspaceKeys.mcp(id),
        workspaceKeys.sessions(id),
        workspaceKeys.all
      ].map(queryKey => queryClient.invalidateQueries({ queryKey, exact: true }))
    )
    return
  }
  if (!previous || previous === harness) return

  const keys = [
    workspaceKeys.layout(id),
    workspaceKeys.state(id),
    workspaceKeys.sessions(id),
    workspaceKeys.mcp(id),
    workspaceKeys.skills(id),
    workspaceKeys.views(id),
    ['workspaces', 'events', id]
  ]
  const affected = {
    predicate: (query: Query) => keys.some(queryKey => matchQuery({ queryKey }, query))
  }
  await queryClient.cancelQueries(affected)
  // Discard the old provider snapshot before rendering the new harness status.
  void queryClient.resetQueries({ queryKey: workspaceKeys.harness(id), exact: true })
  void queryClient.resetQueries({ queryKey: workspaceKeys.mcp(id), exact: true })
  queryClient.setQueryData<WorkspaceLayoutResponse>(workspaceKeys.layout(id), previous =>
    previous
      ? {
          ...previous,
          harness
        }
      : previous
  )
  changeWorkspaceStateCache(queryClient, id, state => {
    state.chatDefaults = {}
    state.selected = {}
    delete state.pinnedSessionId
  })
  const clean = <T>(entries: Record<string, T>) =>
    Object.fromEntries(Object.entries(entries).filter(([key]) => !key.startsWith(`${id}:`)))
  liveStore.setState(state => ({
    activity: clean(state.activity),
    errors: clean(state.errors),
    previews: Object.fromEntries(
      Object.entries(state.previews).filter(([, preview]) => preview.workspaceId !== id)
    )
  }))
  queryClient.removeQueries({ queryKey: ['workspaces', 'events', id] })
  await Promise.all([
    queryClient.invalidateQueries(affected),
    queryClient.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
  ])
}

export function useWorkspaceHarnessChanges(id: string, harness?: HarnessType) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (harness) void receiveWorkspaceHarness(queryClient, id, harness)
  }, [harness, id, queryClient])
  useClientEvent(event => {
    if (event.type === 'app:connected') {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.layout(id) })
    }
  })
}
