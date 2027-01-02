import { strict as assert } from 'node:assert'
import { sendWorkspaceMessage } from './send-message'
import { harnessStore } from '../harness/auth'
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import {
  DEFAULT_WORKSPACE_STATE_ROOT,
  readWorkspaceState,
  setWorkspaceStateRoot,
  updateWorkspaceState
} from '../workspace-state'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatSettings, WorkspaceEntry, WorkspaceTabId } from '@/lib/types'
import { renderMoiContext } from '@/lib/moi-context'
import { allHarnesses, harnessFor } from '../harness/registry'
import type { SendMessageInput } from '../harness/types'
import { ForkUnsupportedError } from '../harness/fork'
import { createViewFromSession, submitView, failInterruptedViewStarts } from './view-sessions'
import {
  addPendingView,
  getPendingView,
  listPendingViews,
  updatePendingView,
  completeViewBuild,
  patchPendingView
} from './pending-views'
import { getSessionEntry, updateSessionEntry } from './store'
import {
  forgetSessionRenames,
  getPinnedSession,
  pinSession,
  saveSelectedSession,
  unpinSession
} from './selected'
import { renameSessionReferences } from './lifecycle'
import { saveChatSettings } from '../workspace-state/chat-settings'
import { publishEvent } from '../events'
import { deleteView } from '../applets/views'
import { getClientFrameLog } from '../harness/debug'
const harness = harnessFor('codex')
const original = {
  forkSession: harness.forkSession,
  sendMessage: harness.sendMessage,
  listModels: harness.listModels,
  listSessions: harness.listSessions,
  sessionEvents: harness.sessionEvents,
  activeSessions: harness.activeSessions,
  interrupt: harness.interrupt,
  archiveSession: harness.archiveSession
}
let dir: string
let ws: WorkspaceEntry
let sent: SendMessageInput[]
let forks: number
let archived: string[]
let stopped: string[]
const selectedIn = async (tabId: WorkspaceTabId = 'overview') =>
  (await readWorkspaceState(ws)).selected[tabId]
let readiness: ReturnType<typeof spyOn<typeof harnessStore, 'getAvailability'>>
beforeEach(async () => {
  readiness = spyOn(harnessStore, 'getAvailability').mockResolvedValue({ status: 'available' })
  dir = await mkdtemp(join(tmpdir(), 'moi-view-sessions-'))
  ws = { id: 'test', path: dir, harness: 'codex', addedAt: '' }
  setWorkspaceStateRoot(join(dir, 'state'))
  forgetSessionRenames()
  sent = []
  forks = 0
  archived = []
  stopped = []
  harness.interrupt = async (_, sessionId) => {
    stopped.push(sessionId)
  }
  harness.archiveSession = async (_, sessionId) => {
    expect(stopped).toContain(sessionId)
    archived.push(sessionId)
  }
  harness.listModels = async () => []
  harness.listSessions = async () => [{ sessionId: 'source', summary: 'Source', lastModified: 1 }]
  harness.activeSessions = () => [{ workspaceId: ws.id, sessionId: 'source', activity: 'running' }]
  harness.forkSession = async () => {
    forks++
    return 'child'
  }
  harness.sessionEvents = async () => [
    {
      kind: 'turn',
      turn: {
        id: 'boundary',
        role: 'user',
        origin: { kind: 'user-input' },
        parts: [{ type: 'text', text: 'Background' }],
        timestamp: '2026-09-18T00:00:00Z'
      }
    }
  ]
  harness.sendMessage = async input => {
    sent.push(input)
  }
})
afterEach(async () => {
  readiness.mockRestore()
  Object.assign(harness, original)
  setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
  await rm(dir, { recursive: true, force: true })
})
test('a disconnected workspace rejects a chat before changing the selection or dispatching', async () => {
  readiness.mockResolvedValue({ status: 'login-required', reason: 'Signed out' })
  await expect(
    sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'new',
      isNew: true,
      content: 'Review'
    })
  ).rejects.toThrow('Signed out')
  expect(await selectedIn()).toBeUndefined()
  expect(sent).toHaveLength(0)
})

