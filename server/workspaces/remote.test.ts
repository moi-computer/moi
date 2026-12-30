import * as harness from './harness'
import { initializeRemoteWorkspace } from '../remote/workspace'
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as remote from '../remote/client'
import * as config from '../app-config'
import { startRemoteWorkspaceSync, syncRemoteWorkspaces } from './remote'
import { createRemoteWorkspaceReference } from './remote-workspace-reference'
import {
  createWorkspaceDirectory,
  DEFAULT_REGISTRY_PATH,
  listWorkspaces,
  registerWorkspace,
  unregisterWorkspace,
  setRegistryPath,
  setWorkspaceTrashed
} from './registry'
import {
  DEFAULT_WORKSPACE_STATE_ROOT,
  setWorkspaceStateRoot,
  updateWorkspaceState
} from '../workspace-state'
import { initializeRemoteWorkspaceConfig } from './layout'
let root: string
const target = { user_id: 'alice', workspace_id: 'board' }
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moi-remote-'))
  setRegistryPath(join(root, 'registry.json'))
  setWorkspaceStateRoot(join(root, 'state'))
  spyOn(harness, 'chooseWorkspaceHarness').mockResolvedValue(undefined)
  spyOn(config, 'createdWorkspacesRoot').mockReturnValue(join(root, 'spaces'))
  spyOn(remote, 'fetchRemoteWorkspaces').mockResolvedValue(
    ['alice', 'bob'].map(id => ({
      id: 'board',
      owner: { id, name: id, email: `${id}@example.com` }
    }))
  )
})
afterEach(async () => {
  mock.restore()
  setRegistryPath(DEFAULT_REGISTRY_PATH)
  setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
  await rm(root, { recursive: true, force: true })
})
test('concurrent opens provision once and later opens leave the reference and skill untouched', async () => {
  const [first, second] = await Promise.all([
    syncRemoteWorkspaces(target),
    syncRemoteWorkspaces(target)
  ])
  expect(basename(first!.path)).toBe('board')
  expect(first!.id).toBe('board')
  expect(first!.pendingScreens).toEqual({ welcome: true })
  expect(first!.id).toBe(second!.id)
  const file = Bun.file(join(first!.path, '.moi/.workspace.json'))
  expect(await file.json()).toEqual({ version: 2, remote: target })
  expect(await Bun.file(join(first!.path, '.moi/package.json')).exists()).toBe(false)
  const skill = join(first!.path, '.agents/skills/moi-workspace/SKILL.md')
  expect(await Bun.file(skill).exists()).toBe(true)
  await Bun.write(skill, 'Personal skill version')
  await Bun.write(file, JSON.stringify({ version: 2, remote: target, layoutMode: 'fullscreen' }))
  spyOn(harness, 'chooseWorkspaceHarness').mockResolvedValue('claude-code')
  expect(await syncRemoteWorkspaces(target)).toEqual(first)
  expect((await file.json()).layoutMode).toBe('fullscreen')
  expect(await Bun.file(skill).text()).toBe('Personal skill version')
  const other = await syncRemoteWorkspaces({ ...target, user_id: 'bob' })
  expect(basename(other!.path)).toBe('board-2')
  expect(other!.id).toBe('board-2')
  expect(await listWorkspaces()).toHaveLength(2)
})
test('a remote workspace keeps the visitor’s ready agent in the local registry', async () => {
  const choose = spyOn(harness, 'chooseWorkspaceHarness').mockResolvedValue('acp:demo')
  const entry = await syncRemoteWorkspaces(target)
  expect(entry?.harness).toBe('acp:demo')
  expect(await Bun.file(join(entry!.path, '.moi/.workspace.json')).json()).toEqual({
    version: 2,
    remote: target
  })
  choose.mockResolvedValue('claude-code')
  expect((await syncRemoteWorkspaces(target))?.harness).toBe('acp:demo')
})

test('manual references are reused and malformed addresses create nothing', async () => {
  const path = join(root, 'manual')
  await initializeRemoteWorkspaceConfig(path, target)
  await registerWorkspace(path, { id: 'legacy-id' })
  expect(await syncRemoteWorkspaces(target)).toMatchObject({ id: 'legacy-id', path })
  expect(await initializeRemoteWorkspace(path, target)).toMatchObject({ id: 'legacy-id', path })
  await expect(syncRemoteWorkspaces({ ...target, user_id: '../unknown' })).rejects.toThrow(
    'Invalid remote owner ID'
  )
  expect(await listWorkspaces()).toHaveLength(1)
})
test('a matching reference left before registration is reused on retry', async () => {
  const path = join(root, 'spaces', 'board')
  await mkdir(path, { recursive: true })
  await initializeRemoteWorkspaceConfig(path, target)
  expect((await syncRemoteWorkspaces(target))!.path).toBe(path)
})

