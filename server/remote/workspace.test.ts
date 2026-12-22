import { afterEach, beforeEach, test, expect, mock, spyOn } from 'bun:test'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as config from '../app-config'
import * as harness from '../workspaces/harness'
import { DEFAULT_WORKSPACE_STATE_ROOT, setWorkspaceStateRoot } from '../workspace-state'
import * as client from './client'
import { initializeRemoteWorkspace, currentRemoteWorkspace } from './workspace'
import { setRegistryPath, DEFAULT_REGISTRY_PATH, listWorkspaces } from '../workspaces/registry'

beforeEach(() => {
  spyOn(harness, 'chooseWorkspaceHarness').mockResolvedValue('codex')
})
afterEach(() => mock.restore())

test('remote initialization is repeatable and preserves workspace files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'moi-link-')),
    folder = join(root, 'workspace')
  const fetchWorkspaces = spyOn(client, 'fetchRemoteWorkspaces').mockResolvedValue([
    { id: 'board', owner: { id: 'owner', name: 'Owner', email: 'owner@example.com' } }
  ])
  const managedRoot = spyOn(config, 'createdWorkspacesRoot').mockReturnValue(join(root, 'managed'))
  setWorkspaceStateRoot(join(root, 'state'))
  setRegistryPath(join(root, 'registry.json'))
  try {
    await mkdir(folder)
    await Bun.write(join(folder, 'notes.txt'), 'keep me')
    const result = await initializeRemoteWorkspace(folder, {
      user_id: 'owner',
      workspace_id: 'board'
    })
    expect(result.path).toBe(folder)
    expect(result.id).toBe('board')
    expect(await currentRemoteWorkspace(folder)).toEqual({
      path: folder,
      user_id: 'owner',
      workspace_id: 'board'
    })
    expect(await Bun.file(join(folder, '.agents/skills/moi-workspace/SKILL.md')).exists()).toBe(
      true
    )
    expect(await Bun.file(join(folder, '.moi/.workspace.json')).json()).toEqual({
      version: 2,
      remote: { user_id: 'owner', workspace_id: 'board' }
    })
    expect(await Bun.file(join(folder, 'notes.txt')).text()).toBe('keep me')
    await initializeRemoteWorkspace(folder, { user_id: 'owner', workspace_id: 'board' })
    expect(await listWorkspaces()).toMatchObject([{ path: folder, harness: 'codex' }])
    await expect(
      initializeRemoteWorkspace(join(root, 'other'), { user_id: 'stranger', workspace_id: 'board' })
    ).rejects.toThrow('not shared')
  } finally {
    managedRoot.mockRestore()
    setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
    fetchWorkspaces.mockRestore()
    setRegistryPath(DEFAULT_REGISTRY_PATH)
    await rm(root, { recursive: true, force: true })
  }
})

test('remote initialization targets the requested folder even inside a registered parent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'moi-link-parent-'))
  const folder = join(root, 'nested')
  const fetchWorkspaces = spyOn(client, 'fetchRemoteWorkspaces').mockResolvedValue([
    { id: 'parent', owner: { id: 'owner', name: 'Owner', email: 'owner@example.com' } },
    { id: 'child', owner: { id: 'owner', name: 'Owner', email: 'owner@example.com' } }
  ])
  const managedRoot = spyOn(config, 'createdWorkspacesRoot').mockReturnValue(join(root, 'managed'))
  setWorkspaceStateRoot(join(root, 'state'))
  setRegistryPath(join(root, 'registry.json'))
  try {
    await mkdir(folder)
    await initializeRemoteWorkspace(root, { user_id: 'owner', workspace_id: 'parent' })
    const before = await Bun.file(join(root, '.moi/.workspace.json')).text()
    const linked = await initializeRemoteWorkspace(folder, {
      user_id: 'owner',
      workspace_id: 'child'
    })
    expect(linked.path).toBe(folder)
    expect(await currentRemoteWorkspace(folder)).toEqual({
      path: folder,
      user_id: 'owner',
      workspace_id: 'child'
    })
    expect(await Bun.file(join(root, '.moi/.workspace.json')).text()).toBe(before)
    await expect(
      initializeRemoteWorkspace(join(root, 'another'), {
        user_id: 'owner',
        workspace_id: 'child'
      })
    ).rejects.toThrow('already initialized')
    expect(await Bun.file(join(root, 'another/.moi/.workspace.json')).exists()).toBe(false)
  } finally {
    managedRoot.mockRestore()
    setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
    fetchWorkspaces.mockRestore()
    setRegistryPath(DEFAULT_REGISTRY_PATH)
    await rm(root, { recursive: true, force: true })
  }
})