test('manual creation has no session until submission, then attaches once', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  expect(view.buildSessionId).toBeUndefined()
  expect(await selectedIn(`views/${view.id}`)).toBeUndefined()
  const result = await submitView(ws, view.id, { requirements: 'Build cards', sessionId: 'fresh' })
  expect(result).toEqual({ viewId: view.id, sessionId: 'fresh' })
  expect(await getSessionEntry(ws, 'fresh')).toEqual({ tabId: `views/${view.id}` })
  expect(sent[0]).toMatchObject({ sessionId: 'fresh', isNew: true, content: 'Build cards' })
  expect(renderMoiContext(sent[0].context!)).toContain('Build a new view from this message.')
  expect(renderMoiContext(sent[0].context!)).toContain(`.moi/views/${view.id}.tsx`)
  expect(sent[0].context?.activeTab).toBeUndefined()
  expect(sent[0].context?.session).toEqual({
    id: 'fresh',
    tabId: `views/${view.id}`,
    pinned: false
  })
  expect(sent[0]).not.toHaveProperty('viewBuildId')
  expect((await getPendingView(ws, view.id))?.status).toBe('submitted')
})
test('CLI prepares a fork and boundary before creating a view while source stays running', async () => {
  harness.forkSession = async () => {
    forks++
    expect(await listPendingViews(ws)).toEqual([])
    return 'child'
  }
  harness.sessionEvents = async () => {
    expect(await getSessionEntry(ws, 'child')).toEqual({ fork: { fromSessionId: 'source' } })
    expect(await listPendingViews(ws)).toEqual([])
    return []
  }
  harness.sendMessage = async input => {
    expect(await getSessionEntry(ws, 'child')).toMatchObject({
      tabId: input.context?.session?.tabId
    })
    expect((await getSessionEntry(ws, 'child')).fork?.throughMessageId).toBeUndefined()
    sent.push(input)
  }
  const result = await createViewFromSession(ws, 'source', 'Build cards')
  expect(result).toEqual({ viewId: expect.any(String), mode: 'handoff', sessionId: 'child' })
  expect(result).not.toHaveProperty('url')
  expect(sent).toHaveLength(1)
  expect(sent[0].isNew).toBe(false)
  expect(renderMoiContext(sent[0].context!)).toContain('Build a new view from this message.')
  expect(sent[0].context?.session).toEqual({
    id: 'child',
    tabId: `views/${result.viewId}`,
    pinned: false
  })
  expect(sent[0].context?.activeTab).toBeUndefined()
  expect(renderMoiContext(sent[0].context!)).toContain(`.moi/views/${result.viewId}.tsx`)
  expect(renderMoiContext(sent[0].context!)).toContain('Inherited conversation is background.')
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'child',
    isNew: false,
    content: 'Make the cards smaller',
    context: { activeTab: { id: `views/${result.viewId}` } }
  })
  expect(renderMoiContext(sent[1].context!)).not.toContain('Inherited conversation is background.')
  expect(renderMoiContext(sent[1].context!)).not.toContain('Build a new view from this message.')
  expect(forks).toBe(1)
})
test('drafts leave saved tabs unchanged and CLI views open in the background', async () => {
  await updateWorkspaceState(ws, state => {
    state.openTabs = []
    state.selected.overview = 'source'
    addPendingView(state)
  })
  const first = await createViewFromSession(ws, undefined, 'Cards')
  const second = await createViewFromSession(ws, 'source', 'Notes')
  const state = await readWorkspaceState(ws)
  expect(state.openTabs).toEqual([`views/${first.viewId}`, `views/${second.viewId}`])
  expect(state.selected.overview).toBe('source')
})

test('cancel stops the fork and removes its unfinished source without touching other builds', async () => {
  await updateWorkspaceState(ws, state => {
    state.openTabs = ['scratchpad']
  })
  const { viewId } = await createViewFromSession(ws, 'source', 'Cards')
  const sibling = await updateWorkspaceState(ws, state =>
    addPendingView(state, { status: 'submitted', buildSessionId: 'other' })
  )
  const file = Bun.file(join(ws.path, '.moi', 'views', viewId + '.tsx'))
  // Another build plans to use this module but hasn't written its imports yet.
  const helper = Bun.file(join(ws.path, '.moi', 'lib', 'store.ts'))
  await Bun.write(helper, 'export const key = "shared"')
  await Bun.write(file, "export * from '../lib/store'")
  await deleteView(publishEvent, ws, viewId)
  expect(await file.exists()).toBe(false)
  expect(await helper.exists()).toBe(true)
  expect(stopped).toEqual(['child'])
  expect(archived).toEqual(['child'])
  expect(await listPendingViews(ws)).toEqual([sibling])
  expect(await selectedIn(`views/${viewId}`)).toBeUndefined()
  expect((await readWorkspaceState(ws)).openTabs).toEqual(['scratchpad'])
})

test('cancel leaves the tab and source intact if the agent cannot stop', async () => {
  const { viewId } = await createViewFromSession(ws, 'source', 'Cards')
  const file = Bun.file(join(ws.path, '.moi', 'views', viewId + '.tsx'))
  await Bun.write(file, 'export default () => null')
  harness.interrupt = async () => {
    throw new Error('Could not stop')
  }
  await expect(deleteView(publishEvent, ws, viewId)).rejects.toThrow('Could not stop')
  expect(await file.exists()).toBe(true)
  expect(await selectedIn(`views/${viewId}`)).toBe('child')
  expect((await getPendingView(ws, viewId))?.buildSessionId).toBe('child')
  expect(archived).toEqual([])
})

