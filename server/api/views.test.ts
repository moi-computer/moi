import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as appConfig from '../app-config'
import {
  DEFAULT_WORKSPACE_STATE_ROOT,
  readWorkspaceState,
  setWorkspaceStateRoot,
  updateWorkspaceState,
  type WorkspaceRef
} from '../workspace-state'
import { unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stringify } from 'devalue'

import type { ViewInfo, WorkspaceState } from '@/lib/types'

import { api } from './index'
import { setEventServer } from '../events'
import { codexHarness } from '../harness/codex'
import { getClientFrameLog } from '../harness/debug'
import { DEFAULT_REGISTRY_PATH, registerWorkspace, setRegistryPath } from '../workspaces/registry'
import { addPendingView, listPendingViews } from '../sessions/pending-views'
import { buildAllViews, handleBundleViews, updateViewTitle } from '../applets/views'
import { serializeWorkspaceBundle } from '../applets/bundle-queue'
import { getSessionEntry, updateSessionEntry } from '../sessions/store'
import { pinSession, saveSelectedSession } from '../sessions/selected'
import { silenceConsole } from '../test/quiet'

silenceConsole('log')
silenceConsole('error')

let tempDir: string
let workspaceDir: string
let workspaceId: string
let ws: WorkspaceRef
let sourcePath: string
let serverPath: string
let sharedPath: string
let dataPath: string
let published: unknown[]
let archived: string[]
let interrupted: string[]
const originalInterrupt = codexHarness.interrupt
const originalArchive = codexHarness.archiveSession

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'moi-api-views-'))
  workspaceDir = join(tempDir, 'workspace')
  const viewsDir = join(workspaceDir, '.moi', 'views')
  const dataDir = join(workspaceDir, '.moi', 'data')
  sourcePath = join(viewsDir, 'cards.tsx')
  serverPath = join(viewsDir, 'cards.server.ts')
  sharedPath = join(viewsDir, '_shared.ts')
  dataPath = join(dataDir, 'cards.sqlite')

  await mkdir(viewsDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  await symlink(
    join(import.meta.dir, '../..', 'node_modules'),
    join(workspaceDir, '.moi', 'node_modules')
  )
  await Promise.all([
    writeFile(
      sourcePath,
      "export const config = { title: 'Cards' }\nexport default function Cards() { return <div>Cards</div> }\n"
    ),
    writeFile(serverPath, 'export async function load() { return true }\n'),
    writeFile(sharedPath, 'export const shared = true\n'),
    writeFile(dataPath, '')
  ])

  setRegistryPath(join(tempDir, 'workspaces.json'))
  setWorkspaceStateRoot(join(tempDir, 'state'))
  archived = []
  interrupted = []
  codexHarness.interrupt = async (_, sessionId) => {
    interrupted.push(sessionId)
  }
  codexHarness.archiveSession = async (_, sessionId) => {
    archived.push(sessionId)
  }
  workspaceId = (await registerWorkspace(workspaceDir, { harness: 'codex' })).id
  ws = { id: workspaceId, path: workspaceDir }
  published = []
  setEventServer({ publish: (_topic, data) => published.push(JSON.parse(data)) })
  await buildAllViews(workspaceDir)
  published = []
})

afterEach(async () => {
  setRegistryPath(DEFAULT_REGISTRY_PATH)
  setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
  codexHarness.interrupt = originalInterrupt
  codexHarness.archiveSession = originalArchive
  setEventServer({ publish: () => {} })
  await rm(tempDir, { recursive: true, force: true })
})

test('renames a view through its source-backed config', async () => {
  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Study cards' })
  })
  const view = (await response.json()) as ViewInfo

  expect(response.status).toBe(200)
  expect(view).toMatchObject({ id: 'cards', status: 'compiled', title: 'Study cards' })
  expect(await Bun.file(sourcePath).text()).toContain('title: "Study cards"')
  expect(published).toContainEqual(expect.objectContaining({ type: 'views-list:changed' }))
})

