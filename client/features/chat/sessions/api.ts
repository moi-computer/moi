import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'

import { requestJson } from '@/client/api/http'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { sessionViewOptions } from '@/client/features/chat/sessions/session-view'
import { usePinnedSession, useSelectedSession } from './use-selected-session'
import { useLatestRef } from '@/client/lib/use-latest-ref'
import { useWorkspaceId } from '@/client/features/workspace/workspace-context'
import {
  changeWorkspaceStateCache,
  clearSessionInState,
  useWorkspaceState,
  useWorkspaceStateWrite,
  workspaceStateOptions
} from '@/client/features/workspace/workspace-state'
import type { SessionInfo, SessionSummary, WorkspaceState, WorkspaceTabId } from '@/lib/types'

// The agent's chat list. Reading it makes the harness scan transcripts, so
// mounts within 30 s reuse it; harness `sessions:changed` frames refetch it,
// and focus picks up chats made outside Moi.
export function workspaceSessionsOptions(workspaceId: string) {
  return {
    queryKey: workspaceKeys.sessions(workspaceId),
    queryFn: () => requestJson<SessionSummary[]>(`/api/workspaces/${workspaceId}/sessions`),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true
  }
}

const selectSessionEntries = (state: WorkspaceState) => state.sessions

// List rows joined with the tab that owns each chat. Undefined until both
// have loaded, so view chats never flash in the overview.
export function useWorkspaceSessions(workspaceId: string): { data: SessionInfo[] | undefined } {
  const list = useQuery(workspaceSessionsOptions(workspaceId)).data
  const entries = useWorkspaceState(workspaceId, selectSessionEntries).data
  const data = useMemo(
    () =>
      list && entries
        ? list.map(session => {
            const tabId = entries[session.sessionId]?.tabId
            return tabId ? { ...session, tabId } : session
          })
        : undefined,
    [list, entries]
  )
  return { data }
}

// Select the linked chat on the destination tab, unpinning a different chat first.
export function useSelectLinkedChat() {
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const [, , selectSessionForTab] = useSelectedSession()
  const { unpinAsync } = usePinnedSession()
  const stateRef = useLatestRef({ selectSessionForTab, unpinAsync })
  // Stable so selection updates do not restart a pending chat link.
  return useCallback(
    async (
      sessionId: string,
      tab: WorkspaceTabId,
      signal: AbortSignal
    ): Promise<WorkspaceTabId | undefined> => {
      const { selectSessionForTab, unpinAsync } = stateRef.current
      signal.throwIfAborted()
      let sessions =
        queryClient.getQueryData<SessionSummary[]>(workspaceKeys.sessions(workspaceId)) ?? []
      if (!sessions.some(session => session.sessionId === sessionId))
        // The chat may be newer than a cached list that is still fresh.
        sessions = await queryClient.fetchQuery({
          ...workspaceSessionsOptions(workspaceId),
          staleTime: 0
        })
      signal.throwIfAborted()
      if (!sessions.some(session => session.sessionId === sessionId)) return undefined
      const state = await queryClient.ensureQueryData(
        workspaceStateOptions(queryClient, workspaceId)
      )
      signal.throwIfAborted()
      const pinned = state.pinnedSessionId
      const destination =
        pinned === sessionId ? tab : (state.sessions[sessionId]?.tabId ?? 'overview')
      if (pinned && pinned !== sessionId) {
        await unpinAsync()
        signal.throwIfAborted()
      }
      if (pinned !== sessionId) {
        await selectSessionForTab(sessionId, destination)
        signal.throwIfAborted()
      }
      return destination
    },
    [queryClient, stateRef, workspaceId]
  )
}

export function removeArchivedSession<T extends SessionSummary>(
  sessions: T[] | undefined,
  sessionId: string
): T[] | undefined {
  return sessions?.filter(session => session.sessionId !== sessionId)
}

// Drop an archived chat everywhere this browser keeps it. The server's state
// arrives with the archive reply or a `personal-state:changed` event.
export function applyArchivedSession(
  queryClient: QueryClient,
  workspaceId: string,
  sessionId: string
) {
  const sessionsKey = workspaceKeys.sessions(workspaceId)
  void queryClient.cancelQueries({ queryKey: sessionsKey })
  queryClient.setQueryData<SessionSummary[]>(sessionsKey, current =>
    removeArchivedSession(current, sessionId)
  )
  queryClient.removeQueries({ queryKey: workspaceKeys.events(workspaceId, sessionId) })
  changeWorkspaceStateCache(queryClient, workspaceId, draft =>
    clearSessionInState(draft, sessionId)
  )
}

export function useArchiveWorkspaceSession(workspaceId: string) {
  const queryClient = useQueryClient()
  return useWorkspaceStateWrite<string>(workspaceId, {
    request: sessionId =>
      requestJson<WorkspaceState>(
        `/api/workspaces/${workspaceId}/sessions/${encodeURIComponent(sessionId)}/archive`,
        { method: 'POST' },
        'Couldn’t archive chat'
      ),
    onSuccess: (_state, sessionId) => {
      applyArchivedSession(queryClient, workspaceId, sessionId)
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
    },
    errorTitle: 'Couldn’t archive chat'
  })
}

export function useSessionView(workspaceId: string, sessionId: string | null, enabled: boolean) {
  return useQuery({
    ...sessionViewOptions(workspaceId, sessionId ?? ''),
    enabled: enabled && Boolean(sessionId)
  })
}