test('DELETE removes a finished bundle even before its pending record clears', async () => {
  const { viewId } = await createViewFromSession(ws, 'source', 'Cards')
  const bundle = Bun.file(join(ws.path, '.moi', '.build', 'views', viewId, 'index.js'))
  await Bun.write(bundle, 'export default () => null')
  await deleteView(publishEvent, ws, viewId)
  expect(await bundle.exists()).toBe(false)
  expect(await getPendingView(ws, viewId)).toBeUndefined()
  expect(stopped).toEqual(['child'])
})

test('handoff waits for send acceptance', async () => {
  const gate = Promise.withResolvers<void>()
  harness.sendMessage = async input => {
    sent.push(input)
    await gate.promise
  }
  let completed = false
  const request = createViewFromSession(ws, 'source', 'Build cards').then(result => {
    completed = true
    return result
  })
  while (!sent.length) await Bun.sleep(1)
  expect(completed).toBe(false)
  gate.resolve()
  await request
  expect(completed).toBe(true)
})
test.each(['manual', 'cli'])(
  'pinned %s build preserves ownership and leaves the view selection empty',
  async entry => {
    await updateSessionEntry(ws, 'source', { tabId: 'views/original' })
    await saveSelectedSession(ws, 'source', 'views/original')
    await pinSession(ws, 'source')
    const draft = entry === 'manual' ? await updateWorkspaceState(ws, addPendingView) : undefined
    const result = draft
      ? await submitView(ws, draft.id, { requirements: 'Build cards' })
      : await createViewFromSession(ws, 'source', 'Build cards')
    expect(forks).toBe(0)
    expect(sent).toHaveLength(entry === 'cli' ? 0 : 1)
    expect(await getPendingView(ws, result.viewId)).toMatchObject({
      status: 'submitted',
      buildSessionId: 'source'
    })
    expect(await getSessionEntry(ws, 'source')).toEqual({ tabId: 'views/original' })
    expect(await selectedIn(`views/${result.viewId}`)).toBeUndefined()
    if (entry === 'cli') {
      expect(result).toMatchObject({
        mode: 'in-place',
        buildInstructions: expect.arrayContaining([
          expect.stringContaining(`.moi/views/${result.viewId}.tsx`)
        ])
      })
    } else {
      expect(sent[0].isNew).toBe(false)
      expect(sent[0].context?.session?.tabId).toEqual('views/original')
      expect(sent[0].context?.activeTab).toBeUndefined()
      expect(renderMoiContext(sent[0].context!)).toContain('Build a new view from this message.')
      expect(renderMoiContext(sent[0].context!)).toContain(`.moi/views/${result.viewId}.tsx`)
    }
    harness.activeSessions = () => []
    await unpinSession(ws, 'source')
    await sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'new-chat',
      isNew: true,
      content: 'Continue',
      context: { activeTab: { id: `views/${result.viewId}` } }
    })
    expect(await getSessionEntry(ws, 'new-chat')).toEqual({ tabId: `views/${result.viewId}` })
    expect(renderMoiContext(sent.at(-1)!.context!)).toContain(
      `The view id is \`${result.viewId}\`.`
    )
  }
)
test.each([false, true])(
  'CLI creation without a source creates only a view (pinned: %s)',
  async pinned => {
    await updateSessionEntry(ws, 'source', { tabId: 'scratchpad' })
    if (pinned) await pinSession(ws, 'source')
    harness.listSessions = async () => {
      throw new Error('Should not look up chats')
    }
    harness.activeSessions = () => {
      throw new Error('Should not look up chats')
    }
    const result = await createViewFromSession(ws, undefined, '  Build cards  ')
    assert.equal(result.mode, 'in-place')
    expect(result.buildInstructions.join('\n')).toContain(`.moi/views/${result.viewId}.tsx`)
    const view = await getPendingView(ws, result.viewId)
    expect(view).toMatchObject({ requirements: 'Build cards', status: 'submitted' })
    expect(view?.buildSessionId).toBeUndefined()
    expect(await getSessionEntry(ws, 'source')).toEqual({ tabId: 'scratchpad' })
    expect(await getSessionEntry(ws, 'child')).toEqual({})
    expect(await getPinnedSession(ws)).toBe(pinned ? 'source' : undefined)
    expect(await selectedIn(`views/${result.viewId}`)).toBeUndefined()
    expect(forks).toBe(0)
    expect(sent).toEqual([])
  }
)
test('CLI creation rejects an empty explicit source', async () => {
  await expect(createViewFromSession(ws, '', 'Build cards')).rejects.toThrow(
    'Session id cannot be empty'
  )
  expect(await listPendingViews(ws)).toEqual([])
  expect(forks).toBe(0)
  expect(sent).toEqual([])
})
test('CLI creation forks the explicit source even when a different chat is pinned', async () => {
  await pinSession(ws, 'source')
  harness.listSessions = async () => [{ sessionId: 'other', summary: 'Other', lastModified: 1 }]
  harness.forkSession = async (_ws, sourceId) => {
    expect(sourceId).toBe('other')
    forks++
    return 'child'
  }
  const result = await createViewFromSession(ws, 'other', 'Build cards')
  expect(result).toEqual({ viewId: expect.any(String), mode: 'handoff', sessionId: 'child' })
  expect(await getSessionEntry(ws, 'child')).toMatchObject({
    tabId: `views/${result.viewId}`,
    fork: { fromSessionId: 'other' }
  })
  expect(await selectedIn(`views/${result.viewId}`)).toBe('child')
  expect(await getPinnedSession(ws)).toBe('source')
  expect(forks).toBe(1)
  expect(sent).toHaveLength(1)
  expect(sent[0].context?.session?.pinned).toBe(false)
})
test('CLI creation rejects an unknown explicit source before creating a view', async () => {
  await expect(createViewFromSession(ws, 'missing', 'Build cards')).rejects.toThrow(
    'Source chat not found'
  )
  expect(await listPendingViews(ws)).toEqual([])
  expect(forks).toBe(0)
  expect(sent).toEqual([])
})
test('CLI creation still requires nonempty requirements in a pinned chat', async () => {
  await pinSession(ws, 'source')
  await expect(createViewFromSession(ws, 'source', '  ')).rejects.toThrow(
    'View requirements are required'
  )
  expect(await listPendingViews(ws)).toEqual([])
})
test.each(['missing', 'unsupported'])('fresh fallback for %s fork support', async kind => {
  harness.forkSession =
    kind === 'missing'
      ? undefined
      : async () => {
          throw new ForkUnsupportedError()
        }
  const result = await createViewFromSession(ws, 'source', 'Build cards')
  assert.equal(result.mode, 'handoff')
  expect(await getSessionEntry(ws, result.sessionId)).toEqual({
    tabId: `views/${result.viewId}`
  })
  expect(sent[0].isNew).toBe(true)
})
test('uncertain fork failure does not create a view or retry', async () => {
  harness.forkSession = async () => {
    forks++
    throw new Error('Connection lost')
  }
  await expect(createViewFromSession(ws, 'source', 'Build cards')).rejects.toThrow(
    'Connection lost'
  )
  expect(forks).toBe(1)
  expect(await listPendingViews(ws)).toEqual([])
  expect(sent).toEqual([])
})
test('boundary read failure keeps the fork and continues with full history', async () => {
  harness.sessionEvents = async () => {
    throw new Error('History unavailable')
  }
  const result = await createViewFromSession(ws, 'source', 'Build cards')
  expect(result).toEqual({ viewId: expect.any(String), mode: 'handoff', sessionId: 'child' })
  expect(await getSessionEntry(ws, 'child')).toEqual({
    fork: { fromSessionId: 'source' },
    tabId: `views/${result.viewId}`
  })
  expect(sent[0]?.content).toBe('Build cards')
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'child',
    isNew: false,
    content: 'Continue'
  })
  expect(sent.at(-1)?.content).toBe('Continue')
})
test('send failure retains view and child and reports both IDs', async () => {
  harness.sendMessage = async () => {
    throw new Error('Send failed')
  }
  await expect(createViewFromSession(ws, 'source', 'Build cards')).rejects.toMatchObject({
    sessionId: 'child',
    viewId: expect.any(String)
  })
  const [view] = await listPendingViews(ws)
  expect(view).toMatchObject({ status: 'failed', buildSessionId: 'child' })
  await failInterruptedViewStarts(ws)
  expect(forks).toBe(1)
})
test('completion removes build state without moving selection, ownership, or pin', async () => {
  const result = await createViewFromSession(ws, 'source', 'Build cards')
  await pinSession(ws, 'source')
  await completeViewBuild(ws, result.viewId)
  await completeViewBuild(ws, result.viewId)
  expect(await listPendingViews(ws)).toEqual([])
  expect(await selectedIn(`views/${result.viewId}`)).toBe('child')
  expect(await getSessionEntry(ws, 'child')).toMatchObject({
    tabId: `views/${result.viewId}`,
    fork: { throughMessageId: 'boundary' }
  })
  expect(await getPinnedSession(ws)).toBe('source')
})
test('late send acceptance does not recreate a completed build', async () => {
  harness.sendMessage = async input => {
    await completeViewBuild(ws, input.context!.session!.tabId!.slice('views/'.length))
  }
  await createViewFromSession(ws, 'source', 'Build cards')
  expect(await listPendingViews(ws)).toEqual([])
})
test('native rename preserves the execution reference and attached selection', async () => {
  harness.sendMessage = async input => {
    await renameSessionReferences(ws, input.sessionId, 'native')
  }
  const result = await createViewFromSession(ws, 'source', 'Build cards')
  expect(result).toMatchObject({ mode: 'handoff', sessionId: 'native' })
  expect((await getPendingView(ws, result.viewId))?.buildSessionId).toBe('native')
  expect(await selectedIn(`views/${result.viewId}`)).toBe('native')
})
test('a Codex view fork and its first message use the concrete model and supported options', async () => {
  await saveChatSettings(ws, { model: 'picker-id', effort: 'high', speedMode: 'ultrafast' })
  harness.listModels = async () => [
    { value: 'picker-id', displayName: 'Model', resolvedModel: 'wire-id', supportsFastMode: true }
  ]
  const expected: ChatSettings = { model: 'wire-id', effort: undefined, speedMode: 'fast' }
  harness.forkSession = async (_ws, _sourceId, options) => {
    expect(options).toEqual(expected)
    return 'child'
  }
  await createViewFromSession(ws, 'source', 'Build cards')
  expect(sent[0]).toMatchObject(expected)
})
test.each(allHarnesses().map(harness => harness.id))(
  '%s handoff uses the same workspace settings for the fork and first send',
  async id => {
    const target = harnessFor(id)
    const original = {
      forkSession: target.forkSession,
      sendMessage: target.sendMessage,
      listModels: target.listModels,
      listSessions: target.listSessions,
      sessionEvents: target.sessionEvents,
      activeSessions: target.activeSessions
    }
    const settings: ChatSettings = { model: 'model', effort: 'high', speedMode: 'fast' }
    const options: ChatSettings = { ...settings, speedMode: 'normal' }
    const workspace = { ...ws, harness: id, agentId: 'agent' }
    await saveChatSettings(ws, settings)
    target.listModels = async () => [
      { value: 'model', displayName: 'Model', supportedEffortLevels: ['high'] }
    ]
    target.listSessions = harness.listSessions
    target.activeSessions = harness.activeSessions
    target.sessionEvents = async () => []
    target.sendMessage = async input => {
      sent.push(input)
    }
    target.forkSession = original.forkSession
      ? async (_ws, sourceId, forkOptions) => {
          expect(sourceId).toBe('source')
          expect(forkOptions).toEqual(options)
          // The next chat can change settings while this fork is in flight.
          await saveChatSettings(ws, { model: 'other', effort: 'low' })
          return 'child'
        }
      : undefined
    try {
      const result = await createViewFromSession(workspace, 'source', 'Build cards')
      assert.equal(result.mode, 'handoff')
      expect(await getSessionEntry(ws, result.sessionId)).not.toHaveProperty('config')
      expect((await readWorkspaceState(ws)).chatSettings?.model).toBe(
        original.forkSession ? 'other' : 'model'
      )
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ ...options, isNew: !original.forkSession })
    } finally {
      Object.assign(target, original)
    }
  }
)
test('restart fails a starting view without forking or sending', async () => {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, {
      status: 'starting',
      buildSessionId: 'child'
    })
  )
  await failInterruptedViewStarts(ws)
  expect((await getPendingView(ws, view.id))?.status).toBe('failed')
  expect(sent).toEqual([])
  expect(forks).toBe(0)
})
test('metadata updates neither create views nor change status', async () => {
  await expect(updatePendingView(ws, 'missing', { title: 'Cards' })).rejects.toThrow('not found')
  const view = await updateWorkspaceState(ws, addPendingView)
  const updated = await updatePendingView(ws, view.id, { title: 'Cards', icon: 'book' })
  expect(updated).toMatchObject({ title: 'Cards', icon: 'book', status: 'draft' })
})
test('duplicate submissions are rejected', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  const results = await Promise.allSettled([
    submitView(ws, view.id, { requirements: 'Cards' }),
    submitView(ws, view.id, { requirements: 'Cards' })
  ])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(sent).toHaveLength(1)
})
test('discard is blocked during startup', async () => {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, { status: 'starting', buildSessionId: 'child' })
  )
  await expect(deleteView(publishEvent, ws, view.id)).rejects.toThrow('only be closed')
  expect(stopped).toEqual([])
  expect(archived).toEqual([])
})

