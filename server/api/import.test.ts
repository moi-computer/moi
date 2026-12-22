import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { WorkspaceHarness } from '@/lib/types'

import { api } from './index'
import { getAppSettings, saveAppSettings, setAppSettingsDir } from '../app-settings'
import { DATA_DIR } from '../data-dir'
import { chooseWorkspaceHarness } from '../workspaces/harness'
import { harnessStore } from '../harness/auth'
import { claudeCodeHarness } from '../harness/claude-code'
import { codexHarness } from '../harness/codex'
import {
  DEFAULT_REGISTRY_PATH,
  getWorkspace,
  registerWorkspace,
  setRegistryPath
} from '../workspaces/registry'

let tempDir: string
const originalClaudeAuthStatus = claudeCodeHarness.authStatus
const originalClaudeAvailability = claudeCodeHarness.availability
const originalCodexAvailability = codexHarness.availability
const originalCodexAuthStatus = codexHarness.authStatus
const originalCodexStartLogin = codexHarness.startLogin
const originalClaudeListModels = claudeCodeHarness.listModels
const originalCodexListModels = codexHarness.listModels

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'moi-api-import-'))
  setAppSettingsDir(tempDir)
  setRegistryPath(join(tempDir, 'workspaces.json'))
  claudeCodeHarness.authStatus = async () => ({ status: 'available' })
  claudeCodeHarness.availability = async () => ({ status: 'available' })
  codexHarness.availability = async () => ({ status: 'available' })
  codexHarness.authStatus = async () => ({ status: 'login-required', reason: 'Signed out' })
  harnessStore.invalidate('claude-code')
  harnessStore.invalidate('codex')
  // /harness bundles the model catalog; keep the probe out of these tests.
  claudeCodeHarness.listModels = async () => []
  codexHarness.listModels = async () => []
})

afterEach(async () => {
  claudeCodeHarness.authStatus = originalClaudeAuthStatus
  harnessStore.invalidate('claude-code')
  claudeCodeHarness.availability = originalClaudeAvailability
  codexHarness.availability = originalCodexAvailability
  harnessStore.invalidate('codex')
  codexHarness.authStatus = originalCodexAuthStatus
  codexHarness.startLogin = originalCodexStartLogin
  claudeCodeHarness.listModels = originalClaudeListModels
  codexHarness.listModels = originalCodexListModels
  setAppSettingsDir(DATA_DIR)
  setRegistryPath(DEFAULT_REGISTRY_PATH)
  await rm(tempDir, { recursive: true, force: true })
})

