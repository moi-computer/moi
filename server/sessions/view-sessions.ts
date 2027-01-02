import { sendWorkspaceMessage } from './send-message'
import { resolveChatSettings } from '@/lib/chat-settings'
import { IDENTITY_ICON_IDS } from '@/lib/identity-icons'
import { viewBuildDirectives } from '@/lib/view-build-directives'
import { viewTabId } from '@/lib/workspace-tabs'
import type { PendingView, WorkspaceEntry, WorkspaceState, WorkspaceTabId } from '@/lib/types'
import { harnessFor } from '../harness/registry'
import type { SendMessageInput } from '../harness/types'
import { ForkUnsupportedError, inheritedHistoryBoundary } from '../harness/fork'
import { readWorkspaceState, updateWorkspaceState } from '../workspace-state'
import { resolveRenamedSession, selectSessionForTab } from './selected'
import { setSessionTab, updateSessionEntry } from './store'
import { addPendingView, listPendingViews, patchPendingView, startViewBuild } from './pending-views'

export class ViewStartupError extends Error {
  constructor(
    error: unknown,
    public sessionId?: string,
    public viewId?: string
  ) {
    super(error instanceof Error ? error.message : 'Couldn’t start view chat')
  }
}
type BuildSendOptions = Pick<
  SendMessageInput,
  'attachments' | 'optimisticId' | 'model' | 'effort' | 'speedMode' | 'stream'
>
type SubmitViewInput = BuildSendOptions & { requirements: string; sessionId?: string }

function attachViewSession(
  state: WorkspaceState,
  workspaceId: string,
  sessionId: string,
  tab: WorkspaceTabId
) {
  setSessionTab(state, sessionId, tab)
  selectSessionForTab(state, workspaceId, sessionId, tab)
}

// The caller continues its own turn and keeps its original tab.
async function createInPlaceView(ws: WorkspaceEntry, requirements: string, sessionId?: string) {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, {
      requirements,
      status: 'submitted',
      buildSessionId: sessionId,
      openTab: true
    })
  )
  return {
    viewId: view.id,
    mode: 'in-place' as const,
    buildInstructions: viewBuildDirectives(view.id, IDENTITY_ICON_IDS)
  }
}

async function sendBuild(
  ws: WorkspaceEntry,
  view: PendingView,
  sessionId: string,
  isNew: boolean,
  options: BuildSendOptions
) {
  await sendWorkspaceMessage(ws, {
    ...options,
    workspaceId: ws.id,
    workspacePath: ws.path,
    agentId: ws.agentId,
    sessionId,
    isNew,
    viewBuildId: view.id,
    content: view.requirements
  })
  await patchPendingView(ws, view.id, { status: 'submitted' }, 'starting')
}
async function failStartup(
  ws: WorkspaceEntry,
  error: unknown,
  sessionId?: string,
  view?: PendingView
): Promise<never> {
  if (view)
    await patchPendingView(
      ws,
      view.id,
      {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Couldn’t start view chat'
      },
      'starting'
    )
  throw new ViewStartupError(
    error,
    sessionId ? resolveRenamedSession(ws.id, sessionId) : undefined,
    view?.id
  )
}

export async function submitView(ws: WorkspaceEntry, viewId: string, input: SubmitViewInput) {
  const tabId = viewTabId(viewId)
  // The build, the chat's tab and the tab's selection start in one write. A
  // pinned chat takes the build and keeps its own tab.
  const { view, sessionId, pinned } = await updateWorkspaceState(ws, state => {
    const pinned = state.pinnedSessionId
    const sessionId = pinned ?? input.sessionId ?? crypto.randomUUID()
    const view = startViewBuild(
      state,
      viewId,
      input.requirements,
      sessionId,
      !!input.attachments?.length
    )
    if (!pinned) attachViewSession(state, ws.id, sessionId, tabId)
    return { view, sessionId, pinned }
  })
  try {
    await sendBuild(ws, view, sessionId, !pinned, input)
  } catch (error) {
    return failStartup(ws, error, sessionId, view)
  }
  return { viewId, sessionId: resolveRenamedSession(ws.id, sessionId) }
}
export async function createViewFromSession(
  ws: WorkspaceEntry,
  fromSessionId: string | undefined,
  requirements: string
) {
  requirements = requirements.trim()
  if (!requirements) throw new Error('View requirements are required')
  if (fromSessionId === undefined) return createInPlaceView(ws, requirements)
  if (!fromSessionId) throw new Error('Session id cannot be empty')
  if (!ws.harness) throw new Error('Source chat not found')
  fromSessionId = resolveRenamedSession(ws.id, fromSessionId)
  const harness = harnessFor(ws)
  if (
    !harness
      .activeSessions()
      .some(session => session.workspaceId === ws.id && session.sessionId === fromSessionId) &&
    !(await harness.listSessions(ws)).some(session => session.sessionId === fromSessionId)
  )
    throw new Error('Source chat not found')

  const { pinnedSessionId, chatSettings } = await readWorkspaceState(ws)
  if (fromSessionId === pinnedSessionId) return createInPlaceView(ws, requirements, fromSessionId)

  let sessionId: string | undefined
  let view: PendingView | undefined
  try {
    const models = await harness.listModels(ws).catch(() => [])
    const options = resolveChatSettings({ harness: harness.id, models }, chatSettings)
    try {
      sessionId = await harness.forkSession?.(ws, fromSessionId, options)
    } catch (error) {
      if (!(error instanceof ForkUnsupportedError)) throw error
    }
    const isNew = !sessionId
    sessionId ??= crypto.randomUUID()
    let boundary: ReturnType<typeof inheritedHistoryBoundary> | undefined
    if (!isNew) {
      await updateSessionEntry(ws, sessionId, { fork: { fromSessionId } })
      // The fork API returns only a child ID. A failed history read leaves the
      // child usable and its full transcript visible.
      const history = await harness.sessionEvents(ws, sessionId).catch(() => undefined)
      if (history) boundary = inheritedHistoryBoundary(history)
    }
    const childId = sessionId
    view = await updateWorkspaceState(ws, state => {
      const fork = state.sessions[childId]?.fork
      if (fork && boundary) Object.assign(fork, boundary)
      const pending = addPendingView(state, {
        requirements,
        status: 'starting',
        buildSessionId: childId,
        openTab: true
      })
      attachViewSession(state, ws.id, childId, viewTabId(pending.id))
      return pending
    })
    await sendBuild(ws, view, sessionId, isNew, options)
    return {
      viewId: view.id,
      mode: 'handoff' as const,
      sessionId: resolveRenamedSession(ws.id, sessionId)
    }
  } catch (error) {
    return failStartup(ws, error, sessionId, view)
  }
}
export async function failInterruptedViewStarts(ws: WorkspaceEntry) {
  for (const view of await listPendingViews(ws)) {
    if (view.status === 'starting')
      await patchPendingView(
        ws,
        view.id,
        {
          status: 'failed',
          error:
            'View chat startup was interrupted. Check the chat before continuing; it has not been retried.'
        },
        'starting'
      )
  }
}