test('discard archives all chats attached to the view and clears their selections', async () => {
  const { viewId } = await createViewFromSession(ws, 'source', 'Cards')
  const metadata = await getSessionEntry(ws, 'child')
  await updateSessionEntry(ws, 'follow-up', { tabId: `views/${viewId}` })
  await saveSelectedSession(ws, 'child')
  await pinSession(ws, 'follow-up')
  await deleteView(publishEvent, ws, viewId)
  expect(archived).toEqual(['child', 'follow-up'])
  expect(await getPendingView(ws, viewId)).toBeUndefined()
  expect(await getSessionEntry(ws, 'child')).toEqual(metadata)
  expect(await selectedIn(`views/${viewId}`)).toBeUndefined()
  expect(await selectedIn()).toBeUndefined()
  expect(await getPinnedSession(ws)).toBeUndefined()
  expect(getClientFrameLog(ws.id).map(entry => entry.frame)).toEqual(
    expect.arrayContaining(
      archived.map(sessionId => ({
        type: 'session:archived',
        workspaceId: ws.id,
        sessionId
      }))
    )
  )
})

test('discard stops a shared pinned chat and archives only the deleted view’s chats', async () => {
  await updateSessionEntry(ws, 'source', { tabId: 'scratchpad' })
  await pinSession(ws, 'source')
  await saveSelectedSession(ws, 'source', 'scratchpad')
  const { viewId } = await createViewFromSession(ws, 'source', 'Cards')
  const sibling = await createViewFromSession(ws, 'source', 'Notes')
  await updateSessionEntry(ws, 'owned', { tabId: `views/${viewId}` })
  await deleteView(publishEvent, ws, viewId)
  expect(stopped).toEqual(['source', 'owned'])
  expect(archived).toEqual(['owned'])
  expect((await listPendingViews(ws)).map(view => view.id)).toEqual([sibling.viewId])
  expect(await getPinnedSession(ws)).toBe('source')
  expect(await selectedIn('scratchpad')).toBe('source')
  expect(await getSessionEntry(ws, 'source')).toEqual({ tabId: 'scratchpad' })
})

