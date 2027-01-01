import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { IconBrowserPlus, IconChevronLeft, IconLayout2, IconSketching } from '@tabler/icons-react'
import { Link } from 'wouter'

import { homePath, useAppConfig } from '@/client/api/app-config'
import { PanelHeader } from '@/client/components/shared/panel-header'
import { buttonVariants } from '@/client/components/ui/button'
import { toast } from '@/client/components/ui/toast'
import {
  useAppletChatMessage,
  useAppletChatAttachment
} from '@/client/features/chat/applet-chat-intents'
import { ChatPanel } from '@/client/features/chat/chat-panel'
import { ChatDrawer, ChatPopup } from '@/client/features/chat/chat-popup'
import {
  attachmentKey,
  liveStore,
  hasRunningWorkspaceActivity,
  isSessionRunning,
  useLive
} from '@/client/features/chat/chat-store'
import { stageTextAttachment } from '@/client/features/chat/composer/attachments/draft-attachments'
import { useWorkspaceComposerState } from '@/client/features/chat/composer/use-workspace-composer-state'
import { usePinnedSession } from '@/client/features/chat/sessions/use-selected-session'
import { useChat } from '@/client/features/chat/use-chat'
import { WorkspaceSharingMenu } from '@/client/features/collab'
import { DemoBanner } from '@/client/features/demo/demo-banner'
import { DrawingLayer } from '@/client/features/drawings/drawing-layer'
import { DrawingToolbar } from '@/client/features/drawings/drawing-toolbar'
import { useChatAnnotation } from '@/client/features/drawings/use-chat-annotation'
import type { WidgetsQuery } from '@/client/features/overview/api'
import { Overview } from '@/client/features/overview/overview'
import { useGridReconcile } from '@/client/features/overview/use-grid-reconcile'
import {
  PendingViewScreen,
  type PendingViewHandle
} from '@/client/features/views/pending-view-screen'
import { useViewActions } from '@/client/features/views/use-view-actions'
import { useViewDrafts } from '@/client/features/views/use-view-drafts'
import { ViewManager } from '@/client/features/views/view-manager'
import { getViewIcon, getViewLabel } from '@/client/features/views/view-presentation'
import { useLatestRef } from '@/client/lib/use-latest-ref'
import { useMobile } from '@/client/lib/use-mobile'
import { useWorkspaceEvent } from '@/client/runtime/use-client-events'
import { isDefaultWidget } from '@/lib/default-widgets'
import { draftSessionId } from '@/lib/session-drafts'
import { labelFromSlug } from '@/lib/slug'
import { resolveWorkspaceTheme } from '@/lib/themes'
import type { CompiledView, PendingView, ViewInfo, WorkspaceTabId } from '@/lib/types'
import { viewIdFromTab, viewTabId } from '@/lib/workspace-tabs'

import { ConnectHarnessButton } from './setup/connect-harness-button'
import { useWorkspaceHarnessSetup } from './setup/use-workspace-harness-setup'
import type { WorkspaceHarnessState } from './setup/use-workspace-readiness'
import { WorkspaceHarnessSetup } from './setup/workspace-harness-setup'
import { effectiveOpenTabs, tabAvailable } from './tab-resolution'
import { ThemePanel } from './theme-panel'
import { UnavailablePage } from './unavailable-page'
import { useWorkspaceNavigation } from './use-workspace-navigation'
import { WorkspaceLoadingState } from './workspace-fallback-screen'
import { WorkspaceFrame, useWorkspaceFrame } from './workspace-frame'
import { useWorkspaceLayoutCtx } from './workspace-layout-context'
import { WorkspaceMenu } from './workspace-menu'
import { WorkspacePane } from './workspace-pane'
import { useFloatingChatOpen } from './workspace-preferences'
import { type CreateWorkspaceTabItem, type WorkspaceTabItem, WorkspaceTabs } from './workspace-tabs'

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
  harnessState: WorkspaceHarnessState
  widgets: WidgetsQuery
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

