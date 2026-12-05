import { labelFromSlug } from '@/lib/slug'
import { stageTextAttachment } from '@/client/features/chat/composer/attachments/draft-attachments'
import { Button } from '@/client/components/ui/button'
import { AddWorkspaceDialog } from './add/add-workspace-dialog'
import { useChangeWorkspaceHarness } from './api'
import { useWorkspaceUi, useFloatingChatOpen } from './workspace-preferences'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'

import { AnimatePresence } from 'motion/react'

import { IconBrowserPlus, IconLayout2, IconSketching } from '@tabler/icons-react'

import { DrawingLayer } from '@/client/features/drawings/drawing-layer'
import { DrawingToolbar } from '@/client/features/drawings/drawing-toolbar'
import { useChatAnnotation } from '@/client/features/drawings/use-chat-annotation'
import { ChatPanel } from '@/client/features/chat/chat-panel'
import { ChatPopup } from '@/client/features/chat/chat-popup'
import { ThemePanel } from '@/client/features/workspace/theme-panel'
import { Overview } from '@/client/features/overview/overview'
import { DemoBanner } from '@/client/features/demo/demo-banner'
import { useAppConfig } from '@/client/api/app-config'
import { WorkspaceSharingMenu } from '@/client/features/collab'
import { PanelHeader } from '@/client/components/shared/panel-header'
import { toast } from '@/client/components/ui/toast'
import {
  useAppletChatMessage,
  useAppletChatAttachment
} from '@/client/features/chat/applet-chat-intents'
import { useChat } from '@/client/features/chat/use-chat'
import { usePinnedSession } from '@/client/features/chat/sessions/use-selected-session'
import {
  PendingViewScreen,
  type PendingViewHandle
} from '@/client/features/views/pending-view-screen'
import { ViewManager } from '@/client/features/views/view-manager'
import { getViewIcon, getViewLabel } from '@/client/features/views/view-presentation'
import { useViewActions } from '@/client/features/views/use-view-actions'
import { useViewDrafts } from '@/client/features/views/use-view-drafts'
import { useWorkspaceComposerState } from '@/client/features/chat/composer/use-workspace-composer-state'
import { resolveWorkspaceTheme } from '@/lib/themes'
import {
  attachmentKey,
  liveStore,
  hasRunningWorkspaceActivity,
  isSessionRunning,
  useLive
} from '@/client/features/chat/chat-store'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'
import { WorkspaceMenu } from '@/client/features/workspace/workspace-menu'
import { effectiveOpenTabs, tabAvailable } from '@/client/features/workspace/tab-resolution'
import { useWorkspaceNavigation } from '@/client/features/workspace/use-workspace-navigation'
import { useWorkspaceEvent } from '@/client/runtime/use-client-events'
import {
  type CreateWorkspaceTabItem,
  type WorkspaceTabItem,
  WorkspaceTabs
} from '@/client/features/workspace/workspace-tabs'
import { isDefaultWidget } from '@/lib/default-widgets'
import { draftSessionId } from '@/lib/session-drafts'
import type { CompiledView, PendingView, ViewInfo, WidgetInfo, WorkspaceTabId } from '@/lib/types'
import { viewIdFromTab, viewTabId } from '@/lib/workspace-tabs'

import { WorkspaceFrame, useWorkspaceFrame } from './workspace-frame'
import { WorkspacePane } from './workspace-pane'
import { UnavailablePage } from './unavailable-page'

const newWidgetAttachment = {
  source: 'overview:new-widget',
  label: 'New widget',
  icon: 'layout-grid-add',
  text: 'Create a new widget for this workspace’s overview.'
} as const

const Scratchpad = lazy(() =>
  import('@/client/features/scratchpad/scratchpad').then(module => ({
    default: module.Scratchpad
  }))
)

type WorkspaceContentProps = {
  widgets: WidgetInfo[]
  views: ViewInfo[]
}

type WidgetMode = 'idle' | 'customizing' | 'theming'

function tabItemFor(
  tab: WorkspaceTabId,
  views: ViewInfo[],
  closable: boolean,
  viewRunning: (sessionId: string) => boolean
): WorkspaceTabItem | null {
  if (tab === 'overview') {
    return {
      key: tab,
      Icon: IconLayout2,
      label: 'Overview',
      closable: false,
      reorderable: false
    }
  }
  if (tab === 'scratchpad') {
    return {
      key: tab,
      Icon: IconSketching,
      label: 'Scratchpad',
      closable
    }
  }
  const viewId = viewIdFromTab(tab)
  const view = viewId ? views.find(v => v.id === viewId) : null
  return view
    ? {
        key: tab,
        Icon: getViewIcon(view),
        label: getViewLabel(view),
        closable: closable || view.status !== 'compiled',
        loading:
          view.status !== 'compiled' && !!view.buildSessionId && viewRunning(view.buildSessionId),
        needsAttention:
          view.status === 'failed' ||
          (view.status === 'submitted' &&
            (!view.buildSessionId || !viewRunning(view.buildSessionId)))
      }
    : null
}