test('local creation and remote joins share the same available IDs', async () => {
  const spaces = join(root, 'spaces')
  await mkdir(join(spaces, 'board'), { recursive: true })
  await registerWorkspace(join(root, 'other'), { id: 'board-2' })
  await setWorkspaceTrashed('board-2', true, async () => {})
  const old = await registerWorkspace(join(root, 'unregistered'), { id: 'board-3' })
  await updateWorkspaceState(old, state => void (state.pinnedSessionId = 'old-chat'))
  await unregisterWorkspace(old.id)
  const local = await createWorkspaceDirectory('Böard', spaces)
  expect(local).toBe(join(spaces, 'board-4'))
  // Local creation reserves the folder before registration. A CLI join can happen in between.
  const manual = join(root, 'client-work')
  expect(await initializeRemoteWorkspace(manual, { ...target, user_id: 'bob' })).toMatchObject({
    id: 'board-5',
    path: manual
  })
  await registerWorkspace(local, { id: basename(local) })
  expect(await syncRemoteWorkspaces(target)).toMatchObject({
    id: 'board-6',
    path: join(spaces, 'board-6')
  })
  expect(await Bun.file(join(spaces, 'board/.moi/.workspace.json')).exists()).toBe(false)
})

test('app and CLI joins preserve a full-length owner ID and shorten only to fit a suffix', async () => {
  const base = 'A_b'.padEnd(64, 'x')
  const folder = join(root, 'client-work')
  const [app, cli] = await Promise.all([
    createRemoteWorkspaceReference({ user_id: 'alice', workspace_id: base }),
    createRemoteWorkspaceReference({ user_id: 'bob', workspace_id: base }, { path: folder })
  ])
  expect(app.id).toBe(base)
  expect(basename(app.path)).toBe(base)
  expect(cli.id).toBe(base.slice(0, 62) + '-2')
  expect(cli.path).toBe(folder)
  expect(cli.remote?.workspace_id).toBe(base)
})

test('independent CLI processes joining different owners keep both registrations', async () => {
  const code = `
    import { createRemoteWorkspaceReference } from './server/workspaces/remote-workspace-reference'
    import { setRegistryPath } from './server/workspaces/registry'
    const [root, owner] = Bun.argv.slice(1)
    setRegistryPath(root + '/registry.json')
    await createRemoteWorkspaceReference({ user_id: owner, workspace_id: 'board' }, { path: root + '/' + owner })
  `
  const children = ['alice', 'bob'].map(owner =>
    Bun.spawn([process.execPath, '-e', code, root, owner], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, MOI_DATA_DIR: root },
      stderr: 'inherit'
    })
  )
  expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0])
  const entries = await listWorkspaces()
  expect(entries.map(entry => entry.id).sort()).toEqual(['board', 'board-2'])
  expect(entries.map(entry => entry.remote?.user_id).sort()).toEqual(['alice', 'bob'])
})

test('first open with an unavailable membership list creates nothing', async () => {
  spyOn(remote, 'fetchRemoteWorkspaces').mockRejectedValue(new Error('offline'))
  await expect(syncRemoteWorkspaces(target)).rejects.toThrow('offline')
  expect(await listWorkspaces()).toHaveLength(0)
})

test.each(['a b', '-board', 'a:b', 'create'])(
  'UI and CLI reject the same invalid workspace ID: %s',
  async workspace_id => {
    const invalid = { user_id: 'alice', workspace_id }
    await expect(syncRemoteWorkspaces(invalid)).rejects.toThrow()
    await expect(initializeRemoteWorkspace(join(root, 'invalid'), invalid)).rejects.toThrow()
    expect(await listWorkspaces()).toEqual([])
    expect(await Bun.file(join(root, 'invalid/.moi/.workspace.json')).exists()).toBe(false)
  }
)

test('sync creates references before first open and skips inaccessible workspaces', async () => {
  await syncRemoteWorkspaces()
  expect(await listWorkspaces()).toHaveLength(2)
  expect(await syncRemoteWorkspaces({ ...target, user_id: 'other' })).toBeUndefined()
})

test('opening a remote workspace after accepting an invitation rechecks membership after an older sync', async () => {
  const started = Promise.withResolvers<void>()
  const oldList = Promise.withResolvers<Awaited<ReturnType<typeof remote.fetchRemoteWorkspaces>>>()
  const fetch = spyOn(remote, 'fetchRemoteWorkspaces').mockImplementationOnce(() => {
    started.resolve()
    return oldList.promise
  })
  const background = syncRemoteWorkspaces()
  await started.promise
  const opening = syncRemoteWorkspaces(target)
  oldList.resolve([])
  await background
  expect((await opening)?.remote).toEqual(target)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('signed-out startup is quiet while opening a remote workspace still asks for login', async () => {
  spyOn(config, 'getAppConfig').mockReturnValue({ ...config.getAppConfig(), environment: 'cloud' })
  const signedOut = new remote.CloudSignInRequired('Sign in with moi remote login')
  spyOn(remote, 'fetchRemoteWorkspaces').mockRejectedValue(signedOut)
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const interval = spyOn(globalThis, 'setInterval')
  startRemoteWorkspaceSync()
  const timer = interval.mock.results[0]
  if (timer.type === 'return') clearInterval(timer.value)
  // The explicit open runs after the startup sync under the same lock.
  await expect(syncRemoteWorkspaces(target)).rejects.toBe(signedOut)
  expect(warn).not.toHaveBeenCalled()
})
