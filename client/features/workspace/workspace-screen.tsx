import type { ReactNode } from 'react'
import type { WidgetsQuery } from '@/client/features/overview/api'
import type { ViewInfo } from '@/lib/types'

import { useWorkspaceId } from './workspace-context'
import { WorkspaceContent } from './workspace-content'
import { useWorkspaceReadiness } from './setup/use-workspace-readiness'
import { WorkspaceFallbackScreen, WorkspaceLoadingState } from './workspace-fallback-screen'

type WorkspaceScreenProps = {
  contentPending: boolean
  workspacePending?: boolean
  problem?: ReactNode
  widgets: WidgetsQuery
  views: ViewInfo[]
}

export function WorkspaceScreen({
  contentPending,
  workspacePending = false,
  problem,
  widgets,
  views
}: WorkspaceScreenProps) {
  const workspaceId = useWorkspaceId()
  const { content, ready, showPanel, harnessState } = useWorkspaceReadiness(
    contentPending,
    !workspacePending && !problem
  )

  // Only an unassigned workspace needs to be empty to open setup automatically.
  const waitingForWidgets =
    harnessState === 'unassigned' && views.length === 0 && !widgets.hasData && !widgets.isError
  if (!problem && !workspacePending && ready && !waitingForWidgets)
    return (
      <WorkspaceContent
        key={workspaceId}
        harnessState={harnessState}
        widgets={widgets}
        views={views}
      />
    )

  return (
    <WorkspaceFallbackScreen showPanel={Boolean(problem) || (!workspacePending && showPanel)}>
      {problem ?? (workspacePending ? <WorkspaceLoadingState /> : content)}
    </WorkspaceFallbackScreen>
  )
}
