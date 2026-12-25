import { expect, takeSnapshot } from '@uiverify/bun'

import { HARNESSES, suite, WORKSPACE } from './fixtures'

const { describe, test } = suite(import.meta.path)

describe('Settings', () => {
  test('app', async page => {
    await page.goto('/#/settings')
    await expect(page.getByText('Moi 0.12.0')).toBeVisible()
    await expect(page.getByText('Updated')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  })

  test(
    'cloud profile',
    async page => {
      await page.goto('/#/settings')
      await expect(page.getByText('Moi 0.12.0')).toBeVisible()
      await expect(page.getByText('Updated on Mar 12, 2025')).toBeVisible()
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
