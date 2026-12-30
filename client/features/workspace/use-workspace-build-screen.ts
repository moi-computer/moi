import { useState } from 'react'

import { isSessionRunning, useLive } from '@/client/features/chat/chat-store'
import { getViewBuildStatus, useViewBuild } from '@/client/features/views/use-view-build'
import type { PendingView, ViewInfo, WorkspaceTabId } from '@/lib/types'
import { useDismissWorkspaceScreen } from './api'
import { useWorkspaceLayoutCtx } from './workspace-layout-context'
import { useWorkspaceState } from './workspace-state'

export type WorkspaceBuildState = 'building' | 'ready' | 'failed'

type WorkspaceBuildScreenOptions = {
  activeTab: WorkspaceTabId
  views: ViewInfo[]
  activePendingView?: PendingView
}

export function useWorkspaceBuildScreen({
  activeTab,
  views,
  activePendingView
}: WorkspaceBuildScreenOptions) {
  const { workspaceId, pendingScreens } = useWorkspaceLayoutCtx()
  const dismissBuildScreen = useDismissWorkspaceScreen(workspaceId, 'build')
  const showOverviewBuildScreen = pendingScreens?.build && !dismissBuildScreen.isPending
  const overviewSessionId = useWorkspaceState(workspaceId, state => state.selected.overview).data
  const overviewBuildState = useLive<WorkspaceBuildState | undefined>(live => {
    if (!showOverviewBuildScreen || activeTab !== 'overview') return
    if (
      !live.activityLoaded ||
      (overviewSessionId && isSessionRunning(live.activity, workspaceId, overviewSessionId)) ||
      views.some(view => getViewBuildStatus(view, workspaceId, live) === 'building')
    )
      return 'building'

    return views.some(view => view.status === 'compiled') ? 'ready' : 'failed'
  })
  const viewBuild = useViewBuild(workspaceId, activePendingView)

  // Opening a stalled chat only applies until work resumes or the user leaves this tab.
  const [recoverySessionId, setRecoverySessionId] = useState<string>()
  if (recoverySessionId && recoverySessionId !== viewBuild.stalledSessionId)
    setRecoverySessionId(undefined)

  const screen = overviewBuildState
    ? { type: 'overview' as const, state: overviewBuildState }
    : activePendingView && viewBuild.isBuildingInFork
      ? { type: 'view' as const, view: activePendingView }
      : undefined

  return {
    screen,
    showSimpleHeader: Boolean(showOverviewBuildScreen && screen),
    hideChat: Boolean(
      screen || (viewBuild.stalledSessionId && recoverySessionId !== viewBuild.stalledSessionId)
    ),
    openRecoveryChat: () => setRecoverySessionId(viewBuild.stalledSessionId),
    dismissOverviewBuildScreen: () => dismissBuildScreen.mutate()
  }
}
