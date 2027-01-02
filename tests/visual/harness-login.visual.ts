import { expect, takeSnapshot } from '@uiverify/bun'
import type { StartupResponse, HarnessStatuses } from '@/lib/types'
import type { Identity } from '@/client/features/identity/types'
import { suite } from './fixtures'

const { test } = suite(import.meta.path)

test('workspace onboarding preview switches from cloud to a mock local installation', async page => {
  await page.goto('/#workspace-onboarding')
  await page.getByRole('tab', { name: 'Cloud' }).click()
  await expect(page.getByRole('button', { name: /Gemini CLI/ })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Install Claude' })).toBeVisible()
  await page.getByRole('tab', { name: 'ChatGPT' }).click()
  const install = page.getByRole('button', { name: 'Install ChatGPT' })
  await expect(install).toBeVisible()
  await takeSnapshot('local install')
  await install.click()
  await expect(page.getByRole('button', { name: 'Installing…' })).toBeDisabled()
  await expect(page.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
})

test('cloud ChatGPT waits for sign-in after opening the connection link', async page => {
  await page.goto('/?environment=cloud&harness=codex&scenario=login#workspace-onboarding')
  const connect = page.getByRole('link', { name: 'Connect ChatGPT' })
  const waiting = page.getByRole('status', { name: 'Waiting for sign-in' })
  await expect(connect).toBeVisible()
  await expect(waiting).toHaveCount(0)
  await connect.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  await expect(waiting).toBeVisible()
  await expect(connect).toBeVisible()
})

test('workspace onboarding preview shows the unavailable agent message', async page => {
  await page.goto('/?scenario=unavailable#workspace-onboarding')
  await expect(page.getByRole('heading', { name: 'Your agent is unavailable' })).toBeVisible()
  await expect(page.getByText('Couldn’t reach the agent on this device')).toBeVisible()
})

test('workspace onboarding preview shows the missing folder recovery action', async page => {
  await page.goto('/?scenario=missing-folder#workspace-onboarding')
  await expect(page.getByRole('heading', { name: 'The workspace folder is missing' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete workspace' })).toBeVisible()
})

test('workspace onboarding preview lets you retry a login failure', async page => {
  await page.goto('/?scenario=login-error#workspace-onboarding')
  await expect(page.getByText('Sign-in failed or expired')).toBeVisible()
  await takeSnapshot('login error')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('link', { name: 'Connect Claude' })).toBeVisible()
})

for (const type of ['claude-code', 'codex'] as const) {
  const name = type === 'claude-code' ? 'Claude' : 'ChatGPT'
  test(
    `cloud ${name} login steps`,
    async page => {
      await page.goto('/#/onboarding')
      await page.getByRole('button', { name: new RegExp(name) }).click()
      if (type === 'claude-code') {
        await expect(page.getByRole('textbox', { name: 'Authorization code' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled()
      } else {
        await expect(page.getByRole('link', { name: /Security and login/ })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Copy code' })).toBeVisible()
        await expect(page.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
      }
      await expect(page.getByRole('listitem')).toHaveCount(type === 'codex' ? 3 : 2)
    },
    {
      viewports: { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } },
      api: {
        '/cloud/api/me': {
          id: 'login-test',
          type: 'user',
          name: 'Alex',
          email: 'alex@example.com',
          isAnonymous: false
        } satisfies Identity,
        '/api/startup': {
          config: {
            environment: 'cloud',
            demo: false,
            demoInstallUrl: ''
          }
        } satisfies StartupResponse,
        '/api/settings': { showOnboarding: true, autoUpdateSkills: false },
        '/api/harnesses/status': {
          openclaw: { availability: { status: 'unavailable', reason: 'Not installed' } },
          hermes: { availability: { status: 'unavailable', reason: 'Not installed' } },
          'claude-code': {
            availability: { status: 'login-required', reason: 'Log in' },
            login: {
              state: 'pending',
              id: 'claude',
              url: 'https://example.invalid/claude',
              codeUrl: 'https://example.invalid/claude'
            }
          },
          codex: {
            availability: { status: 'login-required', reason: 'Log in' },
            login: {
              state: 'pending',
              id: 'codex',
              url: 'https://example.invalid/chatgpt',
              userCode: 'ABCD-1234'
            }
          }
        } satisfies HarnessStatuses
      }
    }
  )
}
