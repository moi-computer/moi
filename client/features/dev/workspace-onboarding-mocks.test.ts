import { afterEach, beforeEach, expect, test } from 'bun:test'

import { holdTimers } from '@/lib/testing/held-timers'
import {
  createOnboardingMocks,
  MOCK_CODE_SIGN_IN_URL,
  MOCK_SIGN_IN_URL,
  PREVIEW_WORKSPACE_ID
} from './workspace-onboarding-mocks'

// The mocks pause like a real installer and sign-in. Skip those pauses here.
let timers: ReturnType<typeof holdTimers>
beforeEach(() => {
  timers = holdTimers()
})
afterEach(() => timers.restore())

for (const environment of ['local', 'cloud'] as const) {
  for (const harness of ['claude-code', 'codex'] as const) {
    test(`${environment} ${harness} uses mock instructions and completes without credentials`, async () => {
      const mocks = createOnboardingMocks(environment, harness, 'login')
      const base = `/api/harnesses/${harness}/auth`
      const starting = mocks.request(`${base}/login`, { method: 'POST' })
      expect(
        (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness].login
      ).toEqual({ state: 'starting' })
      await timers.advance(500)
      const login = await (await starting).json()
      expect(login.url).toBe(
        harness === 'claude-code' && environment === 'cloud'
          ? MOCK_CODE_SIGN_IN_URL
          : MOCK_SIGN_IN_URL
      )
      expect(login.codeUrl).toBe(harness === 'claude-code' ? MOCK_CODE_SIGN_IN_URL : undefined)
      expect(login.userCode).toBe(
        harness === 'codex' && environment === 'cloud' ? 'MOCK-1234' : undefined
      )
      if (harness === 'claude-code') {
        expect(
          (
            await mocks.request(`${base}/login/mock-login/code`, {
              method: 'POST',
              body: JSON.stringify({ code: 'wrong' })
            })
          ).status
        ).toBe(400)
        await mocks.request(`${base}/login/mock-login/code`, {
          method: 'POST',
          body: JSON.stringify({ code: 'MOCK-AUTH-CODE' })
        })
      } else mocks.complete()
      expect(
        (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness]
          .availability.status
      ).toBe('available')
    })
  }
}

test('the mock picker starts login for the selected agent and only offers ACP locally', async () => {
  const mocks = createOnboardingMocks('local', 'claude-code', 'picker')
  const starting = mocks.request('/api/harnesses/codex/auth/login', { method: 'POST' })
  await timers.advance(500)
  await starting
  const statuses = await (await mocks.request('/api/harnesses/status')).json()
  expect(statuses.codex.login.state).toBe('pending')
  expect(statuses['claude-code'].login).toBeUndefined()
  expect(statuses['acp:gemini'].availability.status).toBe('available')
  const cloud = createOnboardingMocks('cloud', 'codex', 'picker')
  expect(await (await cloud.request('/api/harnesses/status')).json()).not.toHaveProperty(
    'acp:gemini'
  )
})

test('the install failure preview succeeds on retry', async () => {
  const mocks = createOnboardingMocks('local', 'codex', 'install-error')
  for (const ok of [false, true]) {
    const install = mocks.request('/api/harnesses/codex/auth/install', { method: 'POST' })
    await timers.advance(2000)
    expect((await install).ok).toBe(ok)
  }
})

test('unexpected requests and real workspace IDs cannot fall through to a server', async () => {
  const mocks = createOnboardingMocks('local', 'codex', 'welcome')
  for (const path of [
    '/api/workspaces/real-id',
    '/api/unknown',
    'https://auth.openai.com/authorize'
  ]) {
    await expect(mocks.request(path, { method: 'DELETE' })).rejects.toThrow('Sandbox blocked')
  }
  await expect(mocks.request('/api/workspaces/create', { method: 'POST' })).rejects.toThrow(
    'Sandbox blocked'
  )
  expect(
    (await mocks.request(`/api/workspaces/${PREVIEW_WORKSPACE_ID}`, { method: 'DELETE' })).status
  ).toBe(204)
})

test('missing installation and folder scenarios return the real recovery shapes', async () => {
  for (const scenario of ['install', 'missing-folder'] as const) {
    const mocks = createOnboardingMocks('local', 'codex', scenario)
    const data = await (
      await mocks.request(`/api/workspaces/${PREVIEW_WORKSPACE_ID}/harness?refresh=true`)
    ).json()
    if (scenario === 'missing-folder') expect(data.isFolderMissing).toBe(true)
    else expect(data.availability).toMatchObject({ status: 'unavailable', code: 'not-installed' })
  }
})

for (const harness of ['claude-code', 'codex'] as const) {
  test(`${harness} installation leads into the existing mock login`, async () => {
    const mocks = createOnboardingMocks('local', harness, 'install')
    const base = `/api/harnesses/${harness}/auth`
    expect(
      (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness]
        .availability.code
    ).toBe('not-installed')
    const installing = mocks.request(`${base}/install`, { method: 'POST' })
    expect(
      (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness]
        .availability.code
    ).toBe('not-installed')
    await timers.advance(2000)
    expect((await installing).ok).toBe(true)
    expect(
      (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness]
        .availability.status
    ).toBe('login-required')
    const starting = mocks.request(`${base}/login`, { method: 'POST' })
    await timers.advance(500)
    expect((await (await starting).json()).url).toBe(MOCK_SIGN_IN_URL)
    mocks.complete()
    expect(
      (await (await mocks.request('/api/harnesses/status?refresh=true')).json())[harness]
        .availability.status
    ).toBe('available')
  })
}
