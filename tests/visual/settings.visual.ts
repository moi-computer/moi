import { expect, takeSnapshot } from '@uiverify/bun'

import { HARNESSES, suite, WORKSPACE } from './fixtures'

const { describe, test } = suite(import.meta.path)

describe('Settings', () => {
  test('app', async page => {
    await page.goto('/#/settings')
    await expect(page.getByText('Moi 0.12.0')).toBeVisible()
    await expect(page.getByText('Updated')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Log out Claude' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log out ChatGPT' })).toBeVisible()
    await expect(page.getByText('Ready', { exact: true })).toHaveCount(2)
  })

  test('agents loading', async page => {
    const statuses = Promise.withResolvers<void>()
    page.route('**/api/harnesses/status', async route => {
      await statuses.promise
      return route.fulfill({ json: HARNESSES })
    })
    const agents = page.getByRole('region', { name: 'Agents' })
    const skeletons = agents.locator('[data-slot="skeleton"]')
    try {
      await page.goto('/#/settings')
      await expect(agents.getByRole('heading', { name: 'Agents' })).toBeVisible()
      await expect(agents.locator('[data-slot="field"]')).toHaveCount(2)
      await expect(skeletons).toHaveCount(8)
      await takeSnapshot('agents loading')
    } finally {
      statuses.resolve()
    }
    await expect(agents.getByRole('button')).toHaveCount(2)
    await expect(skeletons).toHaveCount(0)
  })

  test(
    'harness login',
    async page => {
      let started = false
      const instructions = { id: 'login', url: 'https://example.invalid/chatgpt' }
      page.route('**/api/harnesses/codex/auth/login', route => {
        expect(route.request().method()).toBe('POST')
        started = true
        route.fulfill({ json: instructions })
      })
      page.route('**/api/harnesses/status', route => {
        route.fulfill({
          json: {
            ...HARNESSES,
            codex: {
              availability: { status: 'login-required', reason: 'Signed out' },
              login: started ? { state: 'pending', ...instructions } : undefined
            }
          }
        })
      })
      await page.goto('/#/settings')
      const login = page.getByRole('button', { name: 'Log in ChatGPT' })
      await expect(login).toBeVisible()
      await expect(page.getByRole('button', { name: 'Log out Claude' })).toBeVisible()
      await takeSnapshot('harnesses with one provider logged out')
      await login.click()
      const dialog = page.getByRole('dialog', { name: 'Log in to ChatGPT' })
      await expect(dialog.getByRole('heading', { name: 'Set up ChatGPT' })).toBeVisible()
      await expect(dialog.getByRole('link', { name: 'Open ChatGPT' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Log in', exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Home' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Back to Settings' })).toHaveCount(0)
      await takeSnapshot('ChatGPT login from settings')
      // Change the query so the browser loads a new document for the same route.
      await page.goto('/?reload#/settings')
      await expect(login).toBeVisible()
      await expect(page.getByText('Login required', { exact: true })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await login.click()
      await expect(dialog.getByRole('link', { name: 'Open ChatGPT' })).toBeVisible()
    },
    {
      viewports: { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } }
    }
  )

  test(
    'hide an agent whose status check failed',
    async page => {
      await page.goto('/#/settings')
      await expect(page.getByRole('button', { name: 'Log out ChatGPT' })).toBeVisible()
      await expect(page.getByText('Claude', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    },
    {
      api: {
        '/api/harnesses/status': {
          ...HARNESSES,
          'claude-code': { availability: { status: 'unavailable', reason: 'Probe failed' } }
        }
      }
    }
  )

  test('harness logout failure', async page => {
    page.route('**/api/harnesses/claude-code/auth/logout', route => {
      route.fulfill({ status: 409 })
    })
    await page.goto('/#/settings')
    await page.getByRole('button', { name: 'Log out Claude' }).click()
    await expect(page.getByText('Couldn’t log out. Try again')).toBeVisible()
  })

  test(
    'cloud profile',
    async page => {
      await page.goto('/#/settings')
      await expect(page.getByText('Moi 0.12.0')).toBeVisible()
      await expect(page.getByText('Updated on Mar 12, 2025')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Log out ChatGPT' })).toBeVisible()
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