test('restores the source when the renamed view does not build', async () => {
  const broken =
    "import missing from './missing'\nexport const config = { title: 'Cards' }\nexport default function Cards() { return missing }\n"
  await writeFile(sourcePath, broken)

  await expect(
    updateViewTitle(() => {}, workspaceId, workspaceDir, 'cards', 'Study cards')
  ).rejects.toMatchObject({ status: 422 })
  expect(await Bun.file(sourcePath).text()).toBe(broken)
})

test('renaming rebuilds only the selected view and preserves pending views', async () => {
  await Bun.write(
    join(workspaceDir, '.moi', 'views', 'draft.tsx'),
    'export default function Draft() { return <div>Draft</div> }'
  )
  const pendingViewsBefore = await listPendingViews(ws)

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Study cards' })
  })

  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    id: 'cards',
    status: 'compiled',
    title: 'Study cards'
  })
  expect(
    await Bun.file(join(workspaceDir, '.moi', '.build', 'views', 'draft', 'index.js')).exists()
  ).toBe(false)
  expect(await listPendingViews(ws)).toEqual(pendingViewsBefore)
  expect(published).not.toContainEqual(
    expect.objectContaining({ type: 'view:changed', name: 'draft' })
  )
})

test('renames a view whose config uses title shorthand', async () => {
  await Bun.write(
    sourcePath,
    "const title = 'Cards'\nexport const config = { title }\nexport default function Cards() { return <div>Cards</div> }\n"
  )

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Study cards' })
  })

  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    id: 'cards',
    status: 'compiled',
    title: 'Study cards'
  })
  expect(await Bun.file(sourcePath).text()).toContain('title: "Study cards"')
})

test('a failed rename leaves source edits made during the rebuild intact', async () => {
  const newer =
    "export const config = { title: 'Agent edit' }\nexport default function Cards() { return null }\n"
  await expect(
    updateViewTitle(
      () => {
        // Publishing happens after compilation; simulate an agent edit followed by
        // a failure to finish the rename, without racing timers or the filesystem.
        writeFileSync(sourcePath, newer)
        throw new Error('Publish failed')
      },
      workspaceId,
      workspaceDir,
      'cards',
      'Study cards'
    )
  ).rejects.toThrow('Publish failed')

  expect(await Bun.file(sourcePath).text()).toBe(newer)
})

test('a failed rename does not recreate a source removed during the rebuild', async () => {
  await expect(
    updateViewTitle(
      () => {
        unlinkSync(sourcePath)
        throw new Error('Publish failed')
      },
      workspaceId,
      workspaceDir,
      'cards',
      'Study cards'
    )
  ).rejects.toThrow('Publish failed')

  expect(await Bun.file(sourcePath).exists()).toBe(false)
})

test('DELETE stops a manually created view’s chat and removes its unfinished source', async () => {
  const view = await updateWorkspaceState(ws, state =>
    addPendingView(state, { status: 'submitted', buildSessionId: 'child' })
  )
  await updateSessionEntry(ws, 'child', { tabId: `views/${view.id}` })
  const source = Bun.file(join(workspaceDir, '.moi', 'views', view.id + '.tsx'))
  const helper = Bun.file(join(workspaceDir, '.moi', 'lib', 'helper.ts'))
  await Bun.write(helper, 'export const value = 1')
  await Bun.write(source, "export * from '../lib/helper'")
  const url = `/api/workspaces/${workspaceId}/views/${view.id}`
  expect((await api.request(url, { method: 'DELETE' })).status).toBe(204)
  expect(interrupted).toEqual(['child'])
  expect(archived).toEqual(['child'])
  expect(await source.exists()).toBe(false)
  expect(await helper.exists()).toBe(true)
  expect(await listPendingViews(ws)).toEqual([])
})

function mockGateway() {
  const config = appConfig.getAppConfig()
  return spyOn(appConfig, 'getAppConfig').mockReturnValue({
    ...config,
    unixSocket: '/run/moi/web.sock'
  })
}

