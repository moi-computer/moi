import { expect, takeSnapshot } from '@uiverify/bun'
import type { HarnessLoginState } from '@/lib/types'

import { HARNESSES, suite, WORKSPACE } from './fixtures'

const { describe, test } = suite(import.meta.path)

describe('Settings', () => {
  test(
    'app',
    async page => {
      await page.goto('/#/settings')
      await expect(page.getByText('Moi 0.12.0')).toBeVisible()
      await expect(page.getByText('Updated')).toHaveCount(0)
      await expect(page.getByText('Default', { exact: true })).toHaveCount(1)
      await takeSnapshot('default agent and other available agents')

      await page.getByRole('button', { name: 'More options for Claude' }).click()
      await expect(page.getByRole('menuitem', { name: 'Make default' })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible()
      await takeSnapshot('agent actions')
    },
    {
      viewports: { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } },
      api: {
        '/api/settings': {
          showOnboarding: false,
          autoUpdateSkills: false,
          defaultHarness: 'codex'
        },
        '/api/harnesses/status': {
          ...HARNESSES,
          'acp:gemini': { name: 'Gemini CLI', availability: { status: 'available' } }
        }
      }
    }
  )

  test('agents loading', async page => {
    const statuses = Promise.withResolvers<void>()
    page.route('**/api/harnesses/status', async route => {
      await statuses.promise
      return route.fulfill({ json: HARNESSES })
    })
    const agents = page.getByRole('region', { name: 'Agents' })
    try {
      await page.goto('/#/settings')
      await expect(agents.locator('[aria-busy="true"]')).toBeVisible()
      await takeSnapshot('agents loading')
    } finally {
      statuses.resolve()
    }
    await expect(agents.getByRole('button', { name: /^More options for/ })).toHaveCount(2)
  })

  test(
    'harness login',
    async page => {
      let starts = 0
      let loginState: HarnessLoginState | undefined
      const instructions = { id: 'login', url: 'https://example.invalid/chatgpt' }
      page.route('**/api/harnesses/codex/auth/login', route => {
        expect(route.request().method()).toBe('POST')
        starts++
        loginState =
          starts === 1
            ? { state: 'failed', reason: 'Sign-in failed or expired' }
            : { state: 'pending', ...instructions }
        route.fulfill({ json: instructions })
      })
      page.route('**/api/harnesses/status', route => {
        const codex = {
          availability: { status: 'login-required', reason: 'Signed out' },
          login: loginState
        }
        route.fulfill({ json: { ...HARNESSES, codex } })
      })
      const setup = page.getByRole('button', { name: 'Set up ChatGPT' })
      const dialog = page.getByRole('dialog', { name: 'Set up ChatGPT' })
      const link = dialog.getByRole('link', { name: 'Connect ChatGPT' })
      await page.goto('/#/settings')
      await expect(setup).toBeVisible()
      await expect(page.getByText('Ready', { exact: true })).toBeVisible()
      await takeSnapshot('harnesses with one provider logged out')
      await setup.click()
      await expect(dialog.getByText('Sign-in failed or expired')).toBeVisible()
      await takeSnapshot('expired ChatGPT login')
      await dialog.getByRole('button', { name: 'Try again' }).click()
      await expect(link).toBeVisible()
      expect(starts).toBe(2)
      await takeSnapshot('ChatGPT login from settings')

      // A fresh document closes the dialog but keeps the provider's pending login.
      await page.goto('/?reload#/settings')
      await expect(page.getByText('Needs setup', { exact: true })).toBeVisible()
      await expect(dialog).toHaveCount(0)
      await setup.click()
      await expect(link).toBeVisible()
      expect(starts).toBe(2)
      await dialog.getByRole('button', { name: 'Skip for now' }).click()
      await expect(setup).toBeVisible()
      await expect(dialog).toHaveCount(0)
      await page.getByRole('button', { name: 'More options for Claude' }).click()
      await expect(page.getByRole('menuitem', { name: 'Make default' })).toBeVisible()
      await takeSnapshot('only ready agent with a signed-out default')
    },
    {
      viewports: { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } },
      api: {
        '/api/settings': {
          showOnboarding: false,
          autoUpdateSkills: false,
          defaultHarness: 'codex'
        }
      }
    }
  )

  test('hides a failed status check and shows logout errors on the remaining agent', async page => {
    const codex = { availability: { status: 'unavailable', reason: 'Probe failed' } }
    page.route('**/api/harnesses/status', route => route.fulfill({ json: { ...HARNESSES, codex } }))
    page.route('**/api/harnesses/claude-code/auth/logout', route => route.fulfill({ status: 409 }))
    await page.goto('/#/settings')
    await page.getByRole('button', { name: 'More options for Claude' }).click()
    await page.getByRole('menuitem', { name: 'Log out' }).click()
    await expect(page.getByText('Couldn’t log out. Try again')).toBeVisible()
    await expect(page.getByText('ChatGPT', { exact: true })).toHaveCount(0)
  })

  test(
    'cloud profile',
    async page => {
      await page.goto('/#/settings')
      await expect(page.getByText('Moi 0.12.0')).toBeVisible()
      await expect(page.getByText('Updated on Mar 12, 2025')).toBeVisible()
      await expect(page.getByRole('button', { name: 'More options for ChatGPT' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Change your avatar' })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue(
        'alex@example.com'
      )
    },
    {
      api: {
        '/api/startup': { config: { environment: 'cloud', demo: false, demoInstallUrl: '/' } },
        '/api/version': { version: '0.12.0', builtAt: '2025-03-12T12:00:00Z' },
        '/cloud/api/me': {
          id: 'alex',
          type: 'user',
          name: 'Alex',
          email: 'alex@example.com',
          isAnonymous: false
        }
      }
    }
  )

  for (const environment of ['local', 'cloud'] as const) {
    test(
      `workspace, ${environment} delete`,
      async page => {
        await page.goto(`/#/workspace/${WORKSPACE}`)
        await page.getByRole('button', { name: 'Settings' }).click()
        await page.getByRole('button', { name: 'General' }).click()
        await page.getByRole('button', { name: 'Delete', exact: true }).click()
        if (environment === 'local') {
          await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
        } else {
          const dialog = page.getByRole('alertdialog', { name: `Delete ${WORKSPACE}`, exact: true })
          await expect(dialog.getByRole('button', { name: 'Delete workspace' })).toBeVisible()
        }
      },
      { api: { '/api/startup': { config: { environment, demo: false, demoInstallUrl: '/' } } } }
    )
  }

  test('edit workspace name and icon in General', async page => {
    let saves = 0
    page.route(`**/api/workspaces/${WORKSPACE}/config`, route => {
      expect(route.request().method()).toBe('PUT')
      saves++
      route.fulfill({ status: 204 })
    })
    await page.goto(`/#/workspace/${WORKSPACE}`)
    await page.getByRole('button', { name: 'Settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Space settings' })
    await expect(dialog.getByText('Name', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Icon', { exact: true })).toBeVisible()
    const name = dialog.getByRole('textbox', { name: 'Workspace name' })
    await expect(name).toHaveValue(WORKSPACE)
    await name.fill('Reading room')
    await dialog.getByRole('button', { name: 'Change workspace icon' }).click()
    await page.waitUntil('workspace name saved', () => saves === 1)
    const rocket = page.getByRole('button', { name: 'rocket', exact: true })
    await expect(rocket).toBeVisible()
    await takeSnapshot('workspace icon picker in settings')
    await rocket.click()
    await page.waitUntil('workspace icon saved', () => saves === 2)
  })

  test(
    'agent menu lists ACP agents',
    async page => {
      await page.goto(`/#/workspace/${WORKSPACE}`)
      await page.getByRole('button', { name: 'Settings' }).click()
      await page.getByRole('button', { name: 'Agent', exact: true }).click()
      await expect(page.getByRole('menuitemradio', { name: 'Gemini CLI' })).toBeVisible()
      await expect(page.getByRole('menuitemradio', { name: 'ChatGPT' })).toBeVisible()
      await takeSnapshot('agent menu with an ACP agent')
    },
    {
      api: {
        '/api/harnesses/status': {
          ...HARNESSES,
          'acp:gemini': {
            availability: { status: 'available' },
            name: 'Gemini CLI'
          }
        }
      }
    }
  )

  for (const section of ['General', 'Connectors', 'Environment']) {
    test(`workspace, ${section.toLowerCase()}`, async page => {
      await page.goto(`/#/workspace/${WORKSPACE}`)
      await page.getByRole('button', { name: 'Settings' }).click()
      await page.getByRole('button', { name: section }).click()
      await expect(page.getByRole('heading', { name: section })).toBeVisible()
    })
  }
})