describe('workspace import harness', () => {
  test.each([
    ['selects the only ready agent', true, false, undefined, 'claude-code'],
    ['initializes from the first available agent', true, true, undefined, 'claude-code'],
    ['uses the saved default when both agents are ready', true, true, 'codex', 'codex'],
    [
      'preserves an expired default without assigning a different agent',
      false,
      true,
      'claude-code',
      undefined
    ],
    ['imports without an agent when both are signed out', false, false, undefined, undefined]
  ] as const)('%s', async (_, claude, codex, defaultHarness, expected) => {
    if (defaultHarness) saveAppSettings({ defaultHarness })
    const signedOut = { status: 'login-required', reason: 'Signed out' } as const
    claudeCodeHarness.authStatus = async () => (claude ? { status: 'available' } : signedOut)
    codexHarness.authStatus = async () => (codex ? { status: 'available' } : signedOut)
    const path = join(tempDir, 'project')
    await mkdir(join(path, '.moi'), { recursive: true })
    await Bun.write(join(path, '.moi', 'package.json'), '{}')
    const response = await api.request('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    })
    expect(response.status).toBe(201)
    const entry = await response.json()
    expect(entry.harness).toBe(expected)
    expect(getAppSettings().defaultHarness).toBe(defaultHarness ?? expected)
    if (expected === 'claude-code') {
      const skill = join(path, '.claude', 'skills', 'moi-workspace', 'SKILL.md')
      expect(await Bun.file(skill).exists()).toBe(true)
    }
    const snapshot = await (await api.request(`/api/workspaces/${entry.id}/harness`)).json()
    expect(snapshot.harness).toBe(expected)
    if (!expected) expect(snapshot.availability.status).toBe('login-required')
  })

  test('replacing a removed default checks each candidate once, even with cached readiness', async () => {
    saveAppSettings({ defaultHarness: 'acp:removed' })
    await harnessStore.getAvailability('claude-code')
    claudeCodeHarness.authStatus = mock(async () => ({
      status: 'login-required' as const,
      reason: 'Signed out externally'
    }))
    codexHarness.authStatus = mock(async () => ({ status: 'available' as const }))

    expect(await chooseWorkspaceHarness()).toBe('codex')
    expect(getAppSettings().defaultHarness).toBe('codex')
    expect(claudeCodeHarness.authStatus).toHaveBeenCalledTimes(1)
    expect(codexHarness.authStatus).toHaveBeenCalledTimes(1)
  })

  test('connecting rechecks a cached shared login before assigning the agent', async () => {
    const ws = await registerWorkspace(tempDir)
    expect((await harnessStore.getAvailability('claude-code')).status).toBe('available')
    claudeCodeHarness.authStatus = async () => ({ status: 'login-required', reason: 'Signed out' })

    const response = await api.request(`/api/workspaces/${ws.id}/harness`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ harness: 'claude-code', expected: {} })
    })
    expect(response.status).toBe(409)
    expect(await response.text()).toBe('Signed out')
    expect((await getWorkspace(ws.id))?.harness).toBeUndefined()
  })

  test('unassigned workspaces return empty chat and connector data without calling Claude', async () => {
    const ws = await registerWorkspace(tempDir)
    const sessions = spyOn(claudeCodeHarness, 'listSessions').mockResolvedValue([])
    const events = spyOn(claudeCodeHarness, 'sessionEvents').mockResolvedValue([])
    const connectors = spyOn(claudeCodeHarness, 'mcpStatus').mockResolvedValue([])
    try {
      const base = `/api/workspaces/${ws.id}`
      for (const suffix of ['/sessions', '/sessions/test/events', '/mcp']) {
        expect(await (await api.request(base + suffix)).json()).toEqual([])
      }
      const stream = await api.request(base + '/mcp?stream=true')
      expect(await stream.json()).toEqual({ connectors: [], done: true })
      expect(sessions).not.toHaveBeenCalled()
      expect(events).not.toHaveBeenCalled()
      expect(connectors).not.toHaveBeenCalled()
    } finally {
      sessions.mockRestore()
      events.mockRestore()
      connectors.mockRestore()
    }
  })

  test('rejects an unknown harness', async () => {
    const response = await api.request('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(tempDir, 'workspace'), harness: 'unknown-provider' })
    })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe('Unknown workspace type')
  })

  test.each([
    {
      id: 'claude-code' as const,
      harness: claudeCodeHarness,
      reason: 'Run in terminal to install Claude Code: curl -fsSL https://claude.ai/install.sh | sh'
    },
    {
      id: 'codex' as const,
      harness: codexHarness,
      reason:
        'Run in terminal to install Codex: curl -fsSL https://chatgpt.com/codex/install.sh | sh'
    }
  ])('rejects unavailable $id before provisioning', async ({ id, harness, reason }) => {
    harness.availability = async () => ({ status: 'unavailable', reason })
    const workspacePath = join(tempDir, id)

    const response = await api.request('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: workspacePath, harness: id })
    })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe(reason)
    expect(await Bun.file(join(workspacePath, '.moi', 'package.json')).exists()).toBe(false)
  })

  test.each([
    {
      id: 'claude-code' as const,
      harness: claudeCodeHarness,
      reason: 'Run in terminal to install Claude Code: curl -fsSL https://claude.ai/install.sh | sh'
    },
    {
      id: 'codex' as const,
      harness: codexHarness,
      reason:
        'Run in terminal to install Codex: curl -fsSL https://chatgpt.com/codex/install.sh | sh'
    }
  ])('reports unavailable $id for a registered workspace', async ({ id, harness, reason }) => {
    harness.availability = async () => ({ status: 'unavailable', reason })
    await mkdir(join(tempDir, id))
    const entry = await registerWorkspace(join(tempDir, id), { harness: id })

    const response = await api.request(`/api/workspaces/${entry.id}/harness`)

    expect(response.status).toBe(200)
    const snapshot = (await response.json()) as WorkspaceHarness
    expect(snapshot.harness).toBe(id)
    expect(snapshot.hasAuthOverrides).toBe(false)
    const status = await api.request('/api/harnesses/status?refresh=true')
    expect((await status.json())[id].availability).toEqual({ status: 'unavailable', reason })
  })

  test('reports a signed-out workspace and starts its login', async () => {
    codexHarness.availability = async ws =>
      ws
        ? {
            status: 'login-required',
            reason: 'Codex is signed out. Sign in to send messages'
          }
        : { status: 'available' }
    codexHarness.startLogin = async () => ({ id: 'attempt', url: 'https://example.com/login' })
    await mkdir(join(tempDir, 'codex-login'))
    const entry = await registerWorkspace(join(tempDir, 'codex-login'), { harness: 'codex' })

    const response = await api.request('/api/harnesses/status')
    expect((await response.json()).codex.availability.status).toBe('login-required')

    const login = await api.request(`/api/harnesses/codex/auth/login`, {
      method: 'POST'
    })
    expect(await login.json()).toEqual({ id: 'attempt', url: 'https://example.com/login' })

    // A second start reuses the instructions. Only global auth reports the ceremony.
    const rejoin = await api.request(`/api/harnesses/codex/auth/login`, {
      method: 'POST'
    })
    expect(await rejoin.json()).toEqual({ id: 'attempt', url: 'https://example.com/login' })
    const pending = await api.request(`/api/workspaces/${entry.id}/harness`)
    expect(await pending.json()).not.toHaveProperty('login')
    const auth = await api.request('/api/harnesses/status')
    expect((await auth.json()).codex.login).toEqual({
      state: 'pending',
      id: 'attempt',
      url: 'https://example.com/login'
    })
  })
})

test('remote import returns its owner reference and preserves the config', async () => {
  const path = join(tempDir, 'remote-reference')
  await mkdir(join(path, '.moi'), { recursive: true })
  const config = {
    version: 2,
    remote: { user_id: 'alice', workspace_id: 'board' },
    layoutMode: 'split'
  }
  const file = Bun.file(join(path, '.moi/.workspace.json'))
  await Bun.write(file, JSON.stringify(config))
  const response = await api.request('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, harness: 'codex' })
  })
  expect(response.status).toBe(201)
  expect((await response.json()).remote).toEqual(config.remote)
  expect(await file.json()).toEqual(config)
  expect(await Bun.file(join(path, '.agents/skills/moi-workspace/SKILL.md')).exists()).toBe(true)
  expect(await Bun.file(join(path, '.moi/package.json')).exists()).toBe(false)
})
