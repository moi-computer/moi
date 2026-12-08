import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { acpAgentsPath, listAcpAgents, setAcpAgentsPath } from './agents'
import { setAcpRegistryPaths } from './registry-agents'

const defaultAgentsPath = acpAgentsPath()
let dir = ''

afterEach(async () => {
  setAcpAgentsPath(defaultAgentsPath)
  await rm(dir, { recursive: true, force: true })
})

const platform = `${process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`

test('registry entries launch the way the cached registry says, with overrides', async () => {
  dir = await mkdtemp(join(tmpdir(), 'acp-registry-'))
  setAcpAgentsPath(join(dir, 'acp-agents.json'))
  setAcpRegistryPaths({ cache: join(dir, 'acp-registry.json'), agents: join(dir, 'agents') })
  const binary = (cmd: string) => ({
    [platform]: { archive: 'https://example.invalid/a.tar.gz', cmd, args: ['acp'] }
  })
  await writeFile(
    join(dir, 'acp-registry.json'),
    JSON.stringify({
      agents: [
        {
          id: 'npx-agent',
          name: 'Npx agent',
          version: '1.0.0',
          distribution: { npx: { package: '@scope/pkg@1.0.0', args: ['--acp'] } }
        },
        {
          id: 'bin-agent',
          name: 'Bin',
          version: '2.0.0',
          distribution: { binary: binary('./bin') }
        },
        {
          id: 'escape',
          name: 'Escape',
          version: '1.0.0',
          distribution: { binary: binary('../../outside') }
        }
      ]
    })
  )
  await writeFile(
    acpAgentsPath(),
    JSON.stringify({
      agents: [
        { registry: 'npx-agent', name: 'Renamed' },
        { registry: 'bin-agent' },
        { registry: 'escape' }
      ]
    })
  )

  expect(listAcpAgents()).toEqual([
    {
      id: 'npx-agent',
      name: 'Renamed',
      command: 'npx',
      args: ['-y', '@scope/pkg@1.0.0', '--acp']
    },
    {
      id: 'bin-agent',
      name: 'Bin',
      command: join(dir, 'agents', 'bin-agent', '2.0.0', 'bin'),
      args: ['acp'],
      download: {
        url: 'https://example.invalid/a.tar.gz',
        dir: join(dir, 'agents', 'bin-agent', '2.0.0')
      }
    }
  ])
})