test('archive failure leaves a pending view and its selection available to retry', async () => {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, {
      status: 'failed',
      buildSessionId: 'child'
    })
  )
  await updateSessionEntry(ws, 'child', { tabId: `views/${view.id}` })
  await saveSelectedSession(ws, 'child', `views/${view.id}`)
  harness.archiveSession = async () => {
    throw new Error('Archive failed')
  }
  await expect(deleteView(publishEvent, ws, view.id)).rejects.toThrow('Archive failed')
  expect(await getPendingView(ws, view.id)).toEqual(view)
  expect(await selectedIn(`views/${view.id}`)).toBe('child')
  harness.archiveSession = async (_, sessionId) => {
    archived.push(sessionId)
  }
  await deleteView(publishEvent, ws, view.id)
  expect(archived).toEqual(['child'])
  expect(await getPendingView(ws, view.id)).toBeUndefined()
})

test('fresh handoff failure reports the provider ID after a native rename', async () => {
  harness.forkSession = undefined
  harness.sendMessage = async input => {
    await renameSessionReferences(ws, input.sessionId, 'native-child')
    throw new Error('Send rejected')
  }
  await expect(createViewFromSession(ws, 'source', 'Cards')).rejects.toMatchObject({
    sessionId: 'native-child',
    viewId: expect.any(String)
  })
  expect((await listPendingViews(ws))[0]).toMatchObject({
    status: 'failed',
    buildSessionId: 'native-child'
  })
})

