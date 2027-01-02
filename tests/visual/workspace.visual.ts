import { createTLSchema, toRichText } from '@tldraw/tlschema'
import { DEFAULT_VIEWPORT, expect, type Page, takeSnapshot } from '@uiverify/bun'

import type { IdentityHostApi } from '@/client/features/identity/host-api'
import type { Identity } from '@/client/features/identity/types'
import type { WorkspaceMembersSnapshot } from '@/client/features/collab/members/types'
import { serveVendorTldraw } from '@/server/vendor'
import { SHAPE_DEFAULTS } from '@/server/scratchpad/shape-defaults'
import type {
  StartupResponse,
  WorkspaceEntry,
  WorkspaceLayoutResponse,
  WorkspaceState
} from '@/lib/types'

import { API, HARNESSES, mockFirstRun, suite, WORKSPACE } from './fixtures'

const { describe, test } = suite(import.meta.path)
const WORKSPACE_PAGE = `/#/workspace/${WORKSPACE}`

function scratchpadText(font: 'sans' | 'serif', label: string, y: number) {
  return {
    id: `shape:${font}`,
    typeName: 'shape',
    type: 'text',
    parentId: 'page:page',
    index: font === 'sans' ? 'a1' : 'a2',
    x: 120,
    y,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: { ...SHAPE_DEFAULTS.text, font, richText: toRichText(label) }
  }
}

const harnessesWithAcp = {
  ...HARNESSES,
  'acp:demo': { name: 'My agent', availability: { status: 'available' } }
}

const cloudMachineFixture = {
  api: {
    '/api/startup': { config: { environment: 'cloud', demo: false } },
    '/cloud/api/me': {
      id: 'owner',
      type: 'user',
      name: 'Owner',
      email: 'owner@example.com',
      isAnonymous: false
    } satisfies Identity
  }
}

test(
  'workspace requests overlap before the active view loads',
  async page => {
    const releaseStartup = Promise.withResolvers<void>()
    const releaseModule = Promise.withResolvers<void>()
    const releaseWidgets = Promise.withResolvers<void>()
    const requests = new Set<string>()
    const startupResources = ['', '/state', '/harness', '/views']
    for (const resource of [...startupResources, '/widgets']) {
      await page.route(`**/api/workspaces/${WORKSPACE}${resource}`, async route => {
        requests.add(resource)
        if (resource === '' || resource === '/state') await releaseStartup.promise
        if (resource === '/widgets') await releaseWidgets.promise
        return route.fallback()
      })
    }
    await page.route('**/views/counter/module*', async route => {
      await releaseModule.promise
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'export default () => "Counter view"'
      })
    })
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'moi:workspace-session',
        JSON.stringify({
          state: { workspaces: { northwind: { activeTab: 'views/counter', chatOpen: false } } },
          version: 0
        })
      )
    })

    const main = page.getByRole('main')
    const loading = main.getByRole('status', { name: 'Loading', exact: true })
    const tab = main.getByRole('button', { name: 'Counter', exact: true })
    const sidebar = page.getByRole('button', { name: 'acme-store', exact: true })
    try {
      await page.goto('/#/')
      await page.getByRole('link', { name: `Open ${WORKSPACE}`, exact: true }).click()

      await expect(loading).toBeVisible()
      await expect(tab).toHaveCount(0)
      await expect(sidebar).toBeVisible()
      await page.waitUntil('views and harness to start while layout and state are pending', () =>
        startupResources.every(resource => requests.has(resource))
      )
      await expect(loading).toHaveCount(1)
      await takeSnapshot('workspace data loading')

      releaseStartup.resolve()
      await expect(tab).toBeVisible()
      await expect(
        main
          .locator('[data-slot="workspace-pane"]')
          .getByRole('status', { name: 'Loading', exact: true })
      ).toBeVisible()
      await expect(loading).toHaveCount(1)
      await takeSnapshot('view module loading')

      releaseModule.resolve()
      await expect(page.getByText('Counter view', { exact: true })).toBeVisible()
      await expect(loading).toHaveCount(0)
      await page.waitUntil('widgets to start in the background', () => requests.has('/widgets'))
    } finally {
      releaseStartup.resolve()
      releaseModule.resolve()
      releaseWidgets.resolve()
    }
  },
  {
    viewports: { '': DEFAULT_VIEWPORT, narrow: { width: 640, height: 800 } },
    api: {
      [`/api/workspaces/${WORKSPACE}/state`]: {
        ...(API[`/api/workspaces/${WORKSPACE}/state`] as WorkspaceState),
        openTabs: ['views/counter']
      },
      [`/api/workspaces/${WORKSPACE}/views`]: {
        views: [{ id: 'counter', status: 'compiled', title: 'Counter' }]
      }
    }
  }
)

