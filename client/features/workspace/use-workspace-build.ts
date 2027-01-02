import { useState } from 'react'

import { toast } from '@/client/components/ui/toast'
import { isSessionRunning, useLive } from '@/client/features/chat/chat-store'
import { getViewBuildStatus, useViewBuild } from '@/client/features/views/use-view-build'
import type { PendingView, ViewInfo, WorkspaceTabId } from '@/lib/types'
import { useClaimFirstRunStep } from './api'
import { useWorkspaceLayoutCtx } from './workspace-layout-context'
import { useWorkspaceState } from './workspace-state'

export type WorkspaceBuildState = 'building' | 'ready' | 'failed'

type WorkspaceBuildOptions = {
  activeTab: WorkspaceTabId
  views: ViewInfo[]
  activePendingView?: PendingView
}

// What the first build of a workspace, and a view building in its own chat,
// take over on the active tab.
export function useWorkspaceBuild({ activeTab, views, activePendingView }: WorkspaceBuildOptions) {
  const { workspaceId, firstRun } = useWorkspaceLayoutCtx()
  const claimBuildStep = useClaimFirstRunStep(workspaceId, 'build')
  // Go to overview takes effect before the server confirms it.
  const firstBuild = !!firstRun?.build && !claimBuildStep.isPending
  const overviewSessionId = useWorkspaceState(workspaceId, state => state.selected.overview).data
  const overviewBuildState = useLive<WorkspaceBuildState | undefined>(live => {
    if (!firstBuild || activeTab !== 'overview') return
    if (
      !live.activityLoaded ||
      (overviewSessionId && isSessionRunning(live.activity, workspaceId, overviewSessionId)) ||
      views.some(view => getViewBuildStatus(view, workspaceId, live) === 'building')
    )
      return 'building'

    return views.some(view => view.status === 'compiled') ? 'ready' : 'failed'
  })
  const { isBuildingInFork: activeViewBuildsInFork, stalledSessionId } = useViewBuild(
    workspaceId,
    activePendingView
  )

  // Opening a stalled chat only applies until work resumes or the user leaves this tab.
  const [recoverySessionId, setRecoverySessionId] = useState<string>()
  if (recoverySessionId && recoverySessionId !== stalledSessionId) setRecoverySessionId(undefined)

  const buildScreenVisible = !!overviewBuildState || activeViewBuildsInFork
  return {
    // Set while the build screen replaces Overview.
    overviewBuildState,
    // Set while the build screen replaces the active view's sketch.
    activeViewBuildsInFork,
    buildScreenVisible,
    // The first build keeps the header to the workspace name and its tabs.
    focusedHeader: firstBuild && buildScreenVisible,
    hideChat: buildScreenVisible || (!!stalledSessionId && recoverySessionId !== stalledSessionId),
    openRecoveryChat: () => setRecoverySessionId(stalledSessionId),
    showOverview: () =>
      claimBuildStep.mutate(undefined, {
        onError: error =>
          toast.add({
            title: 'Couldn’t save your Overview preference',
            description: error.message,
            type: 'error'
          })
      })
  }
}