test('a fresh chat after unpinning receives the saved view requirements', async () => {
  harness.activeSessions = () => []
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, {
      requirements: 'Build a gardening board with watering reminders',
      status: 'submitted',
      buildSessionId: 'source'
    })
  )
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'fresh',
    isNew: true,
    content: 'Continue',
    context: { activeTab: { id: `views/${view.id}` } }
  })
  expect(sent[0].context?.directives).toContain(
    'Original view requirements:\nBuild a gardening board with watering reminders'
  )
  expect(await getSessionEntry(ws, 'fresh')).toEqual({ tabId: `views/${view.id}` })
})

test('follow-ups keep chat context without repeating the build request, including off the view tab', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, { requirements: 'Build cards', sessionId: 'fresh' })
  for (const activeTab of [`views/${view.id}`, 'overview'] as const) {
    await sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'fresh',
      isNew: false,
      content: 'Make the cards smaller',
      context: { activeTab: { id: activeTab }, directives: ['Use compact spacing.'] }
    })
    const context = sent.at(-1)!.context!
    expect(context.session).toEqual({ id: 'fresh', tabId: `views/${view.id}`, pinned: false })
    expect(context.activeTab).toEqual({ id: activeTab })
    const rendered = renderMoiContext(context)
    expect(rendered).not.toContain('Build a new view from this message.')
    expect(rendered).not.toContain('Available view icons')
    expect(rendered).toContain('# Session')
    expect(context).not.toHaveProperty('chat')
    expect(rendered).toContain('Pinned: no.')
    expect(rendered).toContain('# This message only\nUse compact spacing.')
  }
})

