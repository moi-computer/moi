import { expect, takeSnapshot, type Page } from '@uiverify/bun'
import { onboardingIdeas } from '@/client/features/dev/onboarding-ideas'
import type {
  CompiledView,
  WorkspaceFirstRun,
  StatusMessage,
  WorkspaceLayoutResponse,
  WorkspaceState
} from '@/lib/types'
import { API, mockFirstRun, suite, WORKSPACE } from './fixtures'

const { test } = suite(import.meta.path)
const base = `/api/workspaces/${WORKSPACE}`
const workspace = `/?history#/workspace/${WORKSPACE}`

const desktop = { width: 1280, height: 800 }
const responsive = { desktop, mobile: { width: 390, height: 844 } }
const readyHeading = 'Ready to explore!'

const beforeFirstView: WorkspaceState = {
  revision: 1,
  selected: { overview: 'main' },
  sessions: { main: {} },
  pendingViews: {}
}

const initial: WorkspaceState = {
  ...beforeFirstView,
  selected: { overview: 'main', 'views/notes': 'child' },
  sessions: { main: {}, child: { tabId: 'views/notes', fork: { fromSessionId: 'main' } } },
  pendingViews: {
    notes: {
      title: 'Notes',
      status: 'submitted',
      buildSessionId: 'child',
      requirements: 'Take notes'
    }
  }
}

type BuildOptions = {
  firstRun?: WorkspaceFirstRun
  running?: string[]
  saveOverview?: Promise<void>
  deleteNotes?: Promise<void>
  updateWorkspace?: () => Promise<CompiledView[] | void>
  statusChange?: Promise<Pick<StatusMessage, 'sessionId' | 'activity'>>
}

async function setup(page: Page, state: WorkspaceState, options: BuildOptions = {}) {
  const { firstRun } = mockFirstRun(page, {
    firstRun: options.firstRun ?? { build: true },
    saveOverview: options.saveOverview
  })
  page.route(`**${base}/state`, route => route.fulfill({ json: state }))
  page.route(`**${base}/sessions/*/events`, route => route.fulfill({ json: [] }))
  page.route(`**${base}/views/notes`, async route => {
    expect(route.request().method()).toBe('DELETE')
    await options.deleteNotes
    delete state.pendingViews.notes
    delete state.selected['views/notes']
    state.revision++
    route.fulfill({ status: 204 })
  })

  const sessions = (options.running ?? ['child']).map(sessionId => ({
    workspaceId: WORKSPACE,
    sessionId,
    activity: 'running'
  }))
  page.route('**/test/activity', route =>
    route.fulfill({ json: [{ type: 'sessions:status-snapshot', sessions }] })
  )
  page.route('**/test/status', async route => {
    const change = await options.statusChange
    route.fulfill({
      json: change ? [{ type: 'session:status', workspaceId: WORKSPACE, ...change }] : []
    })
  })
  page.route('**/test/update', async route => {
    if (!options.updateWorkspace) return route.fulfill({ json: [] })
    const completedViews = await options.updateWorkspace()
    state.revision++
    route.fulfill({
      json: [{ type: 'personal-state:changed', workspaceId: WORKSPACE, state, completedViews }]
    })
  })

  // Deliver the initial snapshot before any later activity change on the same socket.
  await page.addInitScript(() => {
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        const path = new URL(String(args[0])).pathname
        if (path !== '/api/events' && path !== '/api/harness/events')
          return Reflect.construct(target, args)
        const socket = {
          onmessage: undefined as ((event: MessageEvent) => void) | undefined,
          close() {}
        }
        async function deliver(url: string) {
          const frames = await (await fetch(url)).json()
          for (const frame of frames)
            socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(frame) }))
        }
        if (path === '/api/events') void deliver('/test/update')
        else void deliver('/test/activity').then(() => deliver('/test/status'))
        return socket
      }
    })
  })
  return firstRun
}

