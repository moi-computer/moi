import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { DATA_DIR } from '../../data-dir'
import { type RegistryAgent, registryAgentDir, registryInstall } from './registry-agents'

const platform = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`

const agent = (id: string, distribution: RegistryAgent['distribution']): RegistryAgent => ({
  id,
  name: id,
  version: '1.0.0',
  distribution
})
const binary = (cmd: string) => ({
  [platform]: { archive: 'https://example.invalid/a.tar.gz', cmd }
})

test('registry agents install into their own versioned folder in the data dir', () => {
  const both = registryInstall(
    agent('both', { binary: binary('./bin/agent'), npx: { package: 'both@1.0.0' } })
  )
  // The platform binary wins: it needs neither Node.js nor uv.
  expect(both).toMatchObject({
    kind: 'binary',
    dir: join(DATA_DIR, 'acp-agents', 'both', '1.0.0'),
    command: join(DATA_DIR, 'acp-agents', 'both', '1.0.0', 'bin', 'agent')
  })
  expect(registryInstall(agent('pkg', { npx: { package: '@s/pkg@1.0.0' } }))?.kind).toBe('npm')
})

test('registry agents cannot name a path outside their folder', () => {
  expect(registryInstall(agent('escape', { binary: binary('../../outside') }))).toBeNull()
  expect(registryInstall(agent('../up', { npx: { package: 'x@1' } }))).toBeNull()
  // `moi harnesses remove` deletes this folder, so `..` must not reach the data dir.
  expect(registryAgentDir('..')).toBeNull()
  expect(registryAgentDir('a/b')).toBeNull()
})