test('Overview shows widget loading and offers a retry', async page => {
  const release = Promise.withResolvers<void>()
  let available = false
  await page.route(`**/api/workspaces/${WORKSPACE}/widgets`, async route => {
    await release.promise
    return route.fulfill(available ? { json: { widgets: [] } } : { status: 503 })
  })
  await page.goto(WORKSPACE_PAGE)
  try {
    await expect(page.getByRole('status', { name: 'Loading widgets' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New widget', exact: true })).toHaveCount(0)
    await takeSnapshot('loading widgets')
  } finally {
    release.resolve()
  }

  await expect(page.getByText('Couldn’t load widgets', { exact: true })).toBeVisible()
  await takeSnapshot('widgets unavailable')
  available = true
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New widget', exact: true })).toBeVisible()
})

test(
  'mobile workspace hides the Home chevron while loading and when not found',
  async page => {
    const loading = Promise.withResolvers<void>()
    await page.route(`**/api/workspaces/${WORKSPACE}`, async route => {
      await loading.promise
      return route.fulfill({ status: 404, body: 'Workspace not found' })
    })
    await page.goto(WORKSPACE_PAGE)
    const home = page.getByRole('link', { name: 'Home', exact: true })
    try {
      await expect(page.getByRole('status', { name: 'Loading', exact: true })).toBeVisible()
      await expect(home).not.toBeVisible()
      await takeSnapshot('mobile workspace loading')
    } finally {
      loading.resolve()
    }
    const back = page.getByRole('button', { name: 'Back to home' })
    await expect(back).toBeVisible()
    await expect(home).not.toBeVisible()
    await takeSnapshot('mobile workspace unavailable')
    await back.click()
    await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()
  },
  { viewports: { mobile: { width: 390, height: 844 } } }
)

test(
  'mobile workspace navigation and chat drawer',
  async page => {
    const [first, ...others] = API['/api/workspaces'] as WorkspaceEntry[]
    const thumbnails = [320, 340, 1280].map(
      width =>
        `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="320"/>`
    )
    await page.route('**/api/workspaces', route =>
      route.fulfill({ json: [{ ...first, preview: { thumbnails } }, ...others] })
    )
    await page.goto('/#/')
    const folder = page.getByRole('link', { name: `Open ${WORKSPACE}`, exact: true })
    await expect(folder).toBeVisible()
    await expect(folder.locator('..').locator('img')).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible()
    await takeSnapshot('mobile home')
    await folder.click()
    await expect(page.getByRole('button', { name: 'Create tab' })).toBeVisible()
    const share = page.getByRole('button', { name: 'Owner (You), open sharing' })
    await expect(share).toBeVisible()
    await expect(page.getByRole('button', { name: 'New widget' })).toBeVisible()
    for (const name of ['Customize', 'Theme', 'Settings']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
    }
    await takeSnapshot('mobile overview')
    await share.click()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toBeVisible()
    await share.click()

    const openChat = page.getByRole('button', { name: 'Do anything' })
    await openChat.click()
    const chat = page.getByRole('dialog', { name: 'Chat', exact: true })
    const composer = chat.getByPlaceholder('Do anything')
    const closeChat = chat.getByRole('button', { name: 'Close chat' })
    await expect(composer).toBeVisible()
    await takeSnapshot('chat drawer')
    await composer.fill('Draft')
    await closeChat.click()
    await expect(chat).not.toBeVisible()
    await openChat.click()
    await expect(composer).toHaveValue('Draft')
    await closeChat.click()
    await page.locator('header').getByRole('link', { name: 'Home', exact: true }).click()
    await expect(folder).toBeVisible()
  },
  {
    ...cloudMachineFixture,
    members: [
      { id: WORKSPACE, members: [cloudMachineFixture.api['/cloud/api/me']], invitations: [] }
    ],
    viewports: { mobile: { width: 390, height: 844 } }
  }
)

test('floating chat keeps its open and closed state after reload', async page => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'moi:ui',
      JSON.stringify({
        version: 0,
        state: { workspaces: { northwind: { layoutMode: 'fullscreen' } } }
      })
    )
  })
  await page.goto(WORKSPACE_PAGE)
  await page.getByRole('button', { name: 'Agent', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close chat', exact: true })).toBeVisible()
  await page.goto(WORKSPACE_PAGE)
  await expect(page.getByRole('button', { name: 'Close chat', exact: true })).toBeVisible()
  await takeSnapshot('chat restored after reload')
  await page.getByRole('button', { name: 'Close chat', exact: true }).click()
  await page.goto(WORKSPACE_PAGE)
  await expect(page.getByRole('button', { name: 'Agent', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Close chat', exact: true })).toHaveCount(0)
})

test(
  'a non-empty workspace offers installation for its missing agent on open',
  async page => {
    await page.goto(WORKSPACE_PAGE)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await expect(setup.getByRole('button', { name: 'Install Claude' })).toBeVisible()
    await takeSnapshot('install selected agent')
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await expect(setup).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add agent' })).toBeVisible()
  },
  {
    api: {
      [`/api/workspaces/${WORKSPACE}/views`]: {
        views: [{ id: 'counter', status: 'compiled', title: 'Counter' }]
      },
      '/api/harnesses/status': {
        ...HARNESSES,
        'claude-code': {
          availability: { status: 'unavailable', code: 'not-installed', reason: 'Missing' }
        }
      }
    }
  }
)

test(
  'a draft sketch stays editable when chat requires an agent',
  async page => {
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'moi:workspace-session',
        JSON.stringify({
          state: { workspaces: { northwind: { activeTab: 'views/draft' } } },
          version: 0
        })
      )
    })
    await page.goto(WORKSPACE_PAGE)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await page.getByLabel('Drawing area').click()
    await page.getByRole('button', { name: 'Complete', exact: true }).click()
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    const undo = page.getByRole('button', { name: 'Undo', exact: true })
    await undo.click()
    await expect(undo).toBeDisabled()
  },
  {
    api: {
      [`/api/workspaces/${WORKSPACE}/state`]: {
        ...(API[`/api/workspaces/${WORKSPACE}/state`] as WorkspaceState),
        openTabs: ['views/draft'],
        pendingViews: { draft: { status: 'draft', requirements: '' } }
      },
      '/api/harnesses/status': {
        ...HARNESSES,
        'claude-code': {
          availability: { status: 'login-required', reason: 'Signed out' },
          login: { state: 'pending', id: 'login', url: 'https://example.invalid/login' }
        }
      }
    }
  }
)

test('new widget stages a removable instruction and the draft survives login expiry', async page => {
  const expire = Promise.withResolvers<void>()
  const reconnect = Promise.withResolvers<void>()
  for (const [event, signal] of Object.entries({ expire, reconnect })) {
    page.route('**/test/' + event, async route => {
      await signal.promise
      route.fulfill({ body: '' })
    })
  }
  await page.addInitScript(() => {
    for (const event of ['expire', 'reconnect']) {
      void fetch('/test/' + event).then(() => window.dispatchEvent(new Event('visibilitychange')))
    }
  })
  let signedIn = true
  page.route('**/api/harnesses/status', route => {
    if (signedIn) return route.fallback()
    return route.fulfill({
      json: {
        ...HARNESSES,
        'claude-code': { availability: { status: 'login-required', reason: 'Expired' } }
      }
    })
  })
  const statePath = `/api/workspaces/${WORKSPACE}/state`
  const state = API[statePath] as WorkspaceState
  await page.route('**/sessions/*/selection', route =>
    route.fulfill({ json: { ...state, revision: state.revision + 1, selected: {} } })
  )
  await page.goto(WORKSPACE_PAGE)
  const create = page.getByRole('button', { name: 'New widget', exact: true })
  const chip = page.getByRole('button', { name: 'Remove New widget', exact: true })
  const composer = page.getByPlaceholder('Do anything')
  await create.click()
  await expect(chip).toBeVisible()
  await expect(composer).toHaveValue('')
  await takeSnapshot('new widget instruction')
  await chip.click()
  await expect(chip).toHaveCount(0)

  await page.getByRole('button', { name: 'Customize', exact: true }).click()
  await create.click()
  await expect(chip).toBeVisible()
  await composer.fill('A weekly reading list')
  await create.click()
  await expect(chip).toHaveCount(1)
  await expect(composer).toHaveValue('A weekly reading list')

  signedIn = false
  expire.resolve()
  await expect(page.getByRole('button', { name: 'Add agent' })).toBeVisible()
  await expect(composer).toHaveCount(0)
  signedIn = true
  reconnect.resolve()
  await expect(composer).toHaveValue('A weekly reading list')
  await expect(chip).toBeVisible()
})

test(
  'edit a widget in the current chat draft',
  async page => {
    await page.route('**/widgets/launch-brief/module?*', route =>
      route.fulfill({ contentType: 'text/javascript', body: 'export default () => "Launch brief"' })
    )
    await page.goto(WORKSPACE_PAGE)
    const composer = page.getByPlaceholder('Do anything')
    await composer.fill('Change the heading')
    await page.getByRole('button', { name: 'Customize', exact: true }).click()
    // Freeze the continuous Customize wiggle for the snapshot.
    await page.addStyleTag({ content: '[class~="group/widget"] { transform: none !important }' })
    const edit = page.getByRole('button', { name: 'Edit Launch brief in chat' })
    await page.locator('[data-applet-thumbnail="widgets/launch-brief"]').hover()
    await expect(edit).toBeVisible()
    await takeSnapshot('widget edit controls')
    await edit.click()
    await expect(edit).toBeVisible()
    await expect(composer).toHaveValue('Change the heading')
    await expect(
      page.getByRole('button', { name: 'Remove Launch brief', exact: true })
    ).toBeVisible()
    await takeSnapshot('widget attached to chat')
  },
  {
    api: {
      [`/api/workspaces/${WORKSPACE}`]: {
        ...(API[`/api/workspaces/${WORKSPACE}`] as WorkspaceLayoutResponse),
        widgetGrid: [{ i: 'launch-brief', x: 0, y: 0 }]
      },
      [`/api/workspaces/${WORKSPACE}/widgets`]: {
        widgets: [{ id: 'launch-brief', config: { colSpan: 2, rowSpan: 1 } }]
      }
    }
  }
)

for (const kind of ['widget', 'view'] as const) {
  test(`confirm deleting a ${kind} from overview`, async page => {
    const list = `**/api/workspaces/${WORKSPACE}/${kind}s`
    const item =
      kind === 'widget'
        ? { id: 'launch-brief', config: { colSpan: 2, rowSpan: 1 } }
        : { id: 'launch-brief', status: 'compiled', title: 'Launch brief' }
    let deletes = 0
    await page.route(list, route =>
      route.fulfill({ json: { [`${kind}s`]: deletes ? [] : [item] } })
    )
    await page.route(list + '/launch-brief', route => {
      expect(route.request().method()).toBe('DELETE')
      deletes++
      return route.fulfill({ status: 204 })
    })
    await page.route('**/widgets/launch-brief/module?*', route =>
      route.fulfill({ contentType: 'text/javascript', body: 'export default () => "Launch brief"' })
    )
    await page.goto(WORKSPACE_PAGE)
    if (kind === 'widget') {
      await page.getByRole('button', { name: 'Customize', exact: true }).click()
      await page.addStyleTag({ content: '[class~="group/widget"] { transform: none !important }' })
    }
    const openConfirmation = async () => {
      if (kind === 'view') {
        await page.getByRole('button', { name: 'View actions for Launch brief' }).click()
        await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
      } else {
        await page.getByRole('button', { name: 'Delete Launch brief' }).click()
      }
    }
    await openConfirmation()
    const dialog = page.getByRole('alertdialog', { name: 'Delete “Launch brief”?' })
    await expect(dialog).toBeVisible()
    await takeSnapshot('confirm deletion')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(deletes).toBe(0)
    await openConfirmation()
    await dialog.getByRole('button', { name: `Delete ${kind}` }).click()
    await expect(dialog).toHaveCount(0)
    expect(deletes).toBe(1)
    await expect(
      page.getByRole('button', {
        name: kind === 'widget' ? 'Delete Launch brief' : 'Open Launch brief'
      })
    ).toHaveCount(0)
  })
}

describe('Workspace', () => {
  test('home', async page => {
    // Standalone Moi never asks Cloud for remote workspaces.
    const cloudRequests: string[] = []
    await page.route('**/cloud/api/workspaces/**', route => {
      cloudRequests.push(route.request().url())
      return route.fulfill({ status: 500, body: 'Unexpected Cloud request' })
    })
    const requested = Promise.withResolvers<void>()
    const settings = Promise.withResolvers<void>()
    await page.route('**/api/settings', async route => {
      requested.resolve()
      await settings.promise
      await route.fallback()
    })
    await page.goto('/#/')
    await requested.promise
    await expect(page.getByRole('status', { name: 'Loading setup' })).toHaveCount(0)
    await takeSnapshot('waiting for settings')
    settings.resolve()
    await expect(page.getByText('acme-store').first()).toBeVisible()
    await expect(page.getByRole('image', { name: 'Moi Computer' })).toBeVisible()
    await takeSnapshot()
    expect(cloudRequests).toEqual([])
  })

  test('browser tab follows workspace switches and restores the home icon', async page => {
    const apiPath = `/api/workspaces/${WORKSPACE}`
    await page.route(`**${apiPath}`, route =>
      route.fulfill({
        json: {
          ...(API[apiPath] as WorkspaceLayoutResponse),
          name: 'Field notes',
          icon: { type: 'emoji', value: '🌱', background: 'theme' }
        }
      })
    )
    const secondPath = '/api/workspaces/acme-store'
    await page.route('**/api/workspaces/acme-store**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === secondPath) {
        return route.fulfill({
          json: {
            ...(API[apiPath] as WorkspaceLayoutResponse),
            apiBase: secondPath,
            name: 'Research',
            icon: { type: 'glyph', value: 'flask', background: 'theme' }
          }
        })
      }
      return route.fulfill({ json: API[path.replace(secondPath, apiPath)] ?? {} })
    })
    await page.goto('/#/')
    const defaultIcon = page.locator('link[rel="icon"][href$=".svg"]')
    await expect(defaultIcon).toBeAttached()
    await page.getByRole('link', { name: `Open ${WORKSPACE}`, exact: true }).click()
    await expect(page.locator('title:text-is("Field notes")')).toBeAttached()
    const seedling = page.locator(`link[rel="icon"][href*="${encodeURIComponent('🌱')}"]`)
    const flask = page.locator('link[rel="icon"][href*="tabler-icon-flask"]')
    await expect(seedling).toBeAttached()
    await page.getByRole('button', { name: 'acme-store', exact: true }).click()
    await expect(page.locator('title:text-is("Research")')).toBeAttached()
    await expect(flask).toBeAttached()
    await expect(seedling).toHaveCount(0)
    await page.getByRole('button', { name: WORKSPACE, exact: true }).click()
    await expect(seedling).toBeAttached()
    await expect(flask).toHaveCount(0)
    await page.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(page.locator('title:text-is("Moi Computer")')).toBeAttached()
    await expect(defaultIcon).toBeAttached()
  })

  test('user menu links to Discord and feedback', async page => {
    await page.goto('/#/')
    await page.getByRole('button', { name: 'User menu' }).click()
    const discord = page.getByRole('menuitem', { name: 'Join Discord' })
    const feedback = page.getByRole('menuitem', { name: 'Send feedback' })
    await expect(discord).toBeVisible()
    await expect(discord).toHaveAttribute('href', 'https://discord.gg/4BgC4kE3gu')
    await expect(discord).toHaveAttribute('target', '_blank')
    await expect(feedback).toHaveAttribute(
      'href',
      'https://moi.notion.site/d59bcba2169883f1bf670177b3f54638?pvs=105'
    )
    await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
    await expect(page.getByRole('separator')).toHaveCount(2)
    await takeSnapshot()
  })

  test(
    'home shows workspace cards while optional lists load',
    async page => {
      await page.route('**/api/workspaces/suggestions', () => new Promise(() => {}))
      await page.route('**/cloud/api/workspaces/invitations', () => new Promise(() => {}))
      await page.goto('/#/')
      await expect(page.getByRole('link', { name: 'Open acme-store', exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Invitations' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Suggestions' })).toHaveCount(0)
    },
    { api: { '/api/startup': { config: { environment: 'cloud', demo: false } } } }
  )

  test(
    'paused cloud machine resumes when the tab becomes visible',
    async page => {
      const pause = Promise.withResolvers<void>()
      const showTab = Promise.withResolvers<void>()
      const sendRunning = Promise.withResolvers<void>()
      const starts: string[] = []
      let suggestionsReads = 0
      let listReads = 0
      let running = false
      page.route('**/test/show-tab', async route => {
        await showTab.promise
        route.fulfill({ body: '' })
      })
      page.route('**/test/running-event', async route => {
        await sendRunning.promise
        route.fulfill({ body: '' })
      })
      await page.addInitScript(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        void fetch('/test/show-tab').then(() => {
          Reflect.deleteProperty(document, 'visibilityState')
          document.dispatchEvent(new Event('visibilitychange'))
        })
        void fetch('/test/running-event').then(() => {
          const api = (window as Window & { moi?: IdentityHostApi }).moi!
          api.machine.set({ status: 'running', revision: 3 })
          api.machine.set({ status: 'hibernated', revision: 2 })
        })
      })
      page.route('**/api/workspaces/suggestions', async route => {
        suggestionsReads++
        if (running) return route.fulfill({ json: [] })
        await pause.promise
        route.fulfill({ status: 503, headers: { 'X-Moi-Machine-State': 'hibernated' } })
      })
      page.route('**/api/workspaces', route => {
        listReads++
        return route.fulfill({ json: API['/api/workspaces'] })
      })
      page.route('**/cloud/api/machine/start', route => {
        starts.push(route.request().method())
        route.fulfill({ json: { status: 'provisioning', revision: 2 } })
      })
      await page.goto('/#/')
      const workspace = page.getByRole('link', { name: 'Open acme-store', exact: true })
      await expect(workspace).toBeVisible()
      const blur = page.locator('[data-slot="machine-backdrop"]')
      await expect(blur).toHaveCount(0)
      pause.resolve()
      const spinner = page.getByRole('status', { name: 'Resuming your computer' })
      await expect(blur).toBeVisible()
      await expect(spinner).toHaveCount(0)
      await expect(page.getByRole('dialog', { name: 'Resuming your computer' })).toHaveCount(0)
      await takeSnapshot('paused machine before returning to the tab')
      expect(starts).toEqual([])
      showTab.resolve()
      await page.waitUntil('one visible resume', () => starts.length > 0)
      await expect(blur).toBeVisible()
      await expect(spinner).toBeVisible()
      await takeSnapshot('resuming machine')
      const readsBeforeResume = suggestionsReads
      const listBeforeResume = listReads
      running = true
      sendRunning.resolve()
      await expect(spinner).toHaveCount(0)
      await expect(blur).toHaveCount(0)
      await page.waitUntil(
        'interrupted suggestions read retried',
        () => suggestionsReads > readsBeforeResume
      )
      await expect(workspace).toBeVisible()
      expect(listReads).toBe(listBeforeResume)
      expect(starts).toEqual(['POST'])
    },
    cloudMachineFixture
  )

  test(
    'Stop after a recent click leaves Moi quiet until the next click',
    async page => {
      const sleep = Promise.withResolvers<void>()
      let delivered = false
      const calls: string[] = []
      page.route('**/test/idle-event', async route => {
        await sleep.promise
        route.fulfill({ body: '' })
      })
      page.route('**/test/idle-delivered', route => {
        delivered = true
        route.fulfill({ body: '' })
      })
      page.route('**/test/before-stop', route => route.fulfill({ body: '' }))
      await page.addInitScript(() => {
        void fetch('/test/idle-event').then(async () => {
          const api = (window as Window & { moi?: IdentityHostApi }).moi!
          document.dispatchEvent(new PointerEvent('pointerdown'))
          api.machine.set({ status: 'running', revision: 1 })
          document.dispatchEvent(new PointerEvent('pointerdown'))
          await fetch('/test/before-stop')
          api.machine.set({ status: 'stopping', revision: 2 })
          api.machine.set({ status: 'hibernated', revision: 3 })
          void fetch('/test/idle-delivered')
        })
      })
      page.route('**/cloud/api/machine/status', route => {
        calls.push('Status')
        return route.fulfill({ json: { status: 'running', revision: 1 } })
      })
      page.route('**/cloud/api/machine/start', route => {
        calls.push('Start')
        route.fulfill({ json: { status: 'provisioning', revision: 4 } })
      })
      await page.goto('/#/')
      const workspace = page.getByRole('link', { name: 'Open acme-store', exact: true })
      await expect(workspace).toBeVisible()
      sleep.resolve()
      await page.waitUntil('idle notification delivered', () => delivered)
      const spinner = page.getByRole('status', { name: 'Resuming your computer' })
      await expect(spinner).toHaveCount(0)
      expect(calls).toEqual([])
      await takeSnapshot('idle machine stays asleep')
      await workspace.click()
      await page.waitUntil('interaction requests resume', () => calls.includes('Start'))
      await expect(spinner).toBeVisible()
      expect(calls).toEqual(['Start'])
    },
    cloudMachineFixture
  )

  for (const cachedStatus of ['running', 'stopping'] as const) {
    test(
      `returning with a cached ${cachedStatus} machine finishes the wake after switching away`,
      async page => {
        const returnToTab = Promise.withResolvers<void>()
        await page.route('**/test/return-to-tab', async route => {
          await returnToTab.promise
          await route.fulfill({ json: { status: cachedStatus, revision: 1 } })
        })
        await page.addInitScript(() => {
          void fetch('/test/return-to-tab').then(async response => {
            const api = (window as Window & { moi?: IdentityHostApi }).moi!
            api.machine.set(await response.json())
            window.dispatchEvent(new Event('focus'))
            document.dispatchEvent(new Event('visibilitychange'))
            Object.defineProperty(document, 'visibilityState', { value: 'hidden' })
            window.dispatchEvent(new Event('blur'))
            document.dispatchEvent(new Event('visibilitychange'))
            const sleep = () => api.machine.set({ status: 'hibernated', revision: 3 })
            if (api.machine.getSnapshot()?.status === 'running') sleep()
            else
              api.machine.subscribe(next => {
                if (next?.status === 'stopping') queueMicrotask(sleep)
              })
          })
        })
        const calls: string[] = []
        await page.route('**/cloud/api/machine/status', route => {
          calls.push('Status')
          return route.fulfill({ json: { status: cachedStatus, revision: 2 } })
        })
        await page.route('**/cloud/api/machine/start', route => {
          calls.push('Start')
          return route.fulfill({ json: { status: 'provisioning', revision: 4 } })
        })
        await page.goto('/#/')
        await expect(page.getByRole('link', { name: 'Open acme-store', exact: true })).toBeVisible()
        returnToTab.resolve()
        await expect(page.getByRole('dialog', { name: 'Resuming your computer' })).toBeVisible()
        await page.waitUntil('one wake request', () => calls.includes('Start'))
        expect(calls).toEqual(['Status', 'Start'])
      },
      cloudMachineFixture
    )
  }

  test(
    'retry starts the computer again after startup fails',
    async page => {
      const results = ['error', 'stopped', 'none', 'stopping', 'hibernated', 'running']
      let starts = 0
      page.route('**/api/workspaces/suggestions', route =>
        route.fulfill(
          starts < results.length
            ? { status: 503, headers: { 'X-Moi-Machine-State': 'hibernated' } }
            : { json: [] }
        )
      )
      page.route('**/cloud/api/machine/start', route => {
        starts++
        return route.fulfill({
          json: { status: results[starts - 1], revision: starts }
        })
      })
      await page.goto('/#/')
      await page.getByRole('link', { name: 'Open acme-store', exact: true }).click()
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await expect(retry).toBeVisible()
      expect(starts).toBe(1)
      await takeSnapshot('computer resume failed')
      for (let expectedStarts = 2; expectedStarts < results.length; expectedStarts++) {
        await retry.click()
        await page.waitUntil('Start received', () => starts === expectedStarts)
        await expect(retry).toBeVisible()
      }
      await retry.click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(starts).toBe(results.length)
    },
    cloudMachineFixture
  )

  test(
    'each wake attempt checks Status once if Batiok sends no update',
    async page => {
      const calls: string[] = []
      const statuses = ['provisioning', 'running']
      let revision = 0
      page.route('**/api/workspaces/suggestions', route =>
        route.fulfill(
          statuses.length
            ? { status: 503, headers: { 'X-Moi-Machine-State': 'hibernated' } }
            : { json: [] }
        )
      )
      page.route('**/cloud/api/machine/status', route => {
        calls.push('Status')
        return route.fulfill({ json: { status: statuses.shift(), revision: ++revision } })
      })
      page.route('**/cloud/api/machine/start', route => {
        calls.push('Start')
        return route.fulfill({ json: { status: 'provisioning', revision: ++revision } })
      })
      await page.goto('/#/')
      await page.getByRole('link', { name: 'Open acme-store', exact: true }).click()
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await page.waitUntil('fallback Status offers Retry', () => retry.isVisible(), 25_000)
      expect(calls).toEqual(['Start', 'Status'])
      await retry.click()
      await page.waitUntil(
        'Retry completes through fallback Status',
        () => !statuses.length,
        25_000
      )
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(calls).toEqual(['Start', 'Status', 'Start', 'Status'])
    },
    cloudMachineFixture
  )

  test(
    'expired cloud resume returns to login',
    async page => {
      const expire = Promise.withResolvers<void>()
      let destination = ''
      page.route('**/test/expire', async route => {
        await expire.promise
        route.fulfill({ body: '' })
      })
      await page.addInitScript(() => {
        if (location.pathname.startsWith('/cloud/login')) return
        void fetch('/test/expire').then(() => {
          const api = (window as Window & { moi?: IdentityHostApi }).moi!
          api.machine.set({ status: 'hibernated', revision: 1 })
          window.dispatchEvent(new Event('focus'))
        })
      })
      page.route('**/cloud/api/machine/start', route => route.fulfill({ status: 401 }))
      page.route('**/cloud/login?*', route => {
        destination = route.request().url()
        route.fulfill({ contentType: 'text/html', body: '<h1>Sign in</h1>' })
      })
      await page.goto('/#/')
      await expect(page.getByRole('link', { name: 'Open acme-store', exact: true })).toBeVisible()
      expire.resolve()
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      expect(new URL(destination).searchParams.get('returnTo')).toBe('/#/')
    },
    cloudMachineFixture
  )

  test(
    'home hides unavailable workspace sections',
    async page => {
      for (const endpoint of [
        '/cloud/api/workspaces/invitations',
        '/api/workspaces/suggestions',
        '/api/workspaces/trash'
      ]) {
        await page.route(`**${endpoint}`, route =>
          route.fulfill({ status: 401, body: 'Sign in required' })
        )
      }
      await page.goto('/#/')
      await expect(page.getByRole('link', { name: 'Open acme-store', exact: true })).toBeVisible()
      await expect(page.getByText('Sign in required')).toHaveCount(0)
      for (const name of ['Invitations', 'Suggestions', 'Trash', 'Retry', 'Try again']) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
      }
    },
    { api: { '/api/startup': { config: { environment: 'cloud', demo: false } } } }
  )

  test('home opens when onboarding settings are unavailable', async page => {
    await page.route('**/api/settings', route =>
      route.fulfill({ status: 503, body: 'Settings unavailable' })
    )
    await page.goto('/#/')
    await expect(page.getByRole('link', { name: 'Open acme-store', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })

  test(
    'onboarding',
    async page => {
      await page.goto('/#/')
      await expect(page.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
      await expect(page.getByRole('button', { name: /My agent/ })).toBeVisible()
      await takeSnapshot('agent picker')
      await page.getByRole('button', { name: /Claude/ }).click()
      await expect(page.getByRole('heading', { name: 'Choose a starting point' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
      await takeSnapshot('ideas step')
      await page.route('**/api/onboarding/discover', route =>
        route.fulfill({ json: { status: 'failed', error: 'Discovery failed' } })
      )
      await page.getByRole('button', { name: 'Find ideas' }).click()
      await expect(page.getByText('We couldn’t find ideas this time')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
      await takeSnapshot('idea discovery failed')
    },
    {
      viewports: { desktop: { width: 943, height: 708 }, mobile: { width: 390, height: 844 } },
      api: {
        '/api/settings': { showOnboarding: true, autoUpdateSkills: false },
        '/api/harnesses/status': harnessesWithAcp
      }
    }
  )

  test(
    'theme',
    async page => {
      const externalRequests: string[] = []
      page.route('https://**', route => {
        externalRequests.push(route.request().url())
        route.fulfill({ status: 503 })
      })
      await page.goto(WORKSPACE_PAGE)
      await page.getByRole('button', { name: 'Theme' }).click()
      await expect(page.getByRole('button', { name: 'Close panel' })).toBeVisible()
      await takeSnapshot()

      for (const name of ['Rounded', 'Mono']) {
        const font = page.getByRole('button', { name, exact: true })
        await font.click()
        await expect(font).toHaveAttribute('aria-pressed', 'true')
        // Keep the debounced save from refetching the original fixture during capture.
        await page.pauseClock()
        await takeSnapshot(`${name.toLowerCase()} font`)
        await page.resumeClock()
      }
      expect(externalRequests).toEqual([])
    },
    {
      viewports: {
        '': DEFAULT_VIEWPORT,
        short: { width: 920, height: 420 },
        mobile: { width: 393, height: 852 }
      }
    }
  )

  test(
    'theme previews Default and Soft in a Tangerine workspace with square corners',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      await page.getByRole('button', { name: 'Theme' }).click()
      const colors = page.getByRole('group', { name: 'Colors' })
      const defaultColor = colors.getByRole('button', { name: 'Default' })
      await expect(colors.getByRole('button', { name: 'Tangerine', pressed: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Square', pressed: true })).toBeVisible()
      await expect(defaultColor).toHaveAttribute('data-themed', 'false')
      await expect(page.getByRole('button', { name: 'Soft', exact: true })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-themed', 'true')
      await takeSnapshot()

      await defaultColor.click()
      await expect(defaultColor).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('html')).toHaveAttribute('data-themed', 'false')
      await expect(page.locator('html[style*="--primary"]')).toHaveCount(0)
    },
    {
      api: {
        [`/api/workspaces/${WORKSPACE}`]: {
          ...(API[`/api/workspaces/${WORKSPACE}`] as WorkspaceLayoutResponse),
          theme: { font: 'sans', radius: 'square', agent: 'boxy', color: 'tangerine' }
        }
      }
    }
  )

  test(
    'scratchpad fonts, icons and translations load locally',
    async page => {
      const fonts = new Set<string>()
      const assets = new Set<string>()
      const cdnRequests: string[] = []
      page.route('https://cdn.tldraw.com/**', route => {
        cdnRequests.push(route.request().url())
        route.fulfill({ status: 503 })
      })
      // The visual suite serves only the client bundle. Use Moi's real vendor
      // handler for requests the app server normally answers.
      page.route('**/vendor/tldraw/**', async route => {
        const url = new URL(route.request().url())
        const response = await serveVendorTldraw(new Request(url))
        route.fulfill({
          status: response.status,
          body: await response.bytes(),
          contentType: response.headers.get('content-type') ?? undefined
        })
        if (response.ok) assets.add(url.pathname)
      })
      page.route(/\.woff2$/, route => {
        fonts.add(route.request().url())
        route.fallback()
      })
      page.addInitScript(() => {
        Object.defineProperty(navigator, 'languages', { value: ['fr-FR'] })
        sessionStorage.setItem(
          'moi:workspace-session',
          JSON.stringify({
            state: { workspaces: { northwind: { activeTab: 'scratchpad', chatOpen: false } } },
            version: 0
          })
        )
      })
      await page.goto(WORKSPACE_PAGE)
      await expect(page.getByRole('button', { name: 'Pencil', exact: true })).toBeVisible()
      await expect(page.getByText('System sans').first()).toBeVisible()
      await expect(page.getByText('Literata serif').first()).toBeVisible()
      await page.waitUntil(
        'Scratchpad loads the shared Mono and Serif fonts and Shantell Sans',
        () =>
          [
            'jetbrains-mono-variable',
            'jetbrains-mono-italic-variable',
            'literata-variable',
            'literata-italic-variable',
            'shantell-sans'
          ].every(name => [...fonts].some(url => url.includes(name)))
      )
      await page.waitUntil('Scratchpad loads the sprite, embed icons and French catalog', () =>
        ['0_merged.svg', 'figma.png', 'fr.json'].every(file =>
          [...assets].some(path => path.endsWith('/' + file))
        )
      )
      expect([...fonts].filter(url => url.startsWith('https:'))).toEqual([])
      expect(cdnRequests).toEqual([])
    },
    {
      api: {
        [`/api/workspaces/${WORKSPACE}/state`]: {
          ...(API[`/api/workspaces/${WORKSPACE}/state`] as WorkspaceState),
          openTabs: ['scratchpad']
        },
        [`/api/workspaces/${WORKSPACE}/scratchpad`]: {
          document: {
            schema: createTLSchema().serialize(),
            store: {
              'page:page': {
                typeName: 'page',
                id: 'page:page',
                name: 'Page 1',
                index: 'a1',
                meta: {}
              },
              'shape:sans': scratchpadText('sans', 'System sans', 100),
              'shape:serif': scratchpadText('serif', 'Literata serif', 160)
            }
          }
        }
      }
    }
  )

  test(
    'workspace menu keeps the themed icon tile on hover',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      const trigger = page.getByRole('button', { name: WORKSPACE + ' menu', exact: true })
      const icon = trigger.locator('svg.tabler-icon-book')
      const dots = trigger.locator('svg.tabler-icon-dots')
      await expect(icon).toBeVisible()
      await expect(dots).not.toBeVisible()
      await trigger.hover()
      await expect(dots).toBeVisible()
      await expect(icon).not.toBeVisible()
      await takeSnapshot('workspace menu hovered')
      await trigger.click()
      const theme = page.getByRole('menuitem', { name: 'Theme' })
      await theme.hover()
      await expect(dots).toBeVisible()
      await expect(icon).not.toBeVisible()
      await takeSnapshot('workspace menu open')
      await theme.click()
      await expect(icon).toBeVisible()
      await expect(dots).not.toBeVisible()
    },
    {
      api: {
        [`/api/workspaces/${WORKSPACE}`]: {
          ...(API[`/api/workspaces/${WORKSPACE}`] as WorkspaceLayoutResponse),
          icon: { type: 'glyph', value: 'book', background: 'theme' }
        }
      }
    }
  )

  test('workspace credentials can be retried independently of a ready shared account', async page => {
    const path = `/api/workspaces/${WORKSPACE}/harness`
    let ready = false
    let writes = 0
    await page.route(`**${path}*`, route => {
      if (route.request().method() === 'PATCH') writes++
      return route.fulfill({
        json: {
          harness: 'claude-code',
          hasAuthOverrides: true,
          availability: ready
            ? { status: 'available' }
            : { status: 'login-required', reason: 'Signed out' },
          models: []
        }
      })
    })
    await page.goto(WORKSPACE_PAGE)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await expect(setup.getByText('Environment in workspace settings')).toBeVisible()
    await expect(setup.getByRole('button', { name: 'Skip for now' })).toBeVisible()
    await takeSnapshot('workspace credentials')
    ready = true
    await setup.getByRole('button', { name: 'Try again' }).click()
    await expect(setup).toHaveCount(0)
    await expect(page.getByPlaceholder('Do anything').first()).toBeVisible()
    expect(writes).toBe(0)
  })

  test(
    'demo agent can be retried without signing in',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      await expect(
        page.getByRole('heading', { name: 'The demo agent is unavailable' })
      ).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Log in' })).toHaveCount(0)
    },
    {
      api: {
        '/api/startup': { config: { environment: 'cloud', demo: true } },
        '/api/harnesses/status': {
          ...HARNESSES,
          'claude-code': { availability: { status: 'login-required', reason: 'Sign in' } }
        }
      }
    }
  )

  test(
    'demo banner in the workspace header',
    async page => {
      await page.goto(WORKSPACE_PAGE)
      const pane = page.locator('[data-slot="workspace-pane"]')
      const header = pane.locator('header')
      const banner = header.getByRole('button', { name: 'Set up Moi', exact: true })
      await expect(pane.getByRole('button', { name: 'Create tab', exact: true })).toBeVisible()
      await expect(banner).toBeVisible()
      await expect(banner).toHaveAttribute('data-instrumentation-id', 'demo-set-up')
      await expect(header.getByRole('button', { name: 'Users in this workspace' })).toHaveCount(0)
      await expect(header.getByRole('group', { name: 'Recently active agents' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Set up Moi' })).toHaveCount(1)
      await expect(page.locator('[data-slot="workspace-split-chat"]')).toBeVisible()
      await expect(pane.locator('[data-slot="workspace-split-chat"]')).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible()
      await takeSnapshot('workspace header banner')
      const collapse = header.getByRole('button', { name: 'Collapse demo banner' })
      await expect(collapse).toHaveCount(0)
      await page.getByPlaceholder('Do anything').fill('Summarize this workspace')
      await page.getByRole('button', { name: 'Send message' }).click()
      await expect(collapse).toBeVisible()
      await collapse.click()
      await banner.click()
      await expect(page.getByRole('dialog', { name: 'Set up your Moi' })).toBeVisible()
    },
    {
      viewports: { wide: { width: 1440, height: 900 } },
      api: { '/api/startup': { config: { environment: 'cloud', demo: true } } }
    }
  )

  test(
    'expanded demo banner',
    async page => {
      await page.addInitScript(() => {
        const browser: Window = window
        const schedule = browser.setTimeout.bind(browser)
        browser.setTimeout = (handler, delay, ...args) =>
          schedule(handler, delay === 3 * 60_000 ? 0 : delay, ...args)
      })
      await page.goto(WORKSPACE_PAGE)
      await expect(page.getByRole('button', { name: 'Collapse demo banner' })).toBeVisible()
      await takeSnapshot('expanded workspace header banner')
      const setup = page.locator('button[data-instrumentation-id="demo-set-up"]')
      await expect(setup).toHaveCount(1)
      await setup.getByText("You're playing with a demo workspace", { exact: false }).click()
      await expect(page.getByRole('button', { name: 'Collapse demo banner' })).toHaveCount(0)
      const dialog = page.getByRole('dialog', { name: 'Set up your Moi' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
        'data-instrumentation-id',
        'demo-sign-in'
      )
      await takeSnapshot('demo dialog with vivid checker')
    },
    {
      api: {
        '/api/startup': { config: { environment: 'cloud', demo: true } },
        [`/api/workspaces/${WORKSPACE}`]: {
          ...(API[`/api/workspaces/${WORKSPACE}`] as WorkspaceLayoutResponse),
          theme: { font: 'sans', radius: 'soft', agent: 'blob', color: 'rose' }
        }
      }
    }
  )

  test(
    'demo home',
    async page => {
      const optionalRequests: string[] = []
      for (const list of ['invitations', 'suggestions', 'trash']) {
        await page.route(`**/api/workspaces/${list}`, route => {
          optionalRequests.push(list)
          return route.fallback()
        })
      }
      // The demo serves home at /demo; a query string must not break the match.
      await page.goto('/#/demo?ref=launch')
      await expect(page.getByText('acme-store').first()).toBeVisible()
      await expect(page.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/demo')
      for (const name of ['Invitations', 'Suggestions', 'Trash', 'Retry']) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
      }
      expect(optionalRequests).toEqual([])
    },
    {
      api: {
        '/api/startup': {
          config: {
            environment: 'cloud',
            demo: true,
            demoInstallUrl: 'https://moi.computer'
          }
        } satisfies StartupResponse,
        '/api/workspaces/suggestions': [{ path: '/projects/notes', harnesses: ['codex'] }]
      }
    }
  )

  for (const source of ['app onboarding', 'the New dialog']) {
    test(`creating a blank workspace from ${source} shows the welcome screen`, async page => {
      mockFirstRun(page)
      const onboarding = source === 'app onboarding'
      const [entry] = API['/api/workspaces'] as WorkspaceEntry[]
      if (onboarding) {
        await page.route('**/api/settings', route =>
          route.fulfill({ json: { showOnboarding: route.request().method() === 'GET' } })
        )
        await page.route('**/api/workspaces', route => route.fulfill({ json: [] }))
      }
      await page.route('**/api/workspaces/create', route => route.fulfill({ json: entry }))
      await page.goto('/?history#/')
      if (onboarding) {
        await page.getByRole('button', { name: /Claude/ }).click()
        await page.getByRole('button', { name: 'Skip for now' }).click()
      } else {
        await page.getByRole('button', { name: 'New', exact: true }).click()
        await page.getByRole('textbox', { name: 'Workspace name' }).fill(WORKSPACE)
        await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
      }
      const welcome = page.getByLabel('Workspace welcome')
      await expect(welcome).toBeVisible()
      await expect(page.getByRole('button', { name: 'Theme', exact: true })).toBeVisible()
      await expect(welcome).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Go to overview' })).toHaveCount(0)
    })
  }

  test('new workspace', async page => {
    await page.goto('/#/')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await takeSnapshot()
    const name = page.getByRole('textbox', { name: 'Workspace name' })
    const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })
    const response = Promise.withResolvers<void>()
    await name.fill('Project notes')
    await page.route('**/api/workspaces/create', async route => {
      expect(route.request().method()).toBe('POST')
      await response.promise
      return route.fulfill({ status: 400, body: 'Could not create workspace' })
    })
    // Keep the center of the backdrop outside the dialog for both clicks.
    await page.addStyleTag({ content: '[data-slot="dialog-overlay"] { width: 10% }' })
    const backdrop = page.locator('[data-slot="dialog-overlay"]')
    try {
      await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
      await expect(name).toBeDisabled()
      await expect(close).toHaveCount(0)
      await backdrop.click()
    } finally {
      response.resolve()
    }
    await expect(page.getByText('Could not create workspace')).toBeVisible()
    await expect(close).toBeVisible()
    await backdrop.click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test(
    'import welcomes the user once and opens the workspace without an agent picker',
    async page => {
      const { welcomeClaims } = mockFirstRun(page)
      await page.route('**/api/workspaces', route => {
        if (route.request().method() !== 'POST') return route.fallback()
        return route.fulfill({ json: { id: WORKSPACE, path: '/projects/notes', addedAt: '' } })
      })
      await page.goto('/#/')
      const suggestions = page.getByRole('button', { name: 'Suggestions', exact: true })
      await expect(suggestions).toHaveAttribute('aria-expanded', 'false')
      await suggestions.click()
      await expect(page.getByLabel('ChatGPT', { exact: true }).locator('img')).toBeVisible()
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      const welcome = page.getByLabel('Workspace welcome')
      await expect(welcome).toBeVisible()
      // Reload during the splash. The second visit should skip the welcome entirely.
      await page.goto(`/?reload=1#/workspace/${WORKSPACE}`)
      await expect(
        page.getByRole('button', { name: WORKSPACE + ' menu', exact: true })
      ).toBeVisible()
      await expect(welcome).toHaveCount(0)
      expect(welcomeClaims()).toBe(1)
    },
    { api: { '/api/workspaces/suggestions': [{ path: '/projects/notes', harnesses: ['codex'] }] } }
  )
})

const sharingUser: Identity = {
  id: 'sharing-owner',
  type: 'user',
  name: 'Alex',
  email: 'alex@example.com',
  isAnonymous: false
}
test(
  'sharing duplicate invitation toast',
  async page => {
    await page.goto(WORKSPACE_PAGE)
    await page.getByRole('button', { name: 'Alex (You), open sharing' }).click()
    await expect(page.getByText('tony@example.com', { exact: true }).first()).toBeVisible()
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill('TONY@EXAMPLE.COM')
    await page.getByRole('button', { name: 'Invite', exact: true }).click()
    await expect(page.getByText('The user is already invited', { exact: true })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue('')
    await expect(page.getByRole('button', { name: 'Invite', exact: true })).toBeDisabled()
  },
  {
    api: {
      '/api/startup': {
        config: {
          environment: 'cloud',
          demo: false,
          demoInstallUrl: '/'
        }
      } satisfies StartupResponse,
      '/cloud/api/me': sharingUser
    },
    members: [
      {
        id: WORKSPACE,
        members: [sharingUser],
        invitations: [
          { id: 'invite-tony', email: 'tony@example.com', expiresAt: '2099-01-01T00:00:00Z' }
        ]
      }
    ]
  }
)

test(
  'active avatar tooltip and sharing controls',
  async page => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })
      const NativeWebSocket = window.WebSocket
      window.WebSocket = new Proxy(NativeWebSocket, {
        construct(target, args) {
          if (!/\/api\/workspaces\/[^/]+\/events$/.test(String(args[0])))
            return Reflect.construct(target, args)
          const socket = {
            readyState: 1,
            onopen: undefined as (() => void) | undefined,
            onmessage: undefined as ((event: MessageEvent) => void) | undefined,
            onclose: undefined as (() => void) | undefined,
            send(data: string) {
              const message = JSON.parse(data)
              if (message.type !== 'join') return
              socket.onmessage?.(
                new MessageEvent('message', {
                  data: JSON.stringify({
                    type: 'agent-activity:changed',
                    agentIds: ['pip', 'cleo', 'peach', 'frankie', 'shipmate']
                  })
                })
              )
              socket.onmessage?.(
                new MessageEvent('message', {
                  data: JSON.stringify({
                    type: 'welcome',
                    version: 1,
                    connectionId: 'self',
                    profiles: [
                      message.profile,
                      {
                        type: 'user',
                        id: 'tony',
                        name: 'Tony',
                        email: 'tony@example.com',
                        color: 'blue'
                      }
                    ],
                    connections: [
                      ...['lee', 'sam', 'pat', 'cleo'].map(id => ({
                        connectionId: id,
                        identityId: id,
                        location: { page: 'overview', status: 'active' },
                        presence: []
                      })),
                      {
                        connectionId: 'self',
                        identityId: message.profile.id,
                        location: { page: 'overview', status: 'active' },
                        presence: []
                      },
                      {
                        connectionId: 'tony',
                        identityId: 'tony',
                        location: { page: 'scratchpad', status: 'active' },
                        presence: []
                      }
                    ]
                  })
                })
              )
            },
            close() {
              socket.readyState = 3
              queueMicrotask(() => socket.onclose?.())
            }
          }
          queueMicrotask(() => socket.onopen?.())
          return socket
        }
      })
    })
    await page.goto(WORKSPACE_PAGE)
    const agents = page.getByRole('group', { name: 'Active agents' })
    await expect(agents.getByLabel('Pip')).toBeVisible()
    await expect(agents.getByLabel('Cleo')).toBeVisible()
    await expect(agents.getByText('+1')).toBeVisible()
    await agents.getByLabel('Pip').hover()
    await expect(agents.getByLabel('Shipmate')).toBeVisible()
    await expect(agents.getByText('+1')).not.toBeVisible()
    const tooltip = page.locator('[data-slot="tooltip-content"]')
    await agents.getByLabel('Pip').hover()
    await expect(tooltip.getByText('Pip', { exact: true })).toBeVisible()
    await expect(tooltip.getByText('Active now', { exact: true })).toBeVisible()
    await takeSnapshot('recent agent tooltip')
    await tooltip.getByText('Active now', { exact: true }).hover()
    await expect(agents.getByText('+1')).toBeVisible()
    await expect(agents.getByLabel('Shipmate')).not.toBeVisible()
    await agents.getByLabel('Cleo').hover()
    await expect(tooltip.getByText('Overview', { exact: true })).toBeVisible()
    await expect(tooltip.getByText('Active now', { exact: true })).not.toBeVisible()
    await agents.getByLabel('Pip').click()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).not.toBeVisible()
    const profiles = page.getByRole('group', { name: 'Active people', exact: true })
    await expect(profiles.getByText('+1')).toBeVisible()
    await page.getByRole('button', { name: 'Members in this workspace' }).locator('svg').hover()
    await expect(profiles.getByText('+1')).not.toBeVisible()
    await expect(profiles.getByRole('button', { name: 'pat', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Tony', exact: true }).hover()
    await expect(
      page.locator('[data-slot="tooltip-content"]').getByText('Scratchpad', { exact: true })
    ).toBeVisible()
    await takeSnapshot('active page tooltip')
    await page.getByRole('button', { name: 'Tony', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).not.toBeVisible()
    await page.getByRole('button', { name: 'Alex (You), open sharing', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toBeVisible()
    const members = page.getByRole('list', { name: 'Who has access' })
    await expect(members.getByText('alex@example.com', { exact: true })).toBeVisible()
    await expect(members.getByText('Tony', { exact: true })).toBeVisible()
    await expect(members.getByText('tony@example.com', { exact: true })).toBeVisible()
    await expect(
      page.locator('li:has([aria-label="Alex"])').getByText('Owner', { exact: true })
    ).toBeVisible()
    await expect(members.getByText('Owner', { exact: true })).toHaveCount(1)
    await expect(
      page
        .getByRole('region', { name: 'Invite your agent' })
        .getByRole('button', { name: 'Copy prompt' })
    ).toBeVisible()
    const invite = page.getByRole('region', { name: 'Invite your agent' })
    await expect(invite.locator('img')).toHaveCount(5)
    const viewAgents = invite.getByRole('button', { name: 'See all', exact: true })
    await takeSnapshot('sharing from own avatar')
    await members.hover()
    await expect(viewAgents).toBeVisible()
    await takeSnapshot('hovered sharing menu')
    await viewAgents.click()
    const settings = page.getByRole('dialog', { name: 'Space settings' })
    await expect(settings.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible()
    await expect(settings.getByRole('button', { name: 'Copy prompt' })).toBeVisible()
    await expect(
      settings.getByRole('heading', { name: 'In this workspace', exact: true })
    ).toBeVisible()
    await expect(settings.getByText('Peach', { exact: true })).toBeVisible()
    await expect(settings.getByText('Claude', { exact: true })).toBeVisible()
    await expect(settings.getByText('ChatGPT', { exact: true })).toBeVisible()
    await expect(settings.locator('[aria-label="Pip"] img')).toBeVisible()
    await expect(settings.locator('[aria-label="Cleo"] img')).toBeVisible()
    await takeSnapshot('connected agent client names and logos')
    await settings.getByRole('button', { name: 'Close' }).click()
    const invitation = Promise.withResolvers<void>()
    await page.route('**/agent-invitations', async route => {
      await invitation.promise
      route.fulfill({ status: 201, json: { invitationUrl: 'https://example.com/invite' } })
    })
    await page.getByRole('button', { name: 'Copy prompt' }).click()
    await expect(invite.locator('button[aria-busy="true"]')).toBeVisible()
    await page.pauseClock()
    invitation.resolve()
    await expect(invite.getByRole('button', { name: 'Copied' })).toBeVisible()
    await takeSnapshot('copied agent invite')
    await page.resumeClock()
    await page.getByRole('button', { name: 'Alex (You), open sharing', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Email', exact: true })).not.toBeVisible()
  },
  {
    api: {
      '/api/startup': {
        config: {
          environment: 'cloud',
          demo: false,
          demoInstallUrl: '/'
        }
      } satisfies StartupResponse,
      '/cloud/api/me': sharingUser
    },
    members: [
      {
        id: WORKSPACE,
        members: [
          sharingUser,
          { id: 'pip', type: 'agent', name: 'Pip', client: 'claude' },
          { id: 'cleo', type: 'agent', name: 'Cleo', client: 'chatgpt' },
          { id: 'peach', type: 'agent', name: 'Peach', client: 'muse' },
          { id: 'frankie', type: 'agent', name: 'Frankie', client: 'instinct' },
          { id: 'shipmate', type: 'agent', name: 'Shipmate', client: 'town-assistant' },
          { id: 'tony', type: 'user', name: 'Tony', email: 'tony@example.com', isAnonymous: false },
          ...['lee', 'sam', 'pat'].map(id => ({
            id,
            type: 'user' as const,
            name: id,
            email: id + '@example.com',
            isAnonymous: false
          }))
        ],
        invitations: []
      }
    ]
  }
)

// Cloud browsers fetch owner content directly. Chats, the agent and preferences stay with the visitor.
const REFERENCE_ID = 'remote-board'
const referenceBase = `/api/workspaces/${REFERENCE_ID}`
const ownerBase = '/api/workspaces/alice:owner-board'
const remotePage = `/#/workspace/${REFERENCE_ID}`
const remote = { user_id: 'alice', workspace_id: 'owner-board' }
const remoteAnswers = {
  '/cloud/api/invitations/accepted': { remote },
  '/api/startup': { config: { environment: 'cloud', demo: false } },
  '/cloud/api/me': sharingUser,
  '/api/workspaces': [
    {
      id: REFERENCE_ID,
      path: '/visitor',
      addedAt: '',
      remote
    }
  ],
  [ownerBase]: {
    apiBase: '/api/workspaces/owner-board',
    isRemote: false,
    version: 2,
    name: 'Shared board',
    widgetGrid: []
  },
  [`${referenceBase}/skills`]: { skills: [], updateAvailable: false },
  [referenceBase]: {
    apiBase: ownerBase,
    isRemote: true,
    version: 2,
    remote,
    cwd: '/visitor',
    harness: 'claude-code'
  },
  [`${referenceBase}/state`]: { revision: 1, selected: {}, sessions: {}, pendingViews: {} },
  [`${referenceBase}/harness`]: API[`/api/workspaces/${WORKSPACE}/harness`],
  [`${referenceBase}/sessions`]: [],
  [`${ownerBase}/widgets`]: { widgets: [] },
  [`${ownerBase}/views`]: { views: [] },
  [`${ownerBase}/applet-thumbnails`]: { thumbnails: [] }
}

// The owner's list reaches a visitor under the owner's address.
const remoteOptions = {
  api: remoteAnswers,
  members: [
    { id: 'alice:owner-board', members: [sharingUser], invitations: [] }
  ] satisfies WorkspaceMembersSnapshot[]
}

test(
  'an open workspace shows the access-denied screen when it disappears from the server list',
  async page => {
    const accessCheck = Promise.withResolvers<void>()
    await page.route('**/api/workspaces', async route => {
      await accessCheck.promise
      return route.fulfill({ json: [] })
    })
    await page.goto(remotePage)
    try {
      await expect(page.getByPlaceholder('Do anything')).toBeVisible()
    } finally {
      accessCheck.resolve()
    }
    await expect(
      page.getByRole('heading', { name: 'Workspace not found or you don’t have access' })
    ).toBeVisible()
    await expect(page.getByPlaceholder('Do anything')).toHaveCount(0)
    await takeSnapshot('lost workspace access')
  },
  remoteOptions
)

test(
  'remote workspace with the visitor’s own chat and settings',
  async page => {
    await page.goto(remotePage)
    await expect(page.getByRole('button', { name: 'Customize', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New widget', exact: true })).toBeVisible()
    await expect(page.getByPlaceholder('Do anything')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create tab', exact: true })).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Members in this workspace', exact: true })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Alex (You), open sharing' })).toBeVisible()
    await takeSnapshot('remote overview')
    await page.getByRole('button', { name: 'Shared board menu', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Theme', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible()
  },
  remoteOptions
)

test(
  'manage connected agents in remote workspace settings',
  async page => {
    const requests: string[] = []
    await page.route(`**/cloud${ownerBase}/members/bot-membership`, route => {
      requests.push(route.request().method())
      return route.fulfill({ status: 204 })
    })
    await page.goto(remotePage)
    const sharing = page.getByRole('button', { name: 'Alex (You), open sharing' })
    await sharing.click()
    const people = page.getByRole('list', { name: 'Who has access' })
    await expect(people.getByText('Alex', { exact: true })).toBeVisible()
    await expect(people.getByText('Trip bot')).toHaveCount(0)
    await sharing.click()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Environment', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Agents', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible()
    const menu = page.getByRole('dialog').getByRole('button', { name: 'More options', exact: true })
    await expect(menu).toBeVisible()
    await expect(page.locator('[aria-label="Trip bot"] img')).toBeVisible()
    await expect(page.getByText('Trip bot', { exact: true })).toBeVisible()
    await expect(page.getByText('Grok Bot', { exact: true })).toBeVisible()
    await expect(page.getByText('To invite an agent', { exact: false })).toBeVisible()
    await takeSnapshot('connected workspace agents')
    await menu.click()
    const remove = page.getByRole('menuitem', { name: 'Remove', exact: true })
    await expect(remove).toBeVisible()
    await takeSnapshot('workspace agent options')
    await remove.click()
    await expect(page.getByRole('heading', { name: 'In this workspace' })).toHaveCount(0)
    await expect(page.getByText('To invite an agent', { exact: false })).toBeVisible()
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Copy prompt' })
    ).toBeVisible()
    expect(requests).toEqual(['DELETE'])
  },
  {
    ...remoteOptions,
    members: [
      {
        id: 'alice:owner-board',
        members: [
          sharingUser,
          {
            type: 'agent',
            id: 'bot',
            client: 'grok-bot',
            name: 'Trip bot',
            membershipId: 'bot-membership'
          }
        ],
        invitations: []
      }
    ]
  }
)

for (const failure of [
  {
    name: 'missing local reference',
    path: referenceBase,
    status: 404,
    message: 'Workspace not found'
  },
  {
    name: 'owner access denied',
    path: ownerBase,
    status: 404,
    message: 'Workspace not available'
  },
  {
    name: 'owner unavailable',
    path: ownerBase,
    status: 502,
    message: 'Couldn’t reach the workspace owner'
  }
]) {
  test(
    `workspace info ${failure.name} shows the appropriate recovery action`,
    async page => {
      let requests = 0
      let available = false
      await page.route(`**${failure.path}`, route => {
        requests++
        return route.fulfill(
          available
            ? { json: remoteAnswers[failure.path as keyof typeof remoteAnswers] }
            : { status: failure.status, body: failure.message }
        )
      })
      await page.goto(remotePage)
      if (failure.status === 404) {
        await expect(
          page.getByRole('heading', {
            name: 'Workspace not found or you don’t have access',
            exact: true
          })
        ).toBeVisible()
        await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
        expect(requests).toBe(1)
        await takeSnapshot('workspace not found')
        await page.getByRole('button', { name: 'Back to home', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
        return
      }
      await expect(page.getByText(failure.message, { exact: true })).toBeVisible()
      expect(requests).toBe(1)
      await takeSnapshot('workspace info failed')
      available = true
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(
        page.getByRole('button', { name: 'Shared board menu', exact: true })
      ).toBeVisible()
      expect(requests).toBe(2)
    },
    remoteOptions
  )
}

test(
  'home trash lists deleted workspaces with restore',
  async page => {
    const restore = Promise.withResolvers<void>()
    await page.route('**/api/workspaces/trash/old-store/restore', async route => {
      await restore.promise
      return route.fulfill({ json: { id: 'old-store', name: 'Old storefront' } })
    })
    await page.goto('/#/')
    const trash = page.getByRole('button', { name: 'Trash', exact: true })
    await expect(trash).toHaveAttribute('aria-expanded', 'false')
    const note = page.getByText('30 days', { exact: false })
    await expect(note).not.toBeVisible()
    await trash.click()
    await expect(note).toBeVisible()
    const row = page.getByText('Old storefront').locator('..')
    const button = row.getByRole('button', { name: 'Restore' })
    await button.click()
    try {
      await expect(button).toBeDisabled()
      await takeSnapshot('restore pending')
    } finally {
      restore.resolve()
    }
    await expect(page.getByText('Old storefront')).toHaveCount(0)
    await expect(page.getByText('Launch notes')).toBeVisible()
  },
  {
    api: {
      '/api/startup': { config: { environment: 'cloud', demo: false } },
      '/api/workspaces/trash': [
        {
          id: 'old-store',
          path: '/projects/Old storefront',
          addedAt: '',
          trashedAt: '2026-05-01T10:00:00Z'
        },
        {
          id: 'notes',
          path: '/projects/notes',
          addedAt: '',
          name: 'Launch notes',
          trashedAt: '2026-05-10T10:00:00Z'
        }
      ] satisfies WorkspaceEntry[]
    }
  }
)

test(
  'a member leaves a remote workspace from settings',
  async page => {
    let attempts = 0
    await page.route(`**${referenceBase}`, route => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      attempts++
      if (attempts === 1)
        return route.fulfill({ status: 503, json: { error: 'Cloud unavailable' } })
      return route.fulfill({ json: { success: true } })
    })
    await page.goto(remotePage)
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'General' }).click()
    const leave = page.getByRole('button', { name: 'Leave', exact: true })
    await expect(leave).toBeVisible()
    await takeSnapshot('leave workspace settings')
    await leave.click()
    await expect(page.getByText('Couldn’t leave workspace')).toBeVisible()
    await leave.click()
    await expect(page.getByRole('heading', { name: 'Create your first workspace' })).toBeVisible()
  },
  remoteOptions
)

test(
  'reopening an accepted invitation waits for the owner',
  async page => {
    let checkingAccess = false
    await page.route(`**${ownerBase}`, () => {
      checkingAccess = true
      return new Promise(() => {})
    })
    await page.goto('/#/invitations/accepted')
    await page.waitUntil('checking workspace access', () => checkingAccess)
    await expect(page.getByRole('status', { name: 'Loading setup' })).toBeVisible()
  },
  remoteOptions
)
test(
  'Home retries opening the workspace without accepting the invitation twice',
  async page => {
    let attempts = 0
    let accepted = 0
    await page.route('**/cloud/api/invitations/invite/accept', route => {
      accepted++
      return route.fulfill({ json: { remote } })
    })
    await page.route('**/api/workspaces', route => {
      if (route.request().method() !== 'POST') return route.fallback()
      attempts++
      return route.fulfill(
        attempts === 1
          ? { status: 503, body: 'Could not initialize workspace' }
          : { json: remoteAnswers['/api/workspaces'][0] }
      )
    })
    await page.goto('/#/')
    const join = page.getByRole('button', { name: 'Join', exact: true })
    await join.click()
    await expect(page.getByText('Could not initialize workspace', { exact: false })).toBeVisible()
    await join.click()
    await expect(page.getByRole('button', { name: 'Shared board menu', exact: true })).toBeVisible()
    expect(attempts).toBe(2)
    expect(accepted).toBe(1)
  },
  {
    ...remoteOptions,
    api: {
      ...remoteAnswers,
      '/cloud/api/workspaces/invitations': {
        invitations: [{ id: 'invite', workspaceName: 'Shared board', inviter: { name: 'Alice' } }]
      }
    }
  }
)

test(
  'access lost immediately after accepting an invitation creates no reference and returns home',
  async page => {
    let registrations = 0
    await page.route('**/cloud/api/invitations/invite/accept', route =>
      route.fulfill({ json: { remote } })
    )
    await page.route(`**${ownerBase}`, route =>
      route.fulfill({ status: 404, json: { error: 'Workspace not available' } })
    )
    await page.route('**/api/workspaces', route => {
      if (route.request().method() !== 'POST') return route.fallback()
      registrations++
      return route.fulfill({ json: remoteAnswers['/api/workspaces'][0] })
    })
    await page.goto('/#/invitations/invite')
    await page.getByRole('button', { name: 'Join workspace' }).click()
    await expect(
      page.getByRole('heading', {
        name: 'Workspace not found or you don’t have access',
        exact: true
      })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Join workspace' })).toHaveCount(0)
    await takeSnapshot('workspace access denied')
    await page.getByRole('button', { name: 'Back to home', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
    expect(registrations).toBe(0)
  },
  remoteOptions
)

async function mockUnassignedWorkspace(page: Page, agent: string) {
  let harness: string | undefined
  await page.route(`**${referenceBase}`, route =>
    route.fulfill({ json: { ...remoteAnswers[referenceBase], harness } })
  )
  await page.route(`**${referenceBase}/harness`, route => {
    if (route.request().method() === 'PATCH') {
      harness = agent
      return route.fulfill({ json: { id: REFERENCE_ID, harness } })
    }
    const availability = harness
      ? { status: 'available' }
      : { status: 'login-required', reason: 'Choose agent' }
    return route.fulfill({ json: { harness, availability, models: [] } })
  })
}

test(
  'an empty workspace waits for the saved default before showing Add agent',
  async page => {
    await mockUnassignedWorkspace(page, 'acp:demo')
    const release = Promise.withResolvers<void>()
    let checking = false
    await page.route('**/api/harnesses/status', async route => {
      checking = true
      await release.promise
      return route.fulfill({ json: harnessesWithAcp })
    })
    const addAgent = page.getByRole('button', { name: 'Add agent' })
    try {
      await page.goto(remotePage)
      await page.waitUntil('agent status requested', () => checking)
      await expect(page.getByRole('main').getByRole('status', { name: 'Loading' })).toBeVisible()
      await expect(addAgent).toHaveCount(0)
    } finally {
      release.resolve()
    }
    await addAgent.click()
    await expect(page.getByPlaceholder('Do anything').first()).toBeVisible()
    await expect(page.getByRole('region', { name: 'Agent setup' })).toHaveCount(0)
  },
  {
    ...remoteOptions,
    api: {
      ...remoteAnswers,
      '/api/settings': { showOnboarding: false, defaultHarness: 'acp:demo' }
    }
  }
)

test(
  'a signed-out default opens login on workspace entry and can be skipped',
  async page => {
    await mockUnassignedWorkspace(page, 'codex')
    const login = { id: 'login', url: 'https://example.invalid/login', userCode: 'TEST-123' }
    let started = false
    await page.route('**/api/harnesses/codex/auth/login', route => {
      started = true
      return route.fulfill({ json: login })
    })
    await page.route('**/api/harnesses/status', route =>
      route.fulfill({
        json: {
          ...HARNESSES,
          codex: {
            availability: { status: 'login-required', reason: 'Signed out' },
            login: started ? { ...login, state: 'pending' } : undefined
          }
        }
      })
    )
    await page.goto(remotePage)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await expect(setup.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await expect(setup).toHaveCount(0)
    await page.getByRole('button', { name: 'Add agent' }).click()
    await expect(setup.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
  },
  {
    ...remoteOptions,
    api: {
      ...remoteAnswers,
      '/api/settings': { showOnboarding: false, defaultHarness: 'codex' },
      [`${ownerBase}/views`]: { views: [{ id: 'counter', status: 'compiled', title: 'Counter' }] }
    }
  }
)

test(
  'an empty synced workspace offers agent setup on open and can connect after skipping',
  async page => {
    await mockUnassignedWorkspace(page, 'claude-code')
    await page.goto(remotePage)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await expect(setup.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
    await expect(setup.getByRole('button', { name: /My agent/ })).toHaveCount(0)
    await expect(setup.getByRole('button', { name: 'Close' })).toHaveCount(0)
    await takeSnapshot('choose agent from workspace')
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await expect(setup).toHaveCount(0)
    const addAgent = page.getByRole('button', { name: 'Add agent' })
    await expect(addAgent).toBeVisible()
    const menu = page.getByRole('button', { name: 'Shared board menu', exact: true })
    await expect(
      page.locator(`aside a[href="/workspace/${REFERENCE_ID}"] svg.tabler-icon-cube`)
    ).toBeVisible()
    await expect(menu.locator('svg.tabler-icon-cube')).toBeVisible()
    await expect(page.locator('link[rel="icon"][href*="tabler-icon-cube"]')).toBeAttached()
    await takeSnapshot('shared workspace without chat')
    await page.getByRole('button', { name: 'New widget', exact: true }).click()
    await expect(setup.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await addAgent.click()
    await expect(setup.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
    await page.getByRole('button', { name: /Claude.*Anthropic/ }).click()
    await expect(page.getByPlaceholder('Do anything').first()).toBeVisible()
    await expect(menu.locator('img')).toBeVisible()
    await expect(page.locator('link[rel="icon"][href*="claude"]')).toBeAttached()
    await expect(page.getByRole('button', { name: 'Remove New widget', exact: true })).toHaveCount(
      0
    )
  },
  { ...remoteOptions, api: { ...remoteAnswers, '/api/harnesses/status': harnessesWithAcp } }
)

test(
  'remote workspace offers dismissible setup before creating a view',
  async page => {
    let starts = 0
    let signedIn = false
    const login = { id: 'mock', url: 'https://example.invalid/login', userCode: 'MOCK-1234' }
    await page.route('**/api/harnesses/codex/auth/login', route => {
      starts++
      return route.fulfill({ json: login })
    })
    await page.route('**/api/harnesses/status', route =>
      route.fulfill({
        json: {
          ...HARNESSES,
          codex: signedIn
            ? HARNESSES.codex
            : {
                availability: { status: 'login-required', reason: 'Log in to ChatGPT' },
                login: starts ? { state: 'pending', ...login } : undefined
              }
        }
      })
    )
    await page.route(`**${referenceBase}`, route =>
      route.fulfill({ json: { ...remoteAnswers[referenceBase], harness: 'codex' } })
    )
    await page.goto(remotePage)
    const setup = page.getByRole('region', { name: 'Agent setup' })
    await expect(setup.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await expect(page.getByRole('button', { name: 'Add agent' })).toBeVisible()
    await takeSnapshot('add agent in the workspace header')
    await page.getByRole('button', { name: 'Create tab' }).click()
    await page.getByRole('menuitem', { name: 'New view' }).click()
    await expect(setup.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
    await expect(setup.getByRole('heading', { name: 'Choose your agent' })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('header').getByRole('link', { name: 'Home' })).not.toBeVisible()
    expect(starts).toBe(1)
    await takeSnapshot('sign in from workspace')
    await setup.getByRole('button', { name: 'Skip for now' }).click()
    await expect(setup).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Home', exact: true })).toBeVisible()
    const addAgent = page.getByRole('button', { name: 'Add agent' })
    await addAgent.click()
    await expect(setup.getByRole('link', { name: 'Connect ChatGPT' })).toBeVisible()
    expect(starts).toBe(1)
    signedIn = true
    await expect(setup).toHaveCount(0)
    await expect(addAgent).toHaveCount(0)
  },
  {
    ...remoteOptions,
    viewports: { '': DEFAULT_VIEWPORT, narrow: { width: 390, height: 844 } },
    api: {
      ...remoteAnswers,
      '/api/settings': { showOnboarding: false, defaultHarness: 'claude-code' },
      [`${ownerBase}/views`]: {
        views: [{ id: 'counter', status: 'compiled', title: 'Counter' }]
      },
      [`${referenceBase}/harness`]: {
        harness: 'codex',
        availability: { status: 'available' },
        models: []
      }
    }
  }
)

test(
  'home shows local cards while an owner wakes',
  async page => {
    const owner = Promise.withResolvers<void>()
    let name = 'Design notes'
    let ownerReads = 0
    await page.route(`**${ownerBase}`, async route => {
      ownerReads++
      await owner.promise
      await route.fulfill({ json: { ...remoteAnswers[ownerBase], name } })
    })
    await page.goto('/#/')
    await expect(
      page.getByRole('link', { name: 'Open Local workspace', exact: true })
    ).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open ' + REFERENCE_ID })).toBeVisible()
    await takeSnapshot('home while owner wakes')
    await page.getByRole('link', { name: 'Open Local workspace', exact: true }).click()
    await expect(page.locator('aside').getByText(REFERENCE_ID, { exact: true })).toBeVisible()
    await takeSnapshot('sidebar while owner wakes')
    owner.resolve()
    await expect(page.locator('aside').getByText('Design notes', { exact: true })).toBeVisible()
    await page.goto('/?reload=1#/')
    await expect(page.getByRole('link', { name: 'Open Design notes' })).toBeVisible()
    expect(ownerReads).toBe(1)
    await takeSnapshot('cached remote workspace')
    name = 'Renamed board'
    await page.getByRole('link', { name: 'Open Design notes' }).click()
    await expect(
      page.getByRole('button', { name: 'Renamed board menu', exact: true })
    ).toBeVisible()
    await page.getByRole('link', { name: 'Home', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Open Renamed board' })).toBeVisible()
    await page.goto('/?reload=2#/')
    await expect(page.getByRole('link', { name: 'Open Renamed board' })).toBeVisible()
    expect(ownerReads).toBe(2)
  },
  {
    api: {
      ...remoteAnswers,
      '/api/workspaces': [
        { id: WORKSPACE, path: '/local', addedAt: '', name: 'Local workspace' },
        {
          id: REFERENCE_ID,
          path: '/visitor',
          addedAt: '',
          remote
        }
      ]
    }
  }
)

test(
  'remote card opens while thumbnails load and shows a plain folder after reload',
  async page => {
    const refresh = Promise.withResolvers<void>()
    const image = ownerBase + '/applet-thumbnails/view/board:v1'
    await page.route('**' + ownerBase, route =>
      route.fulfill({ json: { ...remoteAnswers[ownerBase], thumbnails: ['view/board:v1'] } })
    )
    await page.route('**' + image, async route => {
      await refresh.promise
      await route.fulfill({
        contentType: 'image/webp',
        body: await Bun.file(
          import.meta.dir + '/../../assets/screenshots/moi-view-screen.webp'
        ).bytes()
      })
    })
    await page.goto('/#/')
    const card = page.getByRole('link', { name: 'Open Shared board' })
    try {
      await expect(card).toBeVisible()
      await card.click()
      await expect(
        page.getByRole('button', { name: 'Shared board menu', exact: true })
      ).toBeVisible()
      await page.getByRole('link', { name: 'Home', exact: true }).click()
    } finally {
      refresh.resolve()
    }
    const thumbnails = card.locator('..').locator('img')
    await expect(thumbnails).toBeVisible()
    await takeSnapshot('remote card with cached thumbnail')
    let ownerReads = 0
    await page.route('**' + ownerBase + '**', route => {
      ownerReads++
      return route.fulfill({ status: 503 })
    })
    await page.goto('/?reload=1#/')
    await expect(card).toBeVisible()
    await expect(thumbnails).toHaveCount(0)
    expect(ownerReads).toBe(0)
  },
  remoteOptions
)

const invitationAnswers = {
  ...remoteAnswers,
  '/cloud/api/workspaces/invitations': {
    invitations: [
      {
        id: 'other',
        workspaceName: 'Another workspace',
        inviter: { name: 'Bob', email: 'bob@example.com' }
      },
      {
        id: 'invite',
        workspaceName: 'Shared board',
        inviter: { name: 'Alice', email: 'alice@example.com' }
      }
    ]
  }
}

test(
  'joining from email completes onboarding and retries opening without accepting again',
  async page => {
    mockFirstRun(page, {
      base: referenceBase,
      info: remoteAnswers[referenceBase]
    })
    let accepted = 0
    let onboarding = true
    let saveFailed = false
    const saving = Promise.withResolvers<void>()
    const save = Promise.withResolvers<void>()
    await page.route('**/cloud/api/invitations/invite', route =>
      accepted ? route.fulfill({ json: { remote } }) : route.fallback()
    )
    await page.route('**/api/settings', async route => {
      if (route.request().method() === 'PATCH') {
        expect(accepted).toBe(1)
        if (!saveFailed) {
          saving.resolve()
          await save.promise
          saveFailed = true
          return route.fulfill({ status: 503, body: 'Could not save settings' })
        }
        onboarding = false
      }
      return route.fulfill({ json: { showOnboarding: onboarding } })
    })
    await page.route('**/cloud/api/invitations/invite/accept', route => {
      accepted++
      return route.fulfill({ json: { remote } })
    })
    let unavailable = true
    await page.route(`**${ownerBase}`, route =>
      route.fulfill(
        unavailable
          ? { status: 503, json: { code: 'WORKSPACE_UNAVAILABLE', error: 'Owner unavailable' } }
          : { json: remoteAnswers[ownerBase] }
      )
    )
    await page.route('**/api/workspaces', route =>
      route.fulfill({
        json:
          route.request().method() === 'POST'
            ? remoteAnswers['/api/workspaces'][0]
            : remoteAnswers['/api/workspaces']
      })
    )
    await page.goto('/#/invitations/invite')
    await expect(
      page.getByRole('heading', { name: 'alice@example.com invited you to Shared board' })
    ).toBeVisible()
    await expect(page.getByText('Another workspace')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
    expect(accepted).toBe(0)
    await takeSnapshot('workspace invitation before onboarding')
    await page.getByRole('button', { name: 'Join workspace' }).click()
    await saving.promise
    try {
      await expect(page.getByRole('button', { name: 'Joining…' })).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Skip for now' })).toBeDisabled()
    } finally {
      save.resolve()
    }
    await expect(page.getByText('Could not save settings')).toBeVisible()
    await page.goto('/?reload=1#/invitations/invite')
    await expect(page.getByText('Couldn’t open workspace')).toBeVisible()
    await expect(page.getByText('Owner unavailable', { exact: true })).toBeVisible()
    expect(onboarding).toBe(false)
    unavailable = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByLabel('Workspace welcome')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Shared board menu', exact: true })).toBeVisible()
    expect(accepted).toBe(1)
  },
  { ...remoteOptions, api: invitationAnswers }
)

for (const onboarding of [true, false]) {
  const action = onboarding ? 'Skip for now' : 'Go to Home'
  test(
    `invitation stays pending after ${action}`,
    async page => {
      await page.goto('/#/invitations/invite')
      const skip = page.getByRole('button', { name: action })
      await expect(skip).toBeVisible()
      if (!onboarding) await takeSnapshot('workspace invitation after onboarding')
      await skip.click()
      if (onboarding)
        await expect(page.getByRole('heading', { name: 'Choose your agent' })).toBeVisible()
      else await expect(page.getByText('Invited by Alice')).toBeVisible()
    },
    { api: { ...invitationAnswers, '/api/settings': { showOnboarding: onboarding } } }
  )
}

test(
  'missing invitation never offers another workspace',
  async page => {
    await page.route('**/cloud/api/invitations/expired', route => route.fulfill({ status: 404 }))
    await page.goto('/#/invitations/expired')
    await expect(page.getByText('This invitation is no longer available')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Join workspace' })).toHaveCount(0)
    await takeSnapshot('invitation unavailable')
  },
  { api: invitationAnswers }
)

test(
  'revoked invitation stops offering Join when acceptance fails',
  async page => {
    await page.route('**/cloud/api/invitations/invite/accept', route =>
      route.fulfill({ status: 404 })
    )
    await page.goto('/#/invitations/invite')
    const join = page.getByRole('button', { name: 'Join workspace' })
    await join.click()
    await expect(page.getByText('This invitation is no longer available')).toBeVisible()
    await expect(join).toHaveCount(0)
  },
  { api: invitationAnswers }
)

test(
  'accept invitation registers and opens the workspace',
  async page => {
    let accepted = false
    let registrations = 0
    let invitationReads = 0
    await page.route('**/cloud/api/workspaces/invitations', route => {
      invitationReads++
      return route.fulfill({
        json: {
          invitations: [{ id: 'invite', workspaceName: 'Team notes', inviter: { name: 'Alice' } }]
        }
      })
    })
    await page.route('**/cloud/api/invitations/invite/accept', route => {
      accepted = true
      return route.fulfill({
        json: { success: true, remote }
      })
    })
    let ownerReads = 0
    await page.route(`**${ownerBase}`, route => {
      ownerReads++
      return route.fulfill(
        accepted
          ? { json: remoteAnswers[ownerBase] }
          : { status: 404, json: { error: 'Workspace not available' } }
      )
    })
    await page.route('**/api/workspaces', route => {
      if (route.request().method() !== 'POST')
        return route.fulfill({
          json: registrations ? remoteAnswers['/api/workspaces'] : API['/api/workspaces']
        })
      expect(accepted).toBe(true)
      expect(ownerReads).toBe(1)
      registrations++
      return route.fulfill({ json: remoteAnswers['/api/workspaces'][0] })
    })
    await page.goto('/#/')
    await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Suggestions', exact: true })).toBeVisible()
    await takeSnapshot('invitation below workspaces and above imports')
    const invitations = page.getByRole('button', { name: 'Invitations', exact: true })
    await expect(invitations).toHaveAttribute('aria-expanded', 'true')
    await invitations.click()
    await expect(page.getByText('Invited by Alice')).not.toBeVisible()
    await invitations.click()
    await page.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Shared board menu', exact: true })).toBeVisible()
    expect(registrations).toBe(1)
    expect(ownerReads).toBe(1)
    expect(invitationReads).toBe(1)
  },
  {
    api: {
      ...remoteAnswers,
      '/api/workspaces/suggestions': [{ path: '/projects/notes', harnesses: ['claude-code'] }]
    }
  }
)

test(
  'Home removes only the accepted invitation when workspace access is lost',
  async page => {
    await page.route('**/cloud/api/invitations/other/accept', route =>
      route.fulfill({ json: { remote } })
    )
    await page.route(`**${ownerBase}`, route =>
      route.fulfill({ status: 404, json: { error: 'Workspace not available' } })
    )
    await page.goto('/#/')
    await page.getByRole('button', { name: 'Join', exact: true }).first().click()
    await expect(page.getByText('Workspace not available', { exact: true })).toBeVisible()
    await expect(page.getByText('Invited by Bob')).toHaveCount(0)
    await expect(page.getByText('Invited by Alice')).toBeVisible()
  },
  { ...remoteOptions, api: invitationAnswers }
)

test(
  'Home keeps retryable invitations and removes revoked ones',
  async page => {
    let status = 503
    await page.route('**/cloud/api/invitations/invite/accept', route =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: '{"error":"Could not accept invitation"}'
      })
    )
    await page.goto('/#/')
    const join = page.getByRole('button', { name: 'Join', exact: true })
    await join.click()
    await expect(page.getByText('Could not accept invitation', { exact: true })).toBeVisible()
    await expect(join).not.toBeDisabled()
    status = 404
    await join.click()
    await expect(join).toHaveCount(0)
    await expect(page.getByText('Invited by Alice')).toHaveCount(0)
  },
  {
    api: {
      ...cloudMachineFixture.api,
      '/cloud/api/workspaces/invitations': {
        invitations: [{ id: 'invite', workspaceName: 'Team notes', inviter: { name: 'Alice' } }]
      }
    }
  }
)

test(
  'failed owner view discovery can be retried',
  async page => {
    let unavailable = true
    // This browser session last visited the view before the owner's failure.
    await page.addInitScript(() => {
      sessionStorage.setItem(
        'moi:workspace-session',
        JSON.stringify({
          state: {
            workspaces: {
              'remote-board': {
                activeTab: 'views/counter',
                chatOpen: false
              }
            }
          },
          version: 0
        })
      )
    })
    await page.route(`**${ownerBase}/views`, route =>
      route.fulfill(
        unavailable
          ? { status: 503, body: 'Owner unavailable' }
          : { json: { views: [{ id: 'counter', status: 'compiled', title: 'Counter' }] } }
      )
    )
    await page.route(`**${ownerBase}/views/counter/module*`, route =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'export default function Counter() { return "Recovered owner view" }'
      })
    )
    await page.goto(remotePage)
    await expect(page.getByText('Couldn’t load workspace content', { exact: true })).toBeVisible()
    await takeSnapshot('owner content unavailable')
    unavailable = false
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page.getByText('Recovered owner view', { exact: true })).toBeVisible()
  },
  remoteOptions
)
