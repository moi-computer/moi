import { describe, expect, test } from 'bun:test'

import { type DetectionSources, agentBindingFor, detectWorkspaceOwner } from './detect'

const WS = '/tmp/ws'

// Every source empty by default; each test opts into the signals it needs.
function sources(over: Partial<DetectionSources> = {}): Partial<DetectionSources> {
  return {
    hermesProfiles: async () => [],
    openclawAgents: async () => [],
    ...over
  }
}

const profile = (path: string) => ({
  agentId: 'default',
  home: '/home/.hermes',
  path,
  isDefault: true
})

const agent = (path: string) => ({ path, agentId: 'ada', name: 'Ada', isDefault: false })

describe('detectWorkspaceOwner', () => {
  test('returns null when nothing matches', async () => {
    expect(await detectWorkspaceOwner(WS, sources())).toBeNull()
  })

  test('Hermes profile wins over every other signal', async () => {
    const found = await detectWorkspaceOwner(
      WS,
      sources({
        hermesProfiles: async () => [profile(WS)],
        openclawAgents: async () => [agent(WS)]
      })
    )
    expect(found?.harness).toBe('hermes')
    expect(found?.agent).toEqual({ agentId: 'default', isDefault: true })
  })

  test('detects the owning OpenClaw agent', async () => {
    const found = await detectWorkspaceOwner(
      WS,
      sources({
        openclawAgents: async () => [agent(WS)]
      })
    )
    expect(found?.harness).toBe('openclaw')
    expect(found?.agent).toEqual({ agentId: 'ada', name: 'Ada', isDefault: false })
  })

  test('a different path is not a match', async () => {
    const found = await detectWorkspaceOwner(
      WS,
      sources({
        hermesProfiles: async () => [profile('/tmp/other')],
        openclawAgents: async () => [agent('/tmp/other')]
      })
    )
    expect(found).toBeNull()
  })

  test('a failed profile lookup still checks OpenClaw at the normalized path', async () => {
    const found = await detectWorkspaceOwner(
      '/tmp/ws/.',
      sources({
        hermesProfiles: async () => {
          throw new Error('unreachable')
        },
        openclawAgents: async () => [agent(WS)]
      })
    )
    expect(found?.harness).toBe('openclaw')
  })
})

describe('agentBindingFor', () => {
  test('resolves the provider binding for an explicit harness', async () => {
    const src = sources({
      hermesProfiles: async () => [profile(WS)],
      openclawAgents: async () => [agent(WS)]
    })
    expect(await agentBindingFor('hermes', WS, src)).toEqual({
      agentId: 'default',
      isDefault: true
    })
    expect(await agentBindingFor('openclaw', WS, src)).toEqual({
      agentId: 'ada',
      name: 'Ada',
      isDefault: false
    })
  })

  test('is null for directory-only harnesses and unknown paths', async () => {
    const src = sources({ hermesProfiles: async () => [profile(WS)] })
    expect(await agentBindingFor('claude-code', WS, src)).toBeNull()
    expect(await agentBindingFor('codex', WS, src)).toBeNull()
    expect(await agentBindingFor('hermes', '/tmp/other', src)).toBeNull()
  })
})