test('an unrelated pinned chat cannot take ownership of a running view build', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, {
    requirements: 'Build a weather dashboard',
    sessionId: 'builder'
  })
  await saveSelectedSession(ws, 'source', 'overview')
  await pinSession(ws, 'source')
  harness.activeSessions = () => [{ workspaceId: ws.id, sessionId: 'builder', activity: 'running' }]
  const before = await getPendingView(ws, view.id)

  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'source',
    isNew: false,
    content: 'What are you working on?',
    context: { activeTab: { id: `views/${view.id}` } }
  })

  const message = sent.at(-1)!
  expect(message.sessionId).toBe('source')
  expect(message.context?.activeTab).toEqual({ id: `views/${view.id}` })
  expect(message.context?.session?.tabId).toBeUndefined()
  expect(renderMoiContext(message.context!)).not.toContain('Build a new view from this message.')
  expect(await getSessionEntry(ws, 'builder')).toEqual({ tabId: `views/${view.id}` })
  expect(await selectedIn(`views/${view.id}`)).toBe('builder')
  expect(await getPinnedSession(ws)).toBe('source')
  expect(await getPendingView(ws, view.id)).toEqual(before)
})

test('an unrelated pinned chat cannot clear a failed view build or its error', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, {
    requirements: 'Build a weather dashboard',
    sessionId: 'builder'
  })
  await patchPendingView(ws, view.id, {
    status: 'failed',
    error: 'Weather data could not be loaded'
  })
  await saveSelectedSession(ws, 'source', 'overview')
  await pinSession(ws, 'source')
  harness.activeSessions = () => []
  const before = await getPendingView(ws, view.id)

  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'source',
    isNew: false,
    content: 'What are you working on?',
    context: { activeTab: { id: `views/${view.id}` } }
  })

  expect(sent.at(-1)?.sessionId).toBe('source')
  expect(renderMoiContext(sent.at(-1)!.context!)).not.toContain(
    'Build a new view from this message.'
  )
  expect(await getPendingView(ws, view.id)).toEqual(before)
})

test('a fresh chat cannot take over a view while its builder is running', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, { requirements: 'Build a weather dashboard', sessionId: 'builder' })
  harness.activeSessions = () => [{ workspaceId: ws.id, sessionId: 'builder', activity: 'running' }]
  const before = await getPendingView(ws, view.id)

  await expect(
    sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'fresh',
      isNew: true,
      content: 'Continue',
      context: { activeTab: { id: `views/${view.id}` } }
    })
  ).rejects.toThrow('already being built in another chat')

  expect(sent).toHaveLength(1)
  expect(await getPendingView(ws, view.id)).toEqual(before)
  expect(await selectedIn(`views/${view.id}`)).toBe('builder')
  expect(await getSessionEntry(ws, 'fresh')).toEqual({})
})

test('the builder can resume its failed view while an unrelated failed view is visible', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, { requirements: 'Build weather cards', sessionId: 'builder' })
  await patchPendingView(ws, view.id, { status: 'failed', error: 'Build failed' })
  const other = await updateWorkspaceState(ws, state =>
    addPendingView(state, {
      status: 'failed',
      requirements: 'Build a calendar',
      buildSessionId: 'other-builder',
      error: 'Other build failed'
    })
  )
  const otherBefore = await getPendingView(ws, other.id)
  await pinSession(ws, 'builder')

  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'builder',
    isNew: false,
    content: 'Fix the weather cards',
    context: { activeTab: { id: `views/${other.id}` } }
  })

  expect(await getPendingView(ws, view.id)).toMatchObject({
    status: 'submitted',
    buildSessionId: 'builder'
  })
  expect((await getPendingView(ws, view.id))?.error).toBeUndefined()
  expect(await getPendingView(ws, other.id)).toEqual(otherBefore)
  expect(sent.at(-1)?.context?.session).toEqual({
    id: 'builder',
    tabId: `views/${view.id}`,
    pinned: true
  })
  expect(sent.at(-1)?.context?.activeTab).toEqual({ id: `views/${other.id}` })
  expect(renderMoiContext(sent.at(-1)!.context!)).not.toContain(
    'Build a new view from this message.'
  )
})

test('ordinary sends preserve the visible tab snapshot and resolve the chat tab separately', async () => {
  await updateSessionEntry(ws, 'source', { tabId: 'views/original' })
  const activeTab = { id: 'views/current', title: 'Current view', params: { item: '42' } } as const
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'source',
    isNew: false,
    content: 'Explain this item',
    context: { activeTab, session: { id: 'forged', tabId: 'views/forged', pinned: true } }
  })
  expect(sent[0].context?.activeTab).toEqual(activeTab)
  expect(sent[0].context?.session).toEqual({ id: 'source', tabId: 'views/original', pinned: false })
  expect(renderMoiContext(sent[0].context!)).toContain('The user is on the "Current view" view tab')
  expect(renderMoiContext(sent[0].context!)).toContain(
    'This chat belongs to the "original" view tab'
  )
  expect(await getPinnedSession(ws)).toBeUndefined()
  expect(await getSessionEntry(ws, 'source')).toEqual({ tabId: 'views/original' })
})

