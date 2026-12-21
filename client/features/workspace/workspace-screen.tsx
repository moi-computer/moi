import type { ReactNode } from 'react'
import type { WidgetsQuery } from '@/client/features/overview/api'
import type { ViewInfo } from '@/lib/types'

import { useWorkspaceLayoutCtx } from './workspace-layout-context'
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
  const { layout, workspaceId, name, fallbackIcon } = useWorkspaceLayoutCtx()
  const { content, ready, showPanel } = useWorkspaceSetup(
    workspaceId,
    contentPending,
    { name: name ?? 'Workspace', icon: layout.icon, fallbackIcon, workspaceTheme: layout.theme },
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