test('managed DELETE requires a verified owner role to remove a personal draft', async () => {
  const draft = await updateWorkspaceState(ws, addPendingView)
  const source = Bun.file(join(workspaceDir, '.moi', 'views', draft.id + '.tsx'))
  await Bun.write(source, 'export default () => null')
  const url = `/api/workspaces/${workspaceId}/views/${draft.id}`
  const gateway = mockGateway()
  try {
    const remove = (role?: string) =>
      api.request(url, {
        method: 'DELETE',
        headers: role ? { 'X-Moi-Workspace-Role': role } : {}
      })
    expect((await remove()).status).toBe(403)
    expect((await remove('unknown')).status).toBe(403)
    expect((await remove('collaborator')).status).toBe(204)
    expect(await listPendingViews(ws)).toEqual([draft])
    expect(await source.exists()).toBe(true)
    expect((await remove('owner')).status).toBe(204)
    expect(await listPendingViews(ws)).toEqual([])
  } finally {
    gateway.mockRestore()
  }
})

test.each(['owner', 'collaborator'])(
  'DELETE queued behind a build removes the finished view for a %s',
  async role => {
    const { id } = await updateWorkspaceState(ws, state =>
      addPendingView(state, { status: 'submitted', buildSessionId: 'child' })
    )
    await updateSessionEntry(ws, 'child', {
      tabId: `views/${id}`,
      fork: { fromSessionId: 'parent' }
    })
    const source = Bun.file(join(workspaceDir, '.moi', 'views', id + '.tsx'))
    await Bun.write(source, 'export default () => null')
    const bundle = serializeWorkspaceBundle(workspaceDir, () =>
      handleBundleViews(() => {}, workspaceId, workspaceDir, true, id)
    )
    const gateway = mockGateway()
    try {
      const deletion = api.request(`/api/workspaces/${workspaceId}/views/${id}`, {
        method: 'DELETE',
        headers: { 'X-Moi-Workspace-Role': role }
      })
      expect(await bundle).toContainEqual(expect.objectContaining({ name: id, status: 'built' }))
      expect((await deletion).status).toBe(204)
    } finally {
      gateway.mockRestore()
    }
    expect(await source.exists()).toBe(false)
    expect(await listPendingViews(ws)).toEqual([])
    expect(archived).toEqual(['child'])
    expect(published).toContainEqual({ type: 'view:deleted', name: id })
    expect(
      await Bun.file(join(workspaceDir, '.moi', '.build', 'views', id, 'index.js')).exists()
    ).toBe(false)
  }
)

test('DELETE archives the finished view’s chat even when it is building another view', async () => {
  await updateSessionEntry(ws, 'builder', { tabId: 'views/cards' })
  const other = await updateWorkspaceState(ws, state =>
    addPendingView(state, { status: 'submitted', buildSessionId: 'builder' })
  )
  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })
  expect(response.status).toBe(204)
  expect(interrupted).toEqual(['builder'])
  expect(archived).toEqual(['builder'])
  expect(await Bun.file(sourcePath).exists()).toBe(false)
  expect(await listPendingViews(ws)).toEqual([other])
})