test('session pin state describes the sender even when a different chat is pinned', async () => {
  await pinSession(ws, 'other')
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'source',
    isNew: false,
    content: 'Create a view',
    context: { activeTab: { id: 'overview' } }
  })
  expect(sent[0].context?.session).toEqual({ id: 'source', tabId: undefined, pinned: false })
})

test('follow-ups refresh the session ID and pin state after a native rename', async () => {
  await updateSessionEntry(ws, 'source', { tabId: 'scratchpad' })
  await pinSession(ws, 'source')
  const message = {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'source',
    isNew: false,
    content: 'Create a view'
  }
  await sendWorkspaceMessage(ws, message)
  expect(sent.at(-1)?.context?.session).toEqual({ id: 'source', tabId: 'scratchpad', pinned: true })

  await renameSessionReferences(ws, 'source', 'native')
  await sendWorkspaceMessage(ws, message)
  expect(sent.at(-1)?.sessionId).toBe('native')
  expect(sent.at(-1)?.context?.session).toEqual({ id: 'native', tabId: 'scratchpad', pinned: true })

  await unpinSession(ws, 'native')
  await sendWorkspaceMessage(ws, message)
  expect(sent.at(-1)?.context?.session).toEqual({
    id: 'native',
    tabId: 'scratchpad',
    pinned: false
  })
})

test('a new browser chat groups the visible view title and params without attaching params to the chat', async () => {
  const activeTab = { id: 'views/garden', title: 'Garden', params: { plant: 'rose' } } as const
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'fresh',
    isNew: true,
    content: 'Explain this plant',
    context: { activeTab }
  })
  expect(sent[0].context?.activeTab).toEqual(activeTab)
  expect(sent[0].context?.session).toEqual({ id: 'fresh', tabId: 'views/garden', pinned: false })
  expect(await getSessionEntry(ws, 'fresh')).toEqual({ tabId: 'views/garden' })
})

test('completion keeps the attached chat context without repeating build instructions', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  await submitView(ws, view.id, { requirements: 'Build cards', sessionId: 'fresh' })
  await completeViewBuild(ws, view.id)
  await sendWorkspaceMessage(ws, {
    workspaceId: ws.id,
    workspacePath: ws.path,
    sessionId: 'fresh',
    isNew: false,
    content: 'What do you think?',
    context: { activeTab: { id: 'overview' } }
  })
  expect(sent.at(-1)?.context?.session?.tabId).toEqual(`views/${view.id}`)
  expect(renderMoiContext(sent.at(-1)!.context!)).not.toContain(
    'Build a new view from this message.'
  )
})

test('a pinned chat receives one build request per view, with no repeats on follow-ups', async () => {
  await pinSession(ws, 'source')
  for (const requirements of ['Build cards', 'Build a calendar']) {
    const view = await updateWorkspaceState(ws, addPendingView)
    await submitView(ws, view.id, { requirements })
    expect(renderMoiContext(sent.at(-1)!.context!)).toContain(`The view id is \`${view.id}\`.`)
    await sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'source',
      isNew: false,
      content: 'Continue',
      context: { activeTab: { id: `views/${view.id}` } }
    })
    const rendered = renderMoiContext(sent.at(-1)!.context!)
    expect(rendered).not.toContain('Build a new view from this message.')
    expect(rendered).toContain('Pinned: yes.')
    expect(sent.at(-1)?.context?.session?.tabId).toBeUndefined()
    expect(rendered).not.toContain('start it in its own chat')
  }
})

test('rejected ordinary sends do not mark a pending view submitted', async () => {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, { requirements: 'Cards' })
  )
  harness.sendMessage = async () => {
    throw new Error('Unavailable')
  }
  await expect(
    sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'fresh',
      isNew: true,
      content: 'Continue',
      context: { activeTab: { id: `views/${view.id}` } }
    })
  ).rejects.toThrow('Unavailable')
  expect((await getPendingView(ws, view.id))?.status).toBe('draft')
})

test('workspace mode comes from the server for local and remote sends', async () => {
  for (const remote of [undefined, { user_id: 'owner', workspace_id: 'shared' }]) {
    ws.remote = remote
    await sendWorkspaceMessage(ws, {
      workspaceId: ws.id,
      workspacePath: ws.path,
      sessionId: 'source',
      isNew: false,
      content: 'Hello',
      context: { workspaceMode: remote ? 'local' : 'remote' }
    })
    expect(sent.at(-1)?.context?.workspaceMode).toBe(remote ? 'remote' : 'local')
  }
})
