import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AppSettings } from '@/lib/types'

import { api } from './api'
import { setAppSettingsDir } from './app-settings'
import { DATA_DIR } from './data-dir'
import { setEventServer } from './events'

let tempDir = ''
let published: unknown[] = []

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'moi-app-settings-'))
  setAppSettingsDir(tempDir)
  published = []
  setEventServer({ publish: (_topic, data) => published.push(JSON.parse(data)) })
})

afterEach(async () => {
  setAppSettingsDir(DATA_DIR)
  await rm(tempDir, { recursive: true, force: true })
  tempDir = ''
})

describe('app settings API', () => {
  test('returns defaults before anything is saved', async () => {
    const response = await api.request('/api/settings')
    const settings = (await response.json()) as AppSettings

    expect(response.status).toBe(200)
    expect(settings).toEqual({ autoUpdateSkills: false, showOnboarding: true })
  })

  test('only exposes public settings on read, update and broadcast', async () => {
    const harnesses = [{ id: 'a', command: 'a', env: { API_KEY: 'secret' } }]
    await Bun.write(
      join(tempDir, 'settings.json'),
      JSON.stringify({ harnesses, privateSetting: 'private' })
    )
    setAppSettingsDir(tempDir)
    expect(await (await api.request('/api/settings')).json()).toEqual({
      autoUpdateSkills: false,
      showOnboarding: true
    })
    const response = await api.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ showOnboarding: false, harnesses: [] })
    })
    const settings = { autoUpdateSkills: false, showOnboarding: false }
    expect(await response.json()).toEqual(settings)
    expect(published).toEqual([{ type: 'app-settings:changed', settings }])
    expect((await Bun.file(join(tempDir, 'settings.json')).json()).harnesses).toEqual(harnesses)
  })

  test('existing settings without the flag get onboarding, saved false survives restart', async () => {
    await Bun.write(join(tempDir, 'settings.json'), JSON.stringify({ autoUpdateSkills: true }))
    setAppSettingsDir(tempDir)
    expect(await (await api.request('/api/settings')).json()).toEqual({
      autoUpdateSkills: true,
      showOnboarding: true
    })
    await api.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ showOnboarding: false })
    })
    setAppSettingsDir(tempDir)
    expect((await (await api.request('/api/settings')).json()).showOnboarding).toBe(false)
  })

  test('persists a patched setting to settings.json', async () => {
    const response = await api.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoUpdateSkills: true, showOnboarding: false })
    })
    const settings = (await response.json()) as AppSettings

    expect(response.status).toBe(200)
    expect(settings.autoUpdateSkills).toBe(true)
    expect(JSON.parse(await Bun.file(join(tempDir, 'settings.json')).text())).toEqual({
      autoUpdateSkills: true,
      showOnboarding: false
    })

    const readBack = await api.request('/api/settings')
    expect(((await readBack.json()) as AppSettings).autoUpdateSkills).toBe(true)

    // Other open clients learn about the change over the live-event channel.
    expect(published).toEqual([
      { type: 'app-settings:changed', settings: { autoUpdateSkills: true, showOnboarding: false } }
    ])
  })

  test('rejects a non-boolean flag and unknown-only patches change nothing', async () => {
    const invalid = await api.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoUpdateSkills: 'yes' })
    })
    expect(invalid.status).toBe(400)

    const unknown = await api.request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nope: true })
    })
    expect(unknown.status).toBe(200)
    expect((await unknown.json()) as AppSettings).toEqual({
      autoUpdateSkills: false,
      showOnboarding: true
    })
  })
})