export function WorkspaceContent({
  harnessState,
  widgets,
  views: allViews
}: WorkspaceContentProps) {
  const { demo, environment } = useAppConfig()
  const { layout, setLayout, workspaceId, name } = useWorkspaceLayoutCtx()
  useGridReconcile(workspaceId, widgets.hasData ? widgets.data : undefined, layout, setLayout)
  const theme = resolveWorkspaceTheme(layout.theme)
  const viewActions = useViewActions()
  const hasAppletWidgets = widgets.data.some(widget => !isDefaultWidget(widget.id))
  const isEmpty = widgets.hasData && !hasAppletWidgets && allViews.length === 0
  const { setup, setupPending, requireHarness } = useWorkspaceHarnessSetup({
    harnessState,
    isEmpty
  })
  const chatEnabled = harnessState === 'ready'
  const mobile = useMobile()
  const frame = useWorkspaceFrame(!chatEnabled)
  const { mode, canUseSplit, setMode } = frame
  const [widgetMode, setWidgetMode] = useState<WidgetMode>('idle')
  const [floatingChatOpen, setFloatingChatOpen] = useFloatingChatOpen()
  const [chatFocusRequest, setChatFocusRequest] = useState(0)
  const pendingViewRefs = useRef(new Map<string, PendingViewHandle>())
  const sessionActivity = useLive(state => state.activity)
  const views = useMemo(
    () => allViews.filter((view): view is CompiledView => view.status === 'compiled'),
    [allViews]
  )
  const pendingViews = useMemo(
    () => allViews.filter((view): view is PendingView => view.status !== 'compiled'),
    [allViews]
  )
  const hasRunningSession = hasRunningWorkspaceActivity(sessionActivity, workspaceId)
  const viewDrafts = useViewDrafts({
    workspaceId,
    pendingViews,
    onSave: (viewId, requirements) => viewActions.save(viewId, requirements)
  })

  const revealChat = useCallback(() => {
    setFloatingChatOpen(true)
    setChatFocusRequest(request => request + 1)
  }, [setFloatingChatOpen])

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
    views: allViews,
    requireHarness,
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
  } = useChat({ activeTab, appletParams }, chatEnabled)
  const { pinnedSessionId } = usePinnedSession()
  const { composerBanner, viewDraftComposerBanner, agentAvailability } = useWorkspaceComposerState(
    workspaceId,
    {
      chatError: error,
      onDismissChatError: dismissError,
      chatLoadError: loadError,
      onRetryChatLoad: retryLoad
    }
  )

  const openTabIds = effectiveOpenTabs(tabsState, allViews)
  const openSet = new Set(tabsState.open)

  const canCloseTabs = openTabIds.length > 1
  const tabItems = openTabIds
    .map(tab =>
      tabItemFor(tab, allViews, canCloseTabs, sessionId =>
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
    available: chatEnabled && canAnnotate,
    closePopup: () => setFloatingChatOpen(false),
    openPopup: () => setFloatingChatOpen(true)
  })

  useEffect(() => {
    if (!chatEnabled || !activeDraftViewId) return
    if (mode === 'fullscreen') setFloatingChatOpen(true)
    // oxlint-disable-next-line react/set-state-in-effect -- Opening a draft view moves focus to the chat.
    setChatFocusRequest(request => request + 1)
  }, [chatEnabled, activeDraftViewId, mode, setFloatingChatOpen])

  const createView = () => {
    if (!requireHarness()) return
    // A pending view has no chat until its first submission.
    void viewActions.create().then(pendingView => navigateToTab(viewTabId(pendingView.id)))
  }

  useWorkspaceEvent(workspaceId, event => {
    if (event.type === 'view:deleted' && activeTab === viewTabId(event.name)) {
      navigateToTab('overview')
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
      open.find(t => tabAvailable(t, allViews)) ??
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
    const nextTab = open.find(item => tabAvailable(item, allViews)) ?? 'overview'
    const active = tabsState.active === tab ? nextTab : tabsState.active
    setTabs({ open, active })
    if (activeTab === tab) navigateToTab(nextTab, { replace: true })
  }

  const reorderTabs = (open: WorkspaceTabId[]) => {
    setTabs({ open, active: tabsState.active })
  }

  const openChat = () => {
    if (!requireHarness()) return false
    if (mode === 'fullscreen' && !floatingChatOpen) setFloatingChatOpen(true)
    else setChatFocusRequest(request => request + 1)
    return true
  }

  // Chat messages fired from applet UI. `openChat` is the reveal: on a view tab
  // in full-screen mode the chat is a closed popover, and a run the user can't
  // see is worse than a panel that opens itself.
  useAppletChatMessage({ sessionId, send, revealChat: openChat, agentAvailability })
  useAppletChatAttachment(composerSessionId, openChat)

  const onCreateWidget = () => {
    if (!openChat()) return
    selectSession(null)
    const targetSession = pinnedSessionId ?? draftSessionId('overview')
    const attachments = liveStore.getState().attachments[attachmentKey(workspaceId, targetSession)]
    if (!attachments?.some(item => item.source === newWidgetAttachment.source)) {
      stageTextAttachment({ workspaceId, sessionId: targetSession }, newWidgetAttachment)
    }
  }

  function editWidget(id: string) {
    if (!openChat()) return
    const label = labelFromSlug(id)
    stageTextAttachment(
      { workspaceId, sessionId: composerSessionId },
      { label, source: `widget:${id}`, text: `Selected Overview widget: widgets/${id}` }
    )
  }

  const overviewActionsRef = useLatestRef({ createView, navigateToTab, editWidget, onCreateWidget })
  const overview = useMemo(
    () => (
      <Overview
        customizing={widgetMode === 'customizing'}
        theming={widgetMode === 'theming'}
        onThemingChange={theming => setWidgetMode(theming ? 'theming' : 'idle')}
        onCustomizingChange={customizing => setWidgetMode(customizing ? 'customizing' : 'idle')}
        widgets={widgets}
        views={allViews}
        onOpenView={id => overviewActionsRef.current.navigateToTab(viewTabId(id))}
        onCreateView={() => overviewActionsRef.current.createView()}
        onEditWidget={id => overviewActionsRef.current.editWidget(id)}
        onCreateWidget={() => overviewActionsRef.current.onCreateWidget()}
      />
    ),
    [widgetMode, widgets, allViews, overviewActionsRef]
  )

  const createItems: CreateWorkspaceTabItem[] = []
  if (!openSet.has('scratchpad')) {
    createItems.push({
      key: 'scratchpad',
      Icon: IconSketching,
      label: 'Scratchpad',
      onClick: () => navigateToTab('scratchpad')
    })
  }
  for (const view of allViews) {
    const tab = viewTabId(view.id)
    if (openSet.has(tab)) continue
    createItems.push({
      key: tab,
      Icon: getViewIcon(view),
      label: getViewLabel(view),
      onClick: () => navigateToTab(tab)
    })
  }
  createItems.push({
    key: 'create-view',
    Icon: IconBrowserPlus,
    label: 'New view',
    onClick: createView
  })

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

  function showFloatingChat(open: boolean) {
    setFloatingChatOpen(open)
    setMode('fullscreen')
  }

  function dockChat() {
    setFloatingChatOpen(false)
    setMode('split')
  }

  const dockedChat = chatEnabled && (
    <ChatPanel
      {...chatPanelProps}
      active={mode === 'split'}
      onToggleDock={() => showFloatingChat(true)}
      onClose={() => showFloatingChat(false)}
      annotation={dockedAnnotation}
      docked
    />
  )

  const floatingChat = chatEnabled && mode === 'fullscreen' && (
    <ChatPanel
      {...chatPanelProps}
      active={floatingChatOpen}
      onToggleDock={canUseSplit ? dockChat : undefined}
      onClose={() => setFloatingChatOpen(false)}
      annotation={popupAnnotation}
    />
  )

  const workspacePanel = (
    <WorkspacePane mode={mode} className={floatingChat ? 'not-sm:rounded-b-xl' : undefined}>
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={annotationTargetRef}
          inert={annotationControls.active || undefined}
          aria-hidden={annotationControls.active || undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background transition-colors duration-100 ease-out motion-reduce:transition-none"
        >
          {isUnavailable ? (
            <UnavailablePage onOpenOverview={() => navigateToTab('overview')} />
          ) : activeTab === 'overview' ? (
            overview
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
              chatOpen={chatEnabled && (mode === 'split' || floatingChatOpen)}
              workspaceId={workspaceId}
              onEditingStart={() => {
                if (mode === 'fullscreen') setFloatingChatOpen(false)
              }}
              onOpenChat={openChat}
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
        <div className="relative flex min-w-0 flex-1 items-center gap-4 not-sm:gap-1">
          {mobile ? (
            <Link
              href={homePath()}
              aria-label="Home"
              className={buttonVariants({
                variant: 'ghost',
                size: 'icon-sm',
                className: 'text-muted-foreground'
              })}
            >
              <IconChevronLeft stroke={1.75} />
            </Link>
          ) : (
            <WorkspaceMenu onOpenTheme={() => setWidgetMode('theming')} />
          )}
          <WorkspaceTabs
            tabs={tabItems}
            active={activeTab}
            createItems={createItems}
            onSelect={navigateToTab}
            onClose={closeTab}
            onReorder={reorderTabs}
          />
        </div>
        {demo ? (
          <DemoBanner />
        ) : (
          environment === 'cloud' && (
            <WorkspaceSharingMenu
              workspaceName={name?.trim() || undefined}
              workspaceId={workspaceId}
              describeTab={tab => tabItemFor(tab, allViews, false, () => false)}
              onOpenTab={navigateToTab}
            />
          )
        )}
        {!chatEnabled && <ConnectHarnessButton onClick={requireHarness} />}
      </PanelHeader>
    </WorkspacePane>
  )

  return (
    <WorkspaceFrame
      frame={frame}
      workspace={setupPending ? <WorkspaceLoadingState /> : workspacePanel}
      inert={!!setup}
      chat={dockedChat}
      onClick={onNavigationClick}
    >
      {setup && <WorkspaceHarnessSetup {...setup} />}
      {floatingChat &&
        (mobile ? (
          <ChatDrawer open={floatingChatOpen} onOpenChange={setFloatingChatOpen}>
            {floatingChat}
          </ChatDrawer>
        ) : (
          <ChatPopup
            agent={theme.agent}
            loading={hasRunningSession}
            open={floatingChatOpen}
            onOpenChange={setFloatingChatOpen}
            onOpenChangeComplete={open => {
              if (open) setChatFocusRequest(request => request + 1)
            }}
          >
            {floatingChat}
          </ChatPopup>
        ))}
    </WorkspaceFrame>
  )
}
