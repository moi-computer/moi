import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_WORKSPACE_STATE_ROOT, setWorkspaceStateRoot, readWorkspaceState } from './index'
import { saveChatSettings } from './chat-settings'

let scratchDir = ''
const ws = { id: 'ws-1', path: '/workspace' }

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'moi-chat-settings-'))
  setWorkspaceStateRoot(scratchDir)
})

afterEach(async () => {
  setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
  await rm(scratchDir, { recursive: true, force: true })
})

test('workspace settings survive reloads, stay personal to one workspace and clear independently', async () => {
  const other = { id: 'ws-2', path: '/other' }
  await saveChatSettings(ws, { model: 'sonnet', speedMode: 'ultrafast' })
  await saveChatSettings(ws, { effort: 'high' })
  await saveChatSettings(other, { model: 'opus' })
  setWorkspaceStateRoot(scratchDir)
  expect((await readWorkspaceState(ws)).chatSettings).toEqual({
    model: 'sonnet',
    effort: 'high',
    speedMode: 'ultrafast'
  })
  await saveChatSettings(ws, { model: null, speedMode: 'normal' })
  expect((await readWorkspaceState(ws)).chatSettings).toEqual({
    effort: 'high',
    speedMode: 'normal'
  })
  expect((await readWorkspaceState(other)).chatSettings).toEqual({ model: 'opus' })
})

test('opening an old workspace resets only chat settings, including after the next save', async () => {
  const path = join(scratchDir, ws.id, 'state.json')
  const metadata = {
    tabId: 'views/board',
    fork: { fromSessionId: 'parent', throughMessageId: 'last-copied' }
  } as const
  const navigation = {
    openTabs: ['views/board', 'scratchpad'],
    selected: { overview: 'parent', 'views/board': 'child' },
    pinnedSessionId: 'parent',
    pendingViews: { draft: { status: 'draft', requirements: 'Add a calendar' } }
  }
  await Bun.write(
    path,
    JSON.stringify({
      version: 1,
      workspacePath: ws.path,
      ...navigation,
      chatDefaults: { model: 'opus', effort: 'high', speedMode: 'fast' },
      sessions: {
        parent: { config: { model: 'haiku' } },
        child: { ...metadata, config: { model: 'sonnet', effort: 'low', speedMode: 'fast' } }
      }
    })
  )
  const state = await readWorkspaceState(ws)
  expect(state.chatSettings).toBeUndefined()
  expect(state).toMatchObject(navigation)
  expect(state.sessions).toEqual({ child: metadata })
  await saveChatSettings(ws, { effort: 'medium' })
  setWorkspaceStateRoot(scratchDir)
  const saved = await readWorkspaceState(ws)
  expect(saved).toMatchObject(navigation)
  expect(saved.chatSettings).toEqual({ effort: 'medium' })
  expect(saved.sessions).toEqual({ child: metadata })
  expect(await Bun.file(path).json()).not.toHaveProperty('chatDefaults')
})

test.each([
  { saved: { fastMode: true }, expected: undefined },
  { saved: { fastMode: false }, expected: undefined },
  { saved: { fastMode: 'ultrafast' }, expected: undefined },
  { saved: { speedMode: false }, expected: undefined },
  { saved: { speedMode: 'normal', fastMode: true }, expected: 'normal' },
  { saved: { speedMode: 'fast' }, expected: 'fast' },
  { saved: { speedMode: 'ultrafast' }, expected: 'ultrafast' },
  { saved: {}, expected: undefined },
  { saved: { speedMode: 'unknown' }, expected: undefined }
])('loads and rewrites saved speed settings: $saved', async ({ saved, expected }) => {
  const path = join(scratchDir, ws.id, 'state.json')
  await Bun.write(
    path,
    JSON.stringify({
      version: 1,
      workspacePath: ws.path,
      chatSettings: saved
    })
  )
  expect((await readWorkspaceState(ws)).chatSettings?.speedMode).toBe(expected)
  await saveChatSettings(ws, { effort: 'high' })
  const settings = (await Bun.file(path).json()).chatSettings
  expect(settings.speedMode).toBe(expected)
  expect(settings).not.toHaveProperty('fastMode')
})
