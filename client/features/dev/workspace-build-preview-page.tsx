import { IconLayout2, IconMap } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'wouter'

import { PanelHeader } from '@/client/components/shared/panel-header'
import { Button } from '@/client/components/ui/button'
import { WorkspaceBuildScreen } from '@/client/features/workspace/workspace-build-screen'
import { ViewBuildScreen } from '@/client/features/views/view-build-screen'
import { WorkspaceHeaderIdentity } from '@/client/features/workspace/workspace-identity'
import { WorkspacePane } from '@/client/features/workspace/workspace-pane'
import { WorkspaceTabs, type WorkspaceTabItem } from '@/client/features/workspace/workspace-tabs'
import { useWorkspaceTheme } from '@/client/runtime/workspace-theme'
import { resolveWorkspaceTheme } from '@/lib/themes'
import type { PendingView } from '@/lib/types'
import { viewTabId } from '@/lib/workspace-tabs'

const theme = resolveWorkspaceTheme({ font: 'geometric', color: 'sky' })
const view = {
  id: 'prototype',
  title: 'Prototype plan',
  icon: 'map',
  status: 'submitted',
  requirements: ''
} satisfies PendingView
const viewTab = viewTabId(view.id)

export function WorkspaceBuildPreviewPage() {
  useWorkspaceTheme(theme)
  const [params, setParams] = useSearchParams()
  const active = params.get('tab') === 'view' ? viewTab : 'overview'
  const state = active === 'overview' ? params.get('state') : null
  const buildState = state === 'ready' || state === 'failed' ? state : 'building'
  const tabs: WorkspaceTabItem[] = [
    { key: 'overview', label: 'Overview', Icon: IconLayout2, reorderable: false },
    {
      key: viewTab,
      label: view.title,
      Icon: IconMap,
      loading: buildState === 'building',
      needsAttention: buildState === 'failed',
      reorderable: false
    }
  ]

  const [showWorkspaceBuildScreen, setShowWorkspaceBuildScreen] = useState(true)
  const [isDiscarding, setIsDiscarding] = useState(false)
  useEffect(() => {
    if (!isDiscarding) return
    const timer = setTimeout(() => setIsDiscarding(false), 1000)
    return () => clearTimeout(timer)
  }, [isDiscarding])

  return (
    <main className="flex h-dvh overflow-hidden font-sans text-foreground">
      <WorkspacePane mode="fullscreen">
        {active === viewTab ? (
          <ViewBuildScreen
            view={view}
            isDiscarding={isDiscarding}
            onDiscard={() => setIsDiscarding(true)}
          />
        ) : showWorkspaceBuildScreen ? (
          <WorkspaceBuildScreen
            state={buildState}
            onShowOverview={() => setShowWorkspaceBuildScreen(false)}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Button variant="secondary" onClick={() => setShowWorkspaceBuildScreen(true)}>
              Reset preview
            </Button>
          </div>
        )}
        <PanelHeader>
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <WorkspaceHeaderIdentity
              name="Mobile Moi"
              icon={{ type: 'glyph', value: 'sparkles', background: 'theme' }}
              workspaceTheme={theme}
            />
            <WorkspaceTabs
              tabs={tabs}
              active={active}
              createItems={[]}
              onSelect={tab => {
                setIsDiscarding(false)
                setParams(current => {
                  current.set('tab', tab === viewTab ? 'view' : 'overview')
                  return current
                })
              }}
              onClose={() => {}}
              onReorder={() => {}}
            />
          </div>
        </PanelHeader>
      </WorkspacePane>
    </main>
  )
}