async function expectHiddenChat(page: Page) {
  for (const name of ['Collapse chat', 'Agent', 'Add agent', 'Close chat']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
}

async function expectDefaultChatLayout(page: Page) {
  await expect(page.getByRole('button', { name: /^(Collapse chat|Agent)$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Close chat', exact: true })).toHaveCount(0)
}

test(
  'choosing an idea shows the workspace welcome before the build screen',
  async page => {
    await setup(page, structuredClone(initial), { firstRun: { welcome: true, build: true } })
    await page.route('**/api/onboarding/discover', route =>
      route.fulfill({ json: { status: 'done', ideas: onboardingIdeas } })
    )
    const firstAttempt = Promise.withResolvers<void>()
    let attempts = 0
    await page.route('**/api/onboarding/create', async route => {
      if (++attempts === 1) {
        await firstAttempt.promise
        return route.fulfill({ json: { status: 'failed', error: 'Connection failed' } })
      }
      return route.fulfill({ json: { status: 'done', workspaceId: WORKSPACE } })
    })
    await page.goto('/?history#/onboarding')
    await page.getByRole('button', { name: /Claude/ }).click()
    await page.getByRole('button', { name: 'Find ideas' }).click()
    await expect(page.getByText('Design decisions')).toBeVisible()
    await takeSnapshot('onboarding idea folders')
    const folder = page.getByRole('button', { name: 'Build Moi review desk' })
    await folder.click()
    await expect(folder).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByRole('button', { name: /^Build / })).toHaveCount(1)
    await takeSnapshot('onboarding idea selected')
    firstAttempt.resolve()
    await expect(page.getByText('Connection failed')).toBeVisible()
    await expect(folder).toHaveAttribute('aria-busy', 'false')
    await takeSnapshot('onboarding idea creation failed')
    await page.getByRole('button', { name: 'Try again' }).click()
    const welcome = page.getByLabel('Workspace welcome')
    const overview = page.getByRole('button', { name: 'Go to overview' })
    await expect(welcome).toBeVisible()
    await page.pauseClock()
    await expect(overview).toHaveCount(0)
    await expectHiddenChat(page)
    await takeSnapshot('workspace welcome')
    await page.resumeClock()
    await expect(overview).toBeVisible()
    await expect(welcome).toHaveCount(0)
    await expectHiddenChat(page)
  },
  { viewports: responsive, api: { '/api/settings': { showOnboarding: true } } }
)

test(
  'workspace build keeps focus on Overview while tabs appear and hides each chat independently',
  async page => {
    const state = structuredClone(beforeFirstView)
    const start = Promise.withResolvers<void>()
    const save = Promise.withResolvers<void>()
    const firstRun = await setup(page, state, {
      running: ['main', 'child'],
      saveOverview: save.promise,
      updateWorkspace: async () => {
        await start.promise
        Object.assign(state, structuredClone(initial))
      }
    })
    const notes = page.getByRole('button', { name: 'Notes', exact: true })
    try {
      await page.goto(workspace + '/overview')
      await expect(page.getByRole('heading', { name: 'Putting everything in place' })).toBeVisible()
      await expect(
        page.getByRole('button', { name: WORKSPACE + ' menu', exact: true })
      ).toHaveCount(0)
      await expectHiddenChat(page)
      await expect(notes).toHaveCount(0)
      await takeSnapshot('before the first view')
    } finally {
      start.resolve()
    }
    await expect(notes).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to overview' })).toBeVisible()
    await takeSnapshot('waiting for views')
    await notes.click()
    const heading = page.getByRole('heading', { name: 'Building view', exact: true })
    await expect(heading.locator('[data-slot="spinner"]')).toBeVisible()
    await expectHiddenChat(page)
    await takeSnapshot('forked view')
    await page.getByRole('button', { name: 'Overview', exact: true }).click()
    const launcher = page.getByRole('button', { name: 'Open Notes', exact: true })
    try {
      await page.getByRole('button', { name: 'Go to overview' }).click()
      await expectDefaultChatLayout(page)
      await expect(launcher).toBeVisible()
      await expect(
        page.getByRole('button', { name: WORKSPACE + ' menu', exact: true })
      ).toBeVisible()
      expect(firstRun.build).toBe(true)
    } finally {
      save.resolve()
    }
    await expect(launcher).toHaveAttribute('aria-description', 'Building view')
    await takeSnapshot('view status in widget')
    await launcher.click()
    await expect(page.getByRole('button', { name: 'Stop and discard this view' })).toBeVisible()
    await expectHiddenChat(page)
    expect(firstRun.build).toBeUndefined()
  },
  { viewports: responsive }
)

test(
  'a workspace refresh during a slow dismissal keeps Overview open',
  async page => {
    const save = Promise.withResolvers<void>()
    const rename = Promise.withResolvers<void>()
    const firstRun = await setup(page, structuredClone(initial), {
      saveOverview: save.promise
    })
    await page.route('**/test/update', async route => {
      await rename.promise
      route.fulfill({ json: [{ type: 'workspace-config:changed', workspaceId: WORKSPACE }] })
    })
    try {
      await page.goto(workspace + '/overview')
      await page.getByRole('button', { name: 'Go to overview' }).click()
      const launcher = page.getByRole('button', { name: 'Open Notes', exact: true })
      await expect(launcher).toBeVisible()
      await page.route(`**${base}`, route =>
        route.fulfill({
          json: { ...(API[base] as WorkspaceLayoutResponse), name: 'Renamed', firstRun }
        })
      )
      rename.resolve()
      await expect(page.getByRole('button', { name: 'Renamed menu', exact: true })).toBeVisible()
      await expect(launcher).toBeVisible()
      expect(firstRun.build).toBe(true)
    } finally {
      rename.resolve()
      save.resolve()
    }
  },
  { viewports: { desktop } }
)

test(
  'a failed dismissal restores the build screen and lets the user retry',
  async page => {
    await setup(page, structuredClone(initial))
    let failed = false
    await page.route(`**${base}/first-run/build`, route => {
      if (failed) return route.fallback()
      failed = true
      return route.fulfill({ status: 500, body: 'Save failed' })
    })
    await page.goto(workspace + '/overview')
    const show = page.getByRole('button', { name: 'Go to overview' })
    await show.click()
    await expect(page.getByText('Couldn’t save your Overview preference')).toBeVisible()
    await expectHiddenChat(page)
    await show.click()
    await expect(page.getByRole('button', { name: 'Open Notes', exact: true })).toBeVisible()
  },
  { viewports: { desktop } }
)

test(
  'a long view title wraps below the centered icon while building',
  async page => {
    const state = structuredClone(initial)
    const title = 'Prototype plan for the mobile workspace'
    state.pendingViews.notes.title = title
    state.pendingViews.notes.icon = 'map'
    await setup(page, state)
    await page.goto(workspace + '/views/notes')
    const heading = page.getByRole('heading', { name: title, exact: true })
    await expect(heading).toBeVisible()
    await expect(heading.locator('[data-slot="spinner"]')).toHaveCount(0)
    await takeSnapshot('long view title')
  },
  { viewports: responsive }
)

test(
  'Overview offers chat recovery when setup ends without a ready view',
  async page => {
    await setup(page, structuredClone(beforeFirstView), { running: [] })
    await page.goto(workspace + '/overview')
    await expect(
      page.getByRole('heading', { name: 'We couldn’t finish setting things up' })
    ).toBeVisible()
    await expectHiddenChat(page)
    await takeSnapshot('failed')
    await page.getByRole('button', { name: 'Go to overview' }).click()
    await expectDefaultChatLayout(page)
  },
  { viewports: responsive }
)

test(
  'Overview is ready when one view finished and another stalled',
  async page => {
    await setup(page, structuredClone(initial), { running: [] })
    await page.route(`**${base}/views`, route =>
      route.fulfill({ json: { views: [{ id: 'tasks', title: 'Tasks', status: 'compiled' }] } })
    )
    await page.goto(workspace + '/overview')
    await expect(page.getByRole('heading', { name: readyHeading })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Notes: needs attention' })).toBeVisible()
    await expectHiddenChat(page)
  },
  { viewports: { desktop } }
)

test(
  'the Views widget discards a fork directly and confirms deletion of a running manual build',
  async page => {
    const state = structuredClone(initial)
    state.pendingViews.tasks = {
      ...state.pendingViews.notes,
      title: 'Tasks',
      buildSessionId: 'sibling'
    }
    state.sessions.sibling = { tabId: 'views/tasks' }
    const finish = Promise.withResolvers<void>()
    await setup(page, state, {
      firstRun: {},
      running: ['child', 'sibling'],
      deleteNotes: finish.promise
    })
    await page.goto(workspace + '/overview')
    const notesMenu = page.getByRole('button', { name: 'View actions for Notes' })
    const tasksMenu = page.getByRole('button', { name: 'View actions for Tasks' })
    await notesMenu.click()
    const discard = page.getByRole('menuitem', { name: 'Discard', exact: true })
    const remove = page.getByRole('menuitem', { name: 'Delete', exact: true })
    await expect(discard).toBeVisible()
    await expect(remove).toHaveCount(0)
    await takeSnapshot('stop a build from Overview')
    try {
      await discard.click()
      await expect(discard).toHaveCount(0)
      await expect(notesMenu).toBeDisabled()
      await expect(tasksMenu).not.toBeDisabled()
    } finally {
      finish.resolve()
    }
    await expect(page.getByRole('button', { name: 'Open Notes' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Tasks' })).toBeVisible()
    await tasksMenu.click()
    await expect(discard).toHaveCount(0)
    await remove.click()
    await expect(page.getByRole('alertdialog', { name: 'Delete “Tasks”?' })).toBeVisible()
    await takeSnapshot('confirm deletion of a running manual build')
  },
  { viewports: { desktop } }
)

test(
  'discarding the active forked view returns to Overview',
  async page => {
    const state = structuredClone(initial)
    await setup(page, state, { firstRun: {} })
    await page.goto(workspace + '/views/notes')
    await page.getByRole('button', { name: 'Stop and discard this view' }).click()
    await expect(page.getByRole('button', { name: 'Create new view' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Collapse chat' })).toBeVisible()
  },
  { viewports: { desktop } }
)

for (const stalled of [false, true])
  test(
    `discarding a ${stalled ? 'stalled' : 'running'} build keeps focus on a sibling tab opened in the meantime`,
    async page => {
      const state = structuredClone(initial)
      state.pendingViews.tasks = {
        ...state.pendingViews.notes,
        title: 'Tasks',
        icon: 'map',
        buildSessionId: 'sibling'
      }
      state.sessions.sibling = { tabId: 'views/tasks', fork: { fromSessionId: 'main' } }
      state.selected['views/tasks'] = 'sibling'
      const finish = Promise.withResolvers<void>()
      await setup(page, state, {
        running: stalled ? ['sibling'] : ['child', 'sibling'],
        deleteNotes: finish.promise
      })
      await page.goto(workspace + '/views/notes')
      try {
        const discard = page.getByRole('button', {
          name: stalled ? 'Discard view' : 'Stop and discard this view',
          exact: true
        })
        await discard.click()
        await expect(discard).toBeDisabled()
        await takeSnapshot('discarding')
        await page.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()
        await expect(
          page.getByRole('button', { name: 'Stop and discard this view' })
        ).not.toBeDisabled()
      } finally {
        finish.resolve()
      }
      await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()
      await expectHiddenChat(page)
    },
    { viewports: { desktop } }
  )

test(
  'a finished view and dismissed Overview restore the default chat layout',
  async page => {
    const state = structuredClone(initial)
    const complete = Promise.withResolvers<void>()
    const finishOverview = Promise.withResolvers<void>()
    await setup(page, state, {
      running: ['main', 'child'],
      updateWorkspace: async () => {
        await complete.promise
        delete state.pendingViews.notes
        return [{ id: 'notes', title: 'Notes', status: 'compiled' }]
      },
      statusChange: finishOverview.promise.then(() => ({ sessionId: 'main', activity: 'idle' }))
    })
    await page.route('**/views/notes/module*', route =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'export default () => "My notes"'
      })
    )
    try {
      await page.goto(workspace + '/views/notes')
      await expect(page.getByRole('heading', { name: 'Building view' })).toBeVisible()
      await expectHiddenChat(page)
      complete.resolve()
      await expect(page.getByText('My notes', { exact: true })).toBeVisible()
      await expectDefaultChatLayout(page)
      await page.getByRole('button', { name: 'Overview', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Putting everything in place' })).toBeVisible()
      await expectHiddenChat(page)
    } finally {
      complete.resolve()
      finishOverview.resolve()
    }
    await expect(page.getByRole('heading', { name: readyHeading })).toBeVisible()
    await expectHiddenChat(page)
    await takeSnapshot('ready')
    await page.getByRole('button', { name: 'Go to overview' }).click()
    await expectDefaultChatLayout(page)
  },
  { viewports: responsive }
)

test(
  'a stopped fork allows chat recovery until work resumes',
  async page => {
    const resume = Promise.withResolvers<void>()
    await setup(page, structuredClone(initial), {
      running: [],
      statusChange: resume.promise.then(() => ({ sessionId: 'child', activity: 'running' }))
    })
    try {
      await page.goto(workspace + '/views/notes')
      await expect(
        page.getByRole('heading', { name: 'The view needs your attention' })
      ).toBeVisible()
      await expectHiddenChat(page)
      await expect(page.getByRole('button', { name: 'Discard view' })).toBeVisible()
      await takeSnapshot('needs attention')
      await page.getByRole('button', { name: 'Open chat', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Collapse chat' })).toBeVisible()
    } finally {
      resume.resolve()
    }
    await expect(page.getByRole('heading', { name: 'Building view' })).toBeVisible()
    await expectHiddenChat(page)
  },
  { viewports: { desktop } }
)

test(
  'an untracked build shows progress and keeps chat visible',
  async page => {
    const state = structuredClone(beforeFirstView)
    state.pendingViews.notes = { status: 'submitted', title: 'Notes', requirements: 'Take notes' }
    await setup(page, state, { running: [] })
    await page.goto(workspace + '/overview')
    await expect(page.getByRole('heading', { name: 'Putting everything in place' })).toBeVisible()
    const notes = page.getByRole('button', { name: 'Notes', exact: true })
    await expect(notes.locator('[data-slot="spinner"]')).toBeVisible()
    await notes.click()
    await expect(page.locator('[data-slot="spinner"]:not([data-icon])')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Collapse chat' })).toBeVisible()
    await takeSnapshot('untracked view build')
  },
  { viewports: { desktop } }
)

test(
  'a fresh build chat stays visible',
  async page => {
    const state = structuredClone(initial)
    delete state.sessions.child.fork
    await setup(page, state)
    await page.goto(workspace + '/views/notes')
    await expect(page.getByRole('button', { name: 'Collapse chat' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Stop and discard this view' })).toHaveCount(0)
  },
  { viewports: { desktop } }
)
