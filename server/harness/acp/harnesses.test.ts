import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setAppSettingsDir } from '../../app-settings'
import { DATA_DIR } from '../../data-dir'
import { addAcpHarness, listAcpHarnesses, removeAcpHarness } from './harnesses'

let dir = ''

afterEach(async () => {
  setAppSettingsDir(DATA_DIR)
  await rm(dir, { recursive: true, force: true })
})

// Writes within one file-timestamp tick share a modification time.
test('the harness list reflects back-to-back writes', async () => {
  dir = await mkdtemp(join(tmpdir(), 'acp-harnesses-'))
  setAppSettingsDir(dir)
  for (let i = 0; i < 20; i++) {
    addAcpHarness({ id: `agent-${i}`, name: 'Agent', command: 'agent', args: [] })
    expect(listAcpHarnesses().map(config => config.id)).toEqual([`agent-${i}`])
    removeAcpHarness(`agent-${i}`)
    expect(listAcpHarnesses()).toEqual([])
  }
})