test('deletes a view and its owned state while preserving shared files and data', async () => {
  const metadata = {
    tabId: 'views/cards' as const,
    fork: { fromSessionId: 'source', throughMessageId: 'boundary' }
  }
  await updateSessionEntry(ws, 'child', metadata)
  await updateSessionEntry(ws, 'follow-up', { tabId: 'views/cards' })
  await updateSessionEntry(ws, 'sibling', { tabId: 'views/other' })
  await updateSessionEntry(ws, 'workspace', { fork: { fromSessionId: 'parent' } })
  await saveSelectedSession(ws, 'child', 'views/cards')
  await saveSelectedSession(ws, 'child')
  await pinSession(ws, 'follow-up')
  const rpcBeforeDelete = await api.request(`/api/workspaces/${workspaceId}/rpc/views/cards/load`, {
    method: 'POST',
    body: stringify([])
  })
  expect(rpcBeforeDelete.status).toBe(200)

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })

  expect(response.status).toBe(204)
  expect(archived).toEqual(['child', 'follow-up'])
  expect(await getSessionEntry(ws, 'child')).toEqual(metadata)
  const state = await readWorkspaceState(ws)
  expect(state.selected).toEqual({})
  expect(state.pinnedSessionId).toBeUndefined()
  expect(getClientFrameLog(workspaceId).map(entry => entry.frame)).toEqual(
    expect.arrayContaining(
      archived.map(sessionId => ({
        type: 'session:archived',
        workspaceId,
        sessionId
      }))
    )
  )
  expect(await Bun.file(sourcePath).exists()).toBe(false)
  expect(await Bun.file(serverPath).exists()).toBe(false)
  expect(await Bun.file(sharedPath).exists()).toBe(true)
  expect(await Bun.file(dataPath).exists()).toBe(true)
  expect(await listPendingViews(ws)).toEqual([])

  expect(await (await api.request(`/api/workspaces/${workspaceId}/views`)).json()).toEqual({
    views: []
  })
  const rpcAfterDelete = await api.request(`/api/workspaces/${workspaceId}/rpc/views/cards/load`, {
    method: 'POST',
    body: stringify([])
  })
  expect(rpcAfterDelete.status).toBe(500)
  expect(published).toContainEqual({ type: 'view:deleted', name: 'cards' })
})

test('deleting a view keeps a shared server module callable and the remaining view buildable', async () => {
  await Bun.write(
    join(workspaceDir, '.moi', 'views', 'summary.tsx'),
    "import { load } from './cards.server'\nexport default function Summary() { return <button onClick={() => load()}>Load</button> }"
  )
  await buildAllViews(workspaceDir)
  const rpc = `/api/workspaces/${workspaceId}/rpc/views/cards/load`
  expect((await api.request(rpc, { method: 'POST', body: stringify([]) })).status).toBe(200)

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })

  expect(response.status).toBe(204)
  expect(await Bun.file(serverPath).exists()).toBe(true)
  expect((await api.request(rpc, { method: 'POST', body: stringify([]) })).status).toBe(200)
  expect(await buildAllViews(workspaceDir, true)).toEqual([
    expect.objectContaining({ name: 'summary', status: 'built' })
  ])
})

test('deleting a view does not build or complete an unfinished sibling', async () => {
  const draft = await updateWorkspaceState(ws, state =>
    addPendingView(state, { status: 'submitted' })
  )
  const draftPath = join(workspaceDir, '.moi', 'views', `${draft.id}.tsx`)
  await Bun.write(draftPath, 'export default function Draft() { return <div>Draft</div> }')

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })

  expect(response.status).toBe(204)
  expect(
    await Bun.file(join(workspaceDir, '.moi', '.build', 'views', draft.id, 'index.js')).exists()
  ).toBe(false)
  expect(await listPendingViews(ws)).toEqual([
    expect.objectContaining({
      id: draft.id,
      status: 'submitted'
    })
  ])
  expect(published).not.toContainEqual(
    expect.objectContaining({ type: 'view:changed', name: draft.id })
  )
})

test('a failed import scan blocks deletion before archiving chats or removing files', async () => {
  await updateSessionEntry(ws, 'child', { tabId: 'views/cards' })
  // A file in place of the widgets directory makes the workspace scan fail.
  await Bun.write(join(workspaceDir, '.moi', 'widgets'), 'unreadable directory')
  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })
  expect(response.status).toBe(409)
  expect(await response.text()).toContain('Couldn’t check whether other applets import this view')
  expect(archived).toEqual([])
  expect(interrupted).toEqual([])
  expect(await Bun.file(sourcePath).exists()).toBe(true)
  expect(await Bun.file(serverPath).exists()).toBe(true)
})

