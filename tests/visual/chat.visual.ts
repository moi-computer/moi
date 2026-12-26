import type { WorkspaceState } from '@/lib/types'
import { expect, takeSnapshot } from '@uiverify/bun'

import { HARNESSES, suite, WORKSPACE } from './fixtures'

const { describe, test } = suite(import.meta.path)
const WORKSPACE_PAGE = `/#/workspace/${WORKSPACE}`

describe('Chat', () => {
  // The conversation from the chat playground (chat-states-fixtures.ts) holds
  // every message, tool and notice state; a tall window shows all of it.
  test(
    'every message and tool state',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      await expect(page.getByText('On it — three in flight:')).toBeVisible()
    },
    { viewports: { '': { width: 1280, height: 4400 } } }
  )

  test(
    'new chat',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      await expect(
        page.getByText('Chat with your agent, create widgets and views', { exact: false })
      ).toBeVisible()
      await expect(page.getByPlaceholder('Do anything')).toBeVisible()
    },
    {
      api: {
        [`/api/workspaces/${WORKSPACE}/state`]: {
          revision: 1,
          selected: {},
          sessions: {},
          pendingViews: {}
        },
        [`/api/workspaces/${WORKSPACE}/sessions`]: []
      }
    }
  )

  test('message typed', async page => {
    await page.goto(WORKSPACE_PAGE)
    await page.getByPlaceholder('Do anything').fill('Add a revenue widget for this week')
    await expect(page.getByRole('button', { name: 'Send message' })).not.toBeDisabled()
  })

  test('model picker', async page => {
    await page.goto(WORKSPACE_PAGE)
    await page.getByRole('button', { name: 'Model: Opus' }).click()
    await expect(page.getByRole('menuitemradio', { name: 'Fable' })).toBeVisible()
  })

  test(
    'changing the chat model persists without a layout write',
    async page => {
      const state: WorkspaceState = {
        revision: 1,
        openTabs: [],
        selected: {},
        sessions: {},
        pendingViews: {},
        chatSettings: { model: 'sonnet' }
      }
      let settingsWrites = 0
      let layoutWrites = 0
      await page.route(`**/api/workspaces/${WORKSPACE}/state`, route =>
        route.fulfill({ json: state })
      )
      await page.route(`**/api/workspaces/${WORKSPACE}/state/chat-settings`, async route => {
        expect(route.request().method()).toBe('PATCH')
        settingsWrites++
        state.chatSettings = { model: 'fable' }
        state.revision++
        return route.fulfill({ json: state })
      })
      await page.route(`**/api/workspaces/${WORKSPACE}`, route => {
        if (route.request().method() === 'PUT') layoutWrites++
        return route.fallback()
      })
      await page.goto(WORKSPACE_PAGE)
      await page.getByRole('button', { name: 'Model: Sonnet' }).click()
      await page.getByRole('menuitemradio', { name: 'Fable' }).click()
      await expect(page.getByRole('button', { name: 'Model: Fable' })).toBeVisible()
      expect(settingsWrites).toBe(1)
      expect(layoutWrites).toBe(0)
      await page.goto(WORKSPACE_PAGE)
      await expect(page.getByRole('button', { name: 'Model: Fable' })).toBeVisible()
    },
    { api: { [`/api/workspaces/${WORKSPACE}/sessions`]: [] } }
  )

  test('effort picker', async page => {
    const state: WorkspaceState = {
      revision: 1,
      openTabs: ['views/counter'],
      selected: { overview: 'chat-states', 'views/counter': 'second' },
      sessions: { second: { tabId: 'views/counter' } },
      pendingViews: {},
      chatSettings: { model: 'sonnet', effort: 'low', speedMode: 'fast' }
    }
    await page.route(`**/api/workspaces/${WORKSPACE}/views`, route =>
      route.fulfill({ json: { views: [{ id: 'counter', status: 'compiled', title: 'Counter' }] } })
    )
    await page.route('**/views/counter/module*', route =>
      route.fulfill({ contentType: 'text/javascript', body: 'export default () => "Counter view"' })
    )
    const turn = {
      id: 'existing-turn',
      role: 'user',
      origin: { kind: 'user-input' },
      parts: [{ type: 'text', text: 'Keep a running count' }]
    }
    await page.route('**/sessions/second/events', route =>
      route.fulfill({ json: [{ kind: 'turn', turn }] })
    )
    await page.route(`**/api/workspaces/${WORKSPACE}/state`, route =>
      route.fulfill({ json: state })
    )
    const changes = [{ model: 'opus' }, { effort: 'high' }, { speedMode: 'normal' as const }]
    await page.route(`**/api/workspaces/${WORKSPACE}/state/chat-settings`, route => {
      expect(route.request().method()).toBe('PATCH')
      state.chatSettings = { ...state.chatSettings, ...changes.shift() }
      state.revision++
      route.fulfill({ json: state })
    })
    await page.goto(WORKSPACE_PAGE)
    await page.getByRole('button', { name: 'Model: Sonnet' }).click()
    await page.getByRole('menuitemradio', { name: 'Opus' }).click()
    await page.waitUntil('workspace model saved', () => state.revision === 2)
    await page.getByRole('button', { name: 'Effort: Low' }).click()
    // The middle of the five-step slider selects High.
    await page.locator('[data-slot="slider"]').click()
    await page.waitUntil('workspace effort saved', () => state.revision === 3)
    await page.getByRole('button', { name: 'Disable fast mode' }).click()
    await page.waitUntil('workspace speed saved', () => state.revision === 4)
    // Reopen the workspace on a different view with its own chat.
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'moi:workspace-session',
        JSON.stringify({
          state: { workspaces: { northwind: { activeTab: 'views/counter', chatOpen: true } } },
          version: 0
        })
      )
    })
    await page.goto(`/?reopen#/workspace/${WORKSPACE}`)
    await expect(page.getByText('Counter view', { exact: true })).toBeVisible()
    await expect(page.getByText('Keep a running count', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Model: Opus' })).toBeVisible()
    await page.getByRole('button', { name: 'Effort: High' }).click()
    await expect(page.getByRole('button', { name: 'Enable fast mode' })).toBeVisible()
    await expect(page.getByRole('slider', { name: 'Reasoning effort' })).toBeVisible()
  })

  test(
    'agent signed out in a workspace with a widget',
    async page => {
      let transcriptRequests = 0
      await page.route(`**/api/workspaces/${WORKSPACE}/sessions/*/events`, route => {
        transcriptRequests++
        return route.fallback()
      })
      await page.goto(WORKSPACE_PAGE)
      const setup = page.getByRole('region', { name: 'Workspace setup' })
      await expect(setup.getByRole('heading', { name: 'Set up Claude' })).toBeVisible()
      await setup.getByRole('button', { name: 'Skip for now' }).click()
      await expect(page.getByRole('button', { name: 'Add agent' })).toBeVisible()
      await expect(page.getByRole('region', { name: 'Workspace setup' })).toHaveCount(0)
      await expect(page.getByPlaceholder('Do anything')).toHaveCount(0)
      await expect(page.getByRole('separator', { name: 'Resize chat' })).toHaveCount(0)
      expect(transcriptRequests).toBe(0)
    },
    {
      api: {
        [`/api/workspaces/${WORKSPACE}/widgets`]: {
          widgets: [{ id: 'launch-brief', config: { colSpan: 2, rowSpan: 1 } }]
        },
        '/api/harnesses/status': {
          ...HARNESSES,
          'claude-code': {
            availability: { status: 'login-required', reason: 'Claude is signed out' },
            login: { state: 'pending', id: 'login', url: 'https://example.invalid/login' }
          }
        },
        [`/api/workspaces/${WORKSPACE}/harness`]: {
          harness: 'claude-code',
          availability: { status: 'login-required', reason: 'Claude is signed out' },
          models: []
        }
      }
    }
  )
})

test(
  'chat placement and the open popup survive reload',
  async page => {
    await page.goto(WORKSPACE_PAGE)
    await page.getByRole('button', { name: 'Minimize chat', exact: true }).click()
    await page.goto('/')
    await page.goto(`/?reopen=popup#/workspace/${WORKSPACE}`)
    await expect(page.getByRole('button', { name: 'Dock chat', exact: true })).toBeVisible()
    await takeSnapshot('saved popup')
    await page.getByRole('button', { name: 'Dock chat', exact: true }).click()
    await page.goto('/')
    await page.goto(`/?reopen=1#/workspace/${WORKSPACE}`)
    await expect(page.getByRole('button', { name: 'Minimize chat', exact: true })).toBeVisible()
    await takeSnapshot('saved docked chat')
    await page.getByRole('button', { name: 'Collapse chat', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Agent', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Dock chat', exact: true })).not.toBeVisible()
  },
  { viewports: { '': { width: 1280, height: 900 } } }
)
