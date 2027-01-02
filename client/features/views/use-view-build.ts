import { isSessionRunning, useLive, type LiveStore } from '@/client/features/chat/chat-store'
import { useWorkspaceState } from '@/client/features/workspace/workspace-state'
import type { ViewInfo } from '@/lib/types'
import { viewTabId } from '@/lib/workspace-tabs'

// `attention` covers a failed build and one whose chat stopped before finishing.
export type ViewBuildStatus = 'building' | 'attention'

export function getViewBuildStatus(
  view: ViewInfo,
  workspaceId: string,
  live: Pick<LiveStore, 'activity' | 'activityLoaded'>
): ViewBuildStatus | undefined {
  if (view.status === 'starting') return 'building'
  if (view.status === 'failed') return 'attention'
  if (view.status !== 'submitted') return
  if (!view.buildSessionId || !live.activityLoaded) return 'building'
  return isSessionRunning(live.activity, workspaceId, view.buildSessionId)
    ? 'building'
    : 'attention'
}

// The server only lets a starting view be closed.
export function canDiscardView(view: ViewInfo) {
  return view.status !== 'starting'
}

export function useViewBuild(workspaceId: string, view: ViewInfo | undefined) {
  const status = useLive(live => view && getViewBuildStatus(view, workspaceId, live))
  const forkedSessionId = useWorkspaceState(workspaceId, state => {
    if (!view || view.status === 'compiled' || !view.buildSessionId) return
    // A manual submission can run in a pinned chat from another tab.
    const session = state.sessions[view.buildSessionId]
    if (session?.fork?.fromSessionId && session.tabId === viewTabId(view.id))
      return view.buildSessionId
  }).data
  return {
    status,
    stalledSessionId: status === 'attention' ? forkedSessionId : undefined,
    isBuildingInFork: !!forkedSessionId && status === 'building'
  }
}
