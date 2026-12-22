import { describe, expect, spyOn, test } from 'bun:test'
import { tmpdir } from 'node:os'

import * as executable from '../executable'
import * as launcher from '../../agent-launcher'
import * as workspaceEnv from '../../workspaces/env'

import {
  archiveCodexThread,
  codexCliOutdated,
  codexSupportsAdditionalContext,
  getCodexClient,
  getCodexSessions,
  interruptCodexTurn,
  killAllCodexClients,
  parseCodexCliVersion,
  stopSharedCodexClients
} from './client'

test('logout closes the default and shared Codex clients but leaves workspace credentials alone', async () => {
  const lookup = spyOn(executable, 'requireHarnessExecutable').mockReturnValue('fake-codex')
  const launch = spyOn(launcher, 'agentCommand').mockReturnValue([
    process.execPath,
    '-e',
    `for await (const line of console) {
      const { id } = JSON.parse(line)
      if (id !== undefined) console.log(JSON.stringify({ id, result: {} }))
    }`
  ])
  const env = spyOn(workspaceEnv, 'resolveWorkspaceEnv')
    .mockResolvedValueOnce({ OPENAI_MODEL: 'custom' })
    .mockResolvedValueOnce({ OPENAI_API_KEY: 'workspace-key' })
  try {
    const account = await getCodexClient()
    const shared = await getCodexClient(process.cwd())
    const independent = await getCodexClient(tmpdir())
    stopSharedCodexClients()
    expect(account.isAlive()).toBe(false)
    expect(shared.isAlive()).toBe(false)
    expect(independent.isAlive()).toBe(true)
    expect(await getCodexClient(tmpdir())).toBe(independent)
    expect(await getCodexClient()).not.toBe(account)
  } finally {
    killAllCodexClients()
    env.mockRestore()
    launch.mockRestore()
    lookup.mockRestore()
  }
})

test('session listing propagates startup failures instead of returning empty history', async () => {
  const error = new Error('Codex unavailable during restart')
  const lookup = spyOn(executable, 'requireHarnessExecutable').mockImplementation(() => {
    throw error
  })
  try {
    await expect(getCodexSessions('/codex-startup-failure-test')).rejects.toBe(error)
  } finally {
    lookup.mockRestore()
  }
})

describe('codexSupportsAdditionalContext', () => {
  test('accepts versions at and above 0.135.0', () => {
    expect(codexSupportsAdditionalContext('codex_cli_rs/0.135.0 (Linux x86_64)')).toBe(true)
    expect(codexSupportsAdditionalContext('codex_cli_rs/0.144.5 (Mac OS 15.1)')).toBe(true)
    expect(codexSupportsAdditionalContext('codex_cli_rs/1.0.0')).toBe(true)
  })

  test('rejects versions below 0.135.0', () => {
    expect(codexSupportsAdditionalContext('codex_cli_rs/0.134.9 (Linux x86_64)')).toBe(false)
    expect(codexSupportsAdditionalContext('codex_cli_rs/0.99.0')).toBe(false)
  })

  test('gates to false on missing or unparsable userAgent', () => {
    expect(codexSupportsAdditionalContext(undefined)).toBe(false)
    expect(codexSupportsAdditionalContext('')).toBe(false)
    expect(codexSupportsAdditionalContext('codex_cli_rs')).toBe(false)
  })
})

describe('parseCodexCliVersion', () => {
  test('extracts the version from an initialize userAgent', () => {
    expect(parseCodexCliVersion('codex_cli_rs/0.45.0 (Mac OS 15.1; arm64)')).toBe('0.45.0')
    expect(parseCodexCliVersion('codex_cli_rs/0.150.1')).toBe('0.150.1')
  })

  test('returns undefined for missing or unparsable userAgent', () => {
    expect(parseCodexCliVersion(undefined)).toBeUndefined()
    expect(parseCodexCliVersion('')).toBeUndefined()
    expect(parseCodexCliVersion('codex_cli_rs')).toBeUndefined()
  })
})

describe('codexCliOutdated', () => {
  test('flags versions below the supported floor', () => {
    expect(codexCliOutdated('0.45.0')).toBe(true)
    expect(codexCliOutdated('0.88.0')).toBe(true)
  })

  test('accepts versions at and above the supported floor', () => {
    expect(codexCliOutdated('0.89.0')).toBe(false)
    expect(codexCliOutdated('0.150.1')).toBe(false)
    expect(codexCliOutdated('1.0.0')).toBe(false)
  })

  test('never flags unknown versions or 0.0.0 dev builds', () => {
    expect(codexCliOutdated(undefined)).toBe(false)
    expect(codexCliOutdated('0.0.0')).toBe(false)
  })
})

test('Codex interrupt and archive use the expected RPC order', async () => {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const client = {
    rpc: async <T>(method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params })
      return undefined as T
    }
  }

  await interruptCodexTurn(client, 'thread-1', 'turn-1')
  await archiveCodexThread(client, 'thread-1')

  expect(calls).toEqual([
    {
      method: 'turn/interrupt',
      params: { threadId: 'thread-1', turnId: 'turn-1' }
    },
    {
      method: 'thread/archive',
      params: { threadId: 'thread-1' }
    }
  ])
})