export function WorkspaceContent({ widgets, views: allViews }: WorkspaceContentProps) {
  const { demo, environment } = useAppConfig()
  const { layout, workspaceId, name, isRemote, harness } = useWorkspaceLayoutCtx()
  const agentless = isRemote && !harness
  const [preferences, savePreferences] = useWorkspaceUi()
  const [connecting, setConnecting] = useState(false)
  const connect = useChangeWorkspaceHarness(workspaceId)
  const closeAgentSetup = () => {
    savePreferences({ dismissedAgentSetup: true })
    setConnecting(false)
    connect.reset()
  }
  const promptForAgent = () => {
    toast.add({
      title: 'Connect an agent to use this action',
      type: 'info',
      actionProps: { children: 'Connect', onClick: () => setConnecting(true) }
    })
  }
  const theme = resolveWorkspaceTheme(layout.theme)
  const viewActions = useViewActions()
  const frame = useWorkspaceFrame(agentless)
  const { mode, canUseSplit, setMode } = frame
  const [widgetMode, setWidgetMode] = useState<WidgetMode>('idle')
  const [floatingChatOpen, setFloatingChatOpen] = useFloatingChatOpen()
  const [chatFocusRequest, setChatFocusRequest] = useState(0)
  const pendingViewRefs = useRef(new Map<string, PendingViewHandle>())
  const sessionActivity = useLive(state => state.activity)
  const views = allViews.filter((view): view is CompiledView => view.status === 'compiled')
  const pendingViews = agentless
    ? []
    : allViews.filter((view): view is PendingView => view.status !== 'compiled')
  const visibleViews = agentless ? views : allViews
  const hasRunningSession = hasRunningWorkspaceActivity(sessionActivity, workspaceId)
  const viewDrafts = useViewDrafts({
    workspaceId,
    pendingViews,
    onSave: (viewId, requirements) => viewActions.save(viewId, requirements)
  })

  const hasAppletWidgets = widgets.some(widget => !isDefaultWidget(widget.id))

  const revealChat = useCallback(() => {
    if (agentless) return
    setFloatingChatOpen(true)
    setChatFocusRequest(request => request + 1)
  }, [agentless, setFloatingChatOpen])

  // The tab address: URL in, active tab + applet params out, plus the persisted
  // tab state it keeps in sync. See useWorkspaceNavigation for the invariants.
  const {
    tabsState,
    activeTab,
    appletParams,
    navigateToTab,
    setTabs,
    isUnavailable,
    onNavigationClick
  } = useWorkspaceNavigation({
    views: visibleViews,
    onOpenChat: revealChat
  })

  // Chat comes after navigation, and takes the address: every message carries
  // where the user is (active tab, and the params the view is rendering with)
  // in its `<moi-context>` envelope.
  const {
    view,
    forkedFromSessionId,
    chatLoaded,
    previewTurn,
    sessionId,
    composerSessionId,
    processing,
    error,
    loadError,
    retryLoad,
    send,
    stop,
    selectSession,
    dismissError
  } = useChat({ activeTab, appletParams }, !agentless)
  const { pinnedSessionId } = usePinnedSession()
  const { composerBanner, viewDraftComposerBanner, agentAvailability } = useWorkspaceComposerState(
    workspaceId,
    {
      enabled: !agentless,
      chatError: error,
      onDismissChatError: dismissError,
      chatLoadError: loadError,
      onRetryChatLoad: retryLoad
    }
  )

  const openTabIds = effectiveOpenTabs(tabsState, visibleViews)
  const openSet = new Set(tabsState.open)

  const canCloseTabs = openTabIds.length > 1
  const tabItems = openTabIds
    .map(tab =>
      tabItemFor(tab, visibleViews, canCloseTabs, sessionId =>
        isSessionRunning(sessionActivity, workspaceId, sessionId)
      )
    )
    .filter((tab): tab is WorkspaceTabItem => Boolean(tab))
  const activeViewId = viewIdFromTab(activeTab)
  const activeView = activeViewId ? views.find(v => v.id === activeViewId) : undefined
  const activePendingView = activeViewId
    ? pendingViews.find(pendingView => pendingView.id === activeViewId)
    : undefined
  const activeDraftView =
    !pinnedSessionId &&
    sessionId === null &&
    activePendingView?.status === 'draft' &&
    (!activePendingView.buildSessionId ||
      !isSessionRunning(sessionActivity, workspaceId, activePendingView.buildSessionId))
      ? activePendingView
      : undefined
  const activeDraftViewId = activeDraftView?.id
  const startupPending = !pinnedSessionId && activePendingView?.status === 'starting'
  const visibleChatLoaded = chatLoaded && !startupPending
  const canAnnotate =
    !agentless &&
    widgetMode === 'idle' &&
    ((activeTab === 'overview' && hasAppletWidgets) || activeView !== undefined)
  const {
    controls: annotationControls,
    docked: dockedAnnotation,
    layerProps: annotationLayerProps,
    popup: popupAnnotation,
    targetRef: annotationTargetRef
  } = useChatAnnotation({
    workspaceId,
    sessionId: composerSessionId,
    activeTab,
    mode,
    available: canAnnotate,
    closePopup: () => setFloatingChatOpen(false),
    openPopup: () => setFloatingChatOpen(true)
  })

  useEffect(() => {
    if (!activeDraftViewId) return
    if (mode === 'fullscreen') setFloatingChatOpen(true)
    setChatFocusRequest(request => request + 1)
  }, [activeDraftViewId, mode, setFloatingChatOpen])

  const openTab = navigateToTab

  const createView = () => {
    // A pending view has no chat until its first submission.
    void viewActions.create().then(pendingView => openTab(viewTabId(pendingView.id)))
  }

  useWorkspaceEvent(workspaceId, event => {
    if (event.type === 'view:deleted' && activeTab === viewTabId(event.name)) {
      openTab('overview')
    }
  })

  const deletePendingView = async (pendingView: PendingView) => {
    const sketch = pendingViewRefs.current.get(pendingView.id)
    try {
      await viewActions.discard(pendingView.id)
    } catch (error) {
      toast.add({
        title: error instanceof Error ? error.message : 'Couldn’t discard view',
        type: 'error'
      })
      return false
    }
    await sketch?.resetSketch()
    viewDrafts.clear(pendingView.id)
    return true
  }

  const closeTab = (tab: WorkspaceTabId) => {
    if (tab === 'overview') return
    const viewId = viewIdFromTab(tab)
    const pendingView = viewId ? pendingViews.find(candidate => candidate.id === viewId) : undefined
    if ((!canCloseTabs && !pendingView) || !openSet.has(tab)) return
    let open = tabsState.open.filter(t => t !== tab)
    if (open.length === 0) open = ['overview']
    // The neighbor that takes over when the tab on screen closes.
    const visibleIndex = openTabIds.indexOf(tab)
    const nextTab =
      openTabIds[visibleIndex + 1] ??
      openTabIds[visibleIndex - 1] ??
      open.find(t => tabAvailable(t, visibleViews)) ??
      'overview'
    const active =
      tabsState.active === tab || !open.includes(tabsState.active) ? nextTab : tabsState.active
    // Persist the open set BEFORE navigating so the sync effect (which reads
    // tabsStateRef) can't resurrect the closed tab.
    setTabs({ open, active })
    if (activeTab === tab) navigateToTab(nextTab)
    if (pendingView?.status === 'draft') void deletePendingView(pendingView)
  }

  const discardPendingView = async (pendingView: PendingView) => {
    if (!(await deletePendingView(pendingView))) return

    const tab = viewTabId(pendingView.id)
    if (!openSet.has(tab)) return
    let open = tabsState.open.filter(item => item !== tab)
    if (open.length === 0) open = ['overview']
    const nextTab = open.find(item => tabAvailable(item, visibleViews)) ?? 'overview'
    const active = tabsState.active === tab ? nextTab : tabsState.active
    setTabs({ open, active })
    if (activeTab === tab) navigateToTab(nextTab, { replace: true })
  }

  const reorderTabs = (open: WorkspaceTabId[]) => {
    setTabs({ open, active: tabsState.active })
  }

  const openChat = () => {
    if (mode === 'fullscreen') {
      setFloatingChatOpen(true)
      if (floatingChatOpen) {
        setChatFocusRequest(request => request + 1)
      }
      return
    }
    setChatFocusRequest(request => request + 1)
  }

  // Chat messages fired from applet UI. `openChat` is the reveal: on a view tab
  // in full-screen mode the chat is a closed popover, and a run the user can't
  // see is worse than a panel that opens itself.
  const onAgentRequired = agentless ? promptForAgent : undefined
  useAppletChatMessage({
    sessionId,
    send,
    revealChat: openChat,
    agentAvailability,
    onAgentRequired
  })
  useAppletChatAttachment(composerSessionId, openChat, onAgentRequired)

  const onCreateView = agentless ? undefined : createView
  const onCreateWidget = () => {
    selectSession(null)
    const targetSession = pinnedSessionId ?? draftSessionId('overview')
    const attachments = liveStore.getState().attachments[attachmentKey(workspaceId, targetSession)]
    if (!attachments?.some(item => item.source === newWidgetAttachment.source)) {
      stageTextAttachment({ workspaceId, sessionId: targetSession }, newWidgetAttachment)
    }
    openChat()
  }

  function editWidget(id: string) {
    const label = labelFromSlug(id)
    stageTextAttachment(
      { workspaceId, sessionId: composerSessionId },
      { label, source: `widget:${id}`, text: `Selected Overview widget: widgets/${id}` }
    )
    openChat()
  }

  const createItems: CreateWorkspaceTabItem[] = [
    ...(!openSet.has('scratchpad')
      ? ([
          {
            key: 'scratchpad',
            Icon: IconSketching,
            label: 'Scratchpad',
            onClick: () => openTab('scratchpad')
          }
        ] satisfies CreateWorkspaceTabItem[])
      : []),
    ...visibleViews
      .map(view => ({ view, tab: viewTabId(view.id) }))
      .filter(({ tab }) => !openSet.has(tab))
      .map(
        ({ view, tab }): CreateWorkspaceTabItem => ({
          key: tab,
          Icon: getViewIcon(view),
          label: getViewLabel(view),
          onClick: () => openTab(tab)
        })
      ),
    ...(onCreateView
      ? [
          {
            key: 'create-view',
            Icon: IconBrowserPlus,
            label: 'New view',
            onClick: onCreateView
          }
        ]
      : [])
  ]

  const removeViewDrawing = useCallback(() => {
    if (activeDraftView) {
      void pendingViewRefs.current.get(activeDraftView.id)?.resetSketch()
    }
  }, [activeDraftView])
  const sendChat = async (text: string, options?: Parameters<typeof send>[1]) => {
    if (activePendingView?.status === 'draft') {
      await pendingViewRefs.current.get(activePendingView.id)?.prepareSketchForSend()
      await viewActions.submit(activePendingView, text)
      // Submit clears the sent attachment. Keep the canvas until the built view replaces it.
      viewDrafts.clear(activePendingView.id)
    } else await send(text, options)
  }

  const viewChatDraft = activeDraftView
    ? {
        sessionId: draftSessionId(viewTabId(activeDraftView.id)),
        onRemoveDrawing: removeViewDrawing
      }
    : undefined

  const chatPanelProps = {
    agent: theme.agent,
    focusRequest: chatFocusRequest,
    chatLoaded: visibleChatLoaded,
    view,
    forkedFromSessionId,
    previewTurn,
    sessionId,
    processing,
    composerBanner: activeDraftView ? viewDraftComposerBanner : composerBanner,
    agentAvailability,
    send: sendChat,
    stop,
    viewDraft: viewChatDraft
  }

  function showPopup(open: boolean) {
    setFloatingChatOpen(open)
    setMode('fullscreen')
  }

  const dockedChat = (
    <ChatPanel
      {...chatPanelProps}
      active={mode === 'split'}
      onToggleDock={() => showPopup(true)}
      onClose={() => showPopup(false)}
      annotation={dockedAnnotation}
      docked
    />
  )

  const workspacePanel = (
    <WorkspacePane mode={mode}>
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={annotationTargetRef}
          inert={annotationControls.active || undefined}
          aria-hidden={annotationControls.active || undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background transition-colors duration-100 ease-out motion-reduce:transition-none"
        >
          {isUnavailable ? (
            <UnavailablePage onOpenOverview={() => openTab('overview')} />
          ) : activeTab === 'overview' ? (
            <Overview
              customizing={widgetMode === 'customizing'}
              theming={widgetMode === 'theming'}
              onThemingChange={theming => setWidgetMode(theming ? 'theming' : 'idle')}
              onCustomizingChange={customizing =>
                setWidgetMode(customizing ? 'customizing' : 'idle')
              }
              widgets={widgets}
              views={visibleViews}
              onOpenView={viewId => openTab(viewTabId(viewId))}
              onCreateView={onCreateView}
              onEditWidget={agentless ? undefined : editWidget}
              onCreateWidget={agentless ? undefined : onCreateWidget}
            />
          ) : activeTab === 'scratchpad' ? (
            <Suspense fallback={null}>
              <Scratchpad />
            </Suspense>
          ) : null}

          {pendingViews.map(pendingView => (
            <PendingViewScreen
              key={pendingView.id}
              ref={handle => {
                if (handle) pendingViewRefs.current.set(pendingView.id, handle)
                else pendingViewRefs.current.delete(pendingView.id)
              }}
              active={!isUnavailable && activePendingView?.id === pendingView.id}
              pendingView={pendingView}
              running={
                !!pendingView.buildSessionId &&
                isSessionRunning(sessionActivity, workspaceId, pendingView.buildSessionId)
              }
              sketchSessionId={
                pendingView.status === 'draft'
                  ? (pinnedSessionId ?? draftSessionId(viewTabId(pendingView.id)))
                  : undefined
              }
              chatDocked={mode === 'split'}
              chatOpen={mode === 'split' || floatingChatOpen}
              workspaceId={workspaceId}
              onEditingStart={() => {
                if (mode === 'fullscreen') setFloatingChatOpen(false)
              }}
              onContinueInChat={openChat}
              onOpenChat={() => openChat()}
              onDiscard={() => discardPendingView(pendingView)}
            />
          ))}

          {/* Views are not part of the chain above: ViewManager keeps them
                mounted across tab switches (and collapses to nothing while
                another tab is on screen), which is what makes a switch back
                instant. */}
          <ViewManager
            views={views}
            activeViewId={isUnavailable ? null : (activeView?.id ?? null)}
            params={appletParams}
          />
        </div>

        <DrawingLayer {...annotationLayerProps}>
          <DrawingToolbar
            controls={annotationControls}
            title="Draw annotation"
            busy={annotationControls.finishing}
            onComplete={() => void annotationControls.finish()}
          />
        </DrawingLayer>

        <AnimatePresence>
          {widgetMode === 'theming' && <ThemePanel onClose={() => setWidgetMode('idle')} />}
        </AnimatePresence>
      </div>

      <PanelHeader>
        <div className="relative flex min-w-0 flex-1 items-center gap-4">
          <WorkspaceMenu onOpenTheme={() => setWidgetMode('theming')} />
          <WorkspaceTabs
            tabs={tabItems}
            active={activeTab}
            createItems={createItems}
            onSelect={openTab}
            onClose={closeTab}
            onReorder={reorderTabs}
          />
        </div>
        {agentless && (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => setConnecting(true)}
          >
            Connect an agent
          </Button>
        )}
        {demo ? (
          <DemoBanner />
        ) : (
          environment === 'cloud' && (
            <WorkspaceSharingMenu
              workspaceName={name?.trim() || undefined}
              workspaceId={workspaceId}
              describeTab={tab => tabItemFor(tab, visibleViews, false, () => false)}
              onOpenTab={openTab}
            />
          )
        )}
      </PanelHeader>
    </WorkspacePane>
  )

  return (
    <WorkspaceFrame
      frame={frame}
      workspace={workspacePanel}
      chat={agentless ? undefined : dockedChat}
      onClick={onNavigationClick}
    >
      {agentless && (connecting || !preferences.dismissedAgentSetup) && (
        <AddWorkspaceDialog
          workspaceName={name ?? 'this workspace'}
          connecting={connecting}
          isPending={connect.isPending}
          errorMessage={connect.error?.message}
          onSubmit={agent => connect.mutate(agent, { onSuccess: closeAgentSetup })}
          onSkip={connecting ? undefined : closeAgentSetup}
          onClose={closeAgentSetup}
        />
      )}
      {!agentless && mode === 'fullscreen' && (
        <ChatPopup
          agent={theme.agent}
          loading={hasRunningSession}
          open={floatingChatOpen}
          onOpenChange={setFloatingChatOpen}
          onOpenChangeComplete={open => {
            if (open) {
              setChatFocusRequest(request => request + 1)
            }
          }}
        >
          {onClose => (
            <ChatPanel
              {...chatPanelProps}
              active={floatingChatOpen}
              onToggleDock={
                canUseSplit
                  ? () => {
                      setFloatingChatOpen(false)
                      setMode('split')
                    }
                  : undefined
              }
              onClose={onClose}
              annotation={popupAnnotation}
            />
          )}
        </ChatPopup>
      )}
    </WorkspaceFrame>
  )
}
