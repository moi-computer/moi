import type { MouseEventHandler, ReactNode } from 'react'

import { useWorkspaceUi } from './workspace-preferences'
import type { LayoutMode } from '@/lib/types'

import { useFitsSplitLayout } from './use-fits-split-layout'
import { WorkspaceSplitLayout } from './workspace-split-layout'

export function useWorkspaceFrame(forceFullscreen = false) {
  const { ref, fits, constraints } = useFitsSplitLayout<HTMLDivElement>()
  const [layout, setLayout] = useWorkspaceUi()
  const chatWidth = layout.dockedChatWidth
  const setChatWidth = (dockedChatWidth: number) => setLayout({ dockedChatWidth })
  const mode: LayoutMode =
    !forceFullscreen && fits && layout.layoutMode === 'split' ? 'split' : 'fullscreen'
  const setMode = (layoutMode: LayoutMode) => setLayout({ layoutMode })

  return {
    ref,
    canUseSplit: fits,
    constraints,
    mode,
    setMode,
    chatWidth,
    setChatWidth
  }
}

type WorkspaceFrameProps = {
  frame: ReturnType<typeof useWorkspaceFrame>
  workspace: ReactNode
  inert?: boolean
  chat?: ReactNode
  children?: ReactNode
  onClick?: MouseEventHandler<HTMLDivElement>
}

export function WorkspaceFrame({
  frame,
  workspace,
  inert,
  chat,
  children,
  onClick
}: WorkspaceFrameProps) {
  const { ref, canUseSplit, constraints, mode, setMode, chatWidth, setChatWidth } = frame
  return (
    <div
      onClick={onClick}
      className="relative flex h-full min-h-0 flex-1 flex-col font-sans text-foreground"
    >
      <div ref={ref} inert={inert} className="flex min-h-0 flex-1">
        {canUseSplit && constraints ? (
          <WorkspaceSplitLayout
            {...constraints}
            workspace={workspace}
            chat={chat}
            open={mode === 'split'}
            chatWidth={chatWidth}
            onCollapse={() => setMode('fullscreen')}
            onChatWidthChange={setChatWidth}
          />
        ) : (
          workspace
        )}
      </div>
      {children}
    </div>
  )
}
