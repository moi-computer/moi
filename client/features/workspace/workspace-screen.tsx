import type { ReactNode } from 'react'
import type { WidgetsQuery } from '@/client/features/overview/api'
import type { ViewInfo } from '@/lib/types'

import { WorkspaceContent } from './workspace-content'
import { useWorkspaceSetup } from './setup/workspace-setup'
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
  const { content, ready, showPanel } = useWorkspaceSetup(
    contentPending,
    !workspacePending && !problem
  )

  if (!problem && !workspacePending && ready)
    return <WorkspaceContent widgets={widgets} views={views} />

  return (
    <WorkspaceFallbackScreen showPanel={Boolean(problem) || (!workspacePending && showPanel)}>
      {problem ?? (workspacePending ? <WorkspaceLoadingState /> : content)}
    </WorkspaceFallbackScreen>
  )
}