test('rejects deleting a source imported by another applet before removing any files', async () => {
  await updateSessionEntry(ws, 'child', { tabId: 'views/cards' })
  await Bun.write(
    join(workspaceDir, '.moi', 'views', 'summary.tsx'),
    "export { default } from './cards'"
  )

  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })

  expect(response.status).toBe(409)
  expect(archived).toEqual([])
  expect(await Bun.file(sourcePath).exists()).toBe(true)
  expect(await Bun.file(serverPath).exists()).toBe(true)
})

test('archive failure leaves compiled view files, chats and tabs available to retry', async () => {
  await updateSessionEntry(ws, 'child', { tabId: 'views/cards' })
  await saveSelectedSession(ws, 'child', 'views/cards')
  codexHarness.archiveSession = async () => {
    throw new Error('Archive failed')
  }
  const response = await api.request(`/api/workspaces/${workspaceId}/views/cards`, {
    method: 'DELETE'
  })
  expect(response.status).toBe(500)
  expect(await Bun.file(sourcePath).exists()).toBe(true)
  expect(await Bun.file(serverPath).exists()).toBe(true)
  expect((await readWorkspaceState(ws)).selected['views/cards']).toBe('child')
  expect(published).not.toContainEqual({ type: 'view:deleted', name: 'cards' })
})

test('a rebuild announces the view with its revision before the list that names it', async () => {
  type Published = { type: string; revision?: string; views?: ViewInfo[] }
  published = []
  await handleBundleViews(event => published.push(event), workspaceId, workspaceDir, true, 'cards')
  const events = published as Published[]
  const changed = events.findIndex(event => event.type === 'view:changed')
  const list = events.findIndex(event => event.type === 'views-list:changed')
  expect(changed).toBeGreaterThanOrEqual(0)
  // A browser that got the list first would reload an open view twice.
  expect(list).toBeGreaterThan(changed)
  const listed = events[list]!.views!.find(view => view.id === 'cards')
  expect(listed).toMatchObject({ status: 'compiled', revision: expect.any(String) })
  expect(events[changed]).toMatchObject({
    name: 'cards',
    revision: (listed as { revision: string }).revision
  })
})

test('a bundled pending view moves from the state to the compiled list', async () => {
  const view = await updateWorkspaceState(ws, addPendingView)
  const list = async () =>
    (await (await api.request(`/api/workspaces/${workspaceId}/views`)).json()) as {
      views: ViewInfo[]
    }
  const pending = async () =>
    ((await (await api.request(`/api/workspaces/${workspaceId}/state`)).json()) as WorkspaceState)
      .pendingViews
  expect((await list()).views.map(view => view.id)).toEqual(['cards'])
  expect((await pending())[view.id]?.status).toBe('draft')
  await writeFile(
    join(workspaceDir, '.moi', 'views', `${view.id}.tsx`),
    "export const config = { title: 'Finished', icon: 'book' }; export default function View() { return <div>Finished</div> }"
  )
  published = []
  await handleBundleViews(event => published.push(event), workspaceId, workspaceDir, false, view.id)
  const layoutIndex = published.findIndex(
    event => (event as { type: string }).type === 'views-list:changed'
  )
  const completedIndex = published.findIndex(
    event => (event as { type: string }).type === 'personal-state:changed'
  )
  expect(layoutIndex).toBeGreaterThanOrEqual(0)
  expect(completedIndex).toBeGreaterThan(layoutIndex)
  expect(published[layoutIndex]).toMatchObject({
    workspaceId,
    views: expect.arrayContaining([expect.objectContaining({ id: view.id, status: 'compiled' })])
  })
  const result = (await list()).views.filter(item => item.id === view.id)
  expect(result).toHaveLength(1)
  expect(result[0].status).toBe('compiled')
  expect(result[0]).toMatchObject({ title: 'Finished', icon: 'book' })
  expect(await pending()).toEqual({})
  expect(await listPendingViews(ws)).toEqual([])
})
