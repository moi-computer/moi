import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, spyOn, test } from 'bun:test'

import { resetAppConfig } from '../app-config'
import * as version from '../version'
import { api } from './index'

test('only cloud Settings receives the image build date', async () => {
  const previous = process.env.MOI_ENVIRONMENT
  const builtAt = '2025-03-12T12:00:00Z'
  const read = spyOn(version, 'readCloudImageBuiltAt').mockResolvedValue(builtAt)
  try {
    process.env.MOI_ENVIRONMENT = 'local'
    resetAppConfig()
    const local = await api.request('/api/version')
    expect(await local.json()).toEqual({ version: version.VERSION })
    expect(read).not.toHaveBeenCalled()

    process.env.MOI_ENVIRONMENT = 'cloud'
    resetAppConfig()
    const cloud = await api.request('/api/version')
    expect(await cloud.json()).toEqual({ version: version.VERSION, builtAt })
  } finally {
    read.mockRestore()
    if (previous === undefined) delete process.env.MOI_ENVIRONMENT
    else process.env.MOI_ENVIRONMENT = previous
    resetAppConfig()
  }
})

test('reads the cloud image build time and tolerates missing or invalid metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moi-image-'))
  const path = join(dir, 'version.json')
  try {
    expect(await version.readCloudImageBuiltAt(path)).toBeUndefined()
    await Bun.write(path, '{"builtAt":"unknown"}')
    expect(await version.readCloudImageBuiltAt(path)).toBeUndefined()
    await Bun.write(path, '{"moi":"0.12.0","builtAt":"2025-03-12T12:00:00Z"}')
    expect(await version.readCloudImageBuiltAt(path)).toBe('2025-03-12T12:00:00Z')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
