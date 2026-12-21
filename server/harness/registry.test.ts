import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allHarnesses, harnessFor, isRegisteredHarness } from './registry'
import { setAppSettingsDir } from '../app-settings'
import { DATA_DIR } from '../data-dir'
import { runClaudeAction } from './claude-code/run-action'
import { runCodexAction } from './codex/run-action'
import { z } from 'zod'

afterEach(() => setAppSettingsDir(DATA_DIR))

test('only registered IDs are accepted as harnesses', () => {
  expect(isRegisteredHarness('codex')).toBe(true)
  expect(isRegisteredHarness('constructor')).toBe(false)
  expect(isRegisteredHarness('toString')).toBe(false)
  expect(isRegisteredHarness('__proto__')).toBe(false)
})

test('entries in the harness list register as acp:<id> harnesses', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-harnesses-'))
  try {
    setAppSettingsDir(dir)
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        harnesses: [
          { id: 'sh-agent', name: 'Shell agent', command: 'sh', args: ['-c', 'true'] },
          { id: 'gone', command: 'moi-test-command-that-does-not-exist' },
          { id: 'Bad Id', command: 'sh' }
        ]
      })
    )

    expect(isRegisteredHarness('acp:sh-agent')).toBe(true)
    expect(isRegisteredHarness('acp:Bad Id')).toBe(false)
    expect(isRegisteredHarness('acp:unknown')).toBe(false)
    expect(allHarnesses().map(h => h.id)).toEqual(
      expect.arrayContaining(['claude-code', 'acp:sh-agent', 'acp:gone'])
    )
    const shell = harnessFor('acp:sh-agent')
    expect(await shell.availability!()).toEqual({ status: 'available' })
    expect(shell.name).toBe('Shell agent')
    expect(shell.statusLines?.(Date.now())).toContain('live Shell agent runs  0')
    expect(harnessFor('hermes').statusLines?.(Date.now())).toContain('live Hermes runs  0')
    expect(await harnessFor('acp:gone').availability!()).toMatchObject({
      status: 'unavailable',
      code: 'not-installed'
    })
    // A workspace whose harness left the list keeps its id and says it cannot
    // run, even when the harness id is also a command on PATH.
    expect(harnessFor('acp:unknown').id).toBe('acp:unknown')
    expect(harnessFor('acp:unknown').statusLines?.(Date.now())).toContain('live unknown runs  0')
    expect(await harnessFor('acp:sh').availability!()).toMatchObject({ status: 'unavailable' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('only Claude and Codex expose ephemeral actions through the registry', () => {
  expect(harnessFor('claude-code').runAction).toBe(runClaudeAction)
  expect(harnessFor('codex').runAction).toBe(runCodexAction)
  expect(harnessFor('openclaw').runAction).toBeUndefined()
  expect(harnessFor('hermes').runAction).toBeUndefined()
})

for (const harness of ['claude-code', 'codex'] as const) {
  test(`${harness} rejects an already cancelled action before launching`, async () => {
    await expect(
      harnessFor(harness).runAction!({
        prompt: 'unused',
        resultSchema: z.object({}),
        signal: AbortSignal.abort()
      })
    ).rejects.toThrow('Action cancelled')
  })
}
