import { afterEach, expect, spyOn, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import * as router from 'wouter'
import { parseHTML } from 'linkedom'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'

import * as config from '@/client/api/app-config'
import { SidebarLayout } from '@/client/app/shell/sidebar-layout'
import { AccountProvider } from '@/client/features/account/account-provider'
import { workspaceKeys } from '@/client/api/workspace-keys'
import * as events from '@/client/runtime/use-client-events'
import type { AppEnvironment, HarnessAvailability, WorkspaceHarness } from '@/lib/types'
import { reduceChatFrame } from '@/client/features/chat/connection/chat-frames'
import { ConnectHarnessButton } from './connect-harness-button'
import { useWorkspaceHarnessSetup } from './use-workspace-harness-setup'
import { WorkspaceHarnessSetup } from './workspace-harness-setup'
import { WorkspaceScreen } from '../workspace-screen'
import * as workspaceContent from '../workspace-content'
import { WorkspaceLayoutContext } from '../workspace-layout-context'
import { createDefaultWorkspaceLayout } from '@/lib/workspace-layout'
import { holdTimers } from '@/lib/testing/held-timers'

type ScreenFixtureProps = {
  workspaceId?: string
  welcomePending?: boolean
  openFailed?: boolean
  unassigned?: boolean
  contentPending?: boolean
}

function ScreenFixture({
  workspaceId = 'test',
  welcomePending,
  openFailed,
  contentPending = false,
  unassigned
}: ScreenFixtureProps) {
  return (
    <WorkspaceLayoutContext
      value={{
        workspaceId,
        pendingScreens: welcomePending ? { welcome: true } : undefined,
        layout: createDefaultWorkspaceLayout(),
        setLayout: () => {},
        name: 'Test workspace',
        cwd: null,
        harness: unassigned ? undefined : 'codex',
        apiBase: '/api/workspaces/test',
        isRemote: false,
        isLoading: false
      }}
    >
      <WorkspaceScreen
        problem={openFailed ? <div>Open failed</div> : undefined}
        contentPending={contentPending}
        widgets={{ data: [], hasData: true, isError: false, isFetching: false, refetch: () => {} }}
        views={[]}
      />
    </WorkspaceLayoutContext>
  )
}

let cleanup = async () => {}
afterEach(async () => {
  await cleanup()
  timers?.restore()
  timers = undefined
})

type MountOptions = {
  welcomeClaimed?: boolean
  openFailed?: boolean
  unassignedDefault?: string
  demo?: boolean
  globalConnected?: boolean
  contentPending?: boolean
  check?: Promise<HarnessAvailability>
  environment?: AppEnvironment
}

async function mount(
  status: HarnessAvailability = { status: 'login-required', reason: 'Sign in' },
  {
    welcomeClaimed,
    openFailed,
    demo = false,
    unassignedDefault,
    globalConnected,
    contentPending,
    check,
    environment = 'cloud'
  }: MountOptions = {}
) {
  if (welcomeClaimed) timers = holdTimers()
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    getComputedStyle: () => ({ getPropertyValue: () => '640px', fontSize: '16px' }),
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  notifyManager.setNotifyFunction(callback => act(callback))
  const configSpy = spyOn(config, 'useAppConfig').mockReturnValue({
    environment,
    demo,
    demoInstallUrl: ''
  })
  const destinations: string[] = []
  const locationSpy = spyOn(router, 'useLocation').mockReturnValue([
    '/workspace/test',
    path => {
      destinations.push(path)
    }
  ])
  const eventsSpy = spyOn(events, 'useClientEvent').mockImplementation(() => {})
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const key = workspaceKeys.harness('test')
  const data: WorkspaceHarness = {
    harness: unassignedDefault ? undefined : 'codex',
    availability: status,
    models: [],
    supportsStreaming: true,
    supportsArchiving: true
  }
  let fail = false
  client.setQueryData(key, data)
  let globalAuth = {
    availability: globalConnected ? { status: 'available' as const } : status,
    iconUrl: '/workspace-agent.svg'
  }
  if (unassignedDefault)
    client.setQueryData(['app-settings'], { defaultHarness: unassignedDefault })
  const agent = unassignedDefault ?? 'codex'
  if (!check || unassignedDefault) client.setQueryData(['harness-status'], { [agent]: globalAuth })
  const patches: unknown[] = []
  const requests: string[] = []
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        requests.push(path)
        if (path === '/api/workspaces/test/screens/welcome' && init?.method === 'DELETE')
          return Response.json({ dismissed: welcomeClaimed })
        if (path === '/api/workspaces/test' && init?.method === 'DELETE') {
          return new Response(null, { status: 204 })
        }
        if (path.startsWith('/api/workspaces/test/harness')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)))
            return new Response('Could not connect', { status: 409 })
          }
          if (fail) throw new Error('Offline')
          return Response.json(data)
        }
        if (path.startsWith('/api/harnesses/status')) {
          if (fail) throw new Error('Offline')
          return Response.json({ [agent]: check ? { availability: await check } : globalAuth })
        }
        if (path === '/api/harnesses/codex/auth/login') {
          return Response.json({ id: 'login', url: 'https://example.invalid/login' })
        }
        throw new Error(`Unexpected request: ${path}`)
      },
      { preconnect: fetch.preconnect }
    )
  )
  const contentSpy = spyOn(workspaceContent, 'WorkspaceContent').mockImplementation(
    ({ harnessState }) =>
      unassignedDefault ? (
        <UnassignedWorkspace />
      ) : (
        <div data-content data-harness-state={harnessState} />
      )
  )
  const root = createRoot(document.getElementById('root')!)
  cleanup = async () => {
    await act(async () => {
      root.unmount()
      client.clear()
      await Bun.sleep(0)
    })
    contentSpy.mockRestore()
    fetchSpy.mockRestore()
    configSpy.mockRestore()
    locationSpy.mockRestore()
    eventsSpy.mockRestore()
    notifyManager.setNotifyFunction(callback => callback())
    for (const [key, value] of descriptors) {
      if (value) Object.defineProperty(globalThis, key, value)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  const render = () => {
    root.render(
      <QueryClientProvider client={client}>
        <ScreenFixture
          welcomePending={welcomeClaimed !== undefined}
          openFailed={openFailed}
          contentPending={contentPending}
          unassigned={!!unassignedDefault}
        />
      </QueryClientProvider>
    )
  }
  await act(async () => {
    render()
    await Bun.sleep(20)
  })
  await act(async () => {
    await Bun.sleep(20)
  })
  const update = async (availability: HarnessAvailability) => {
    await act(async () => {
      globalAuth = { ...globalAuth, availability }
      check = undefined
      reduceChatFrame({ type: 'harness:changed' }, { queryClient: client })
      await client.getQueryCache().find({ queryKey: ['harness-status'] })!.promise
      await new Promise<void>(resolve => notifyManager.schedule(resolve))
    })
  }
  const button = (text: string) =>
    Array.from(document.querySelectorAll('button')).find(item => item.textContent?.includes(text))!
  const click = async (text: string) => {
    await act(async () => {
      button(text).click()
      await Bun.sleep(20)
    })
    await act(async () => {
      await Bun.sleep(20)
    })
  }
  return {
    setContentPending: async (value: boolean) => {
      contentPending = value
      await act(async () => {
        render()
      })
    },
    destinations,
    document,
    update,
    click,
    requests,
    patches,
    setCheck: (value: Promise<HarnessAvailability>) => {
      check = value
    },
    setFail: (value: boolean) => {
      fail = value
    },
    client,
    key
  }
}

function UnassignedWorkspace() {
  const { setup, requireHarness } = useWorkspaceHarnessSetup({
    harnessState: 'unassigned',
    isEmpty: true
  })
  return setup ? (
    <WorkspaceHarnessSetup {...setup} />
  ) : (
    <ConnectHarnessButton onClick={requireHarness} />
  )
}

test('an expired default opens login even when the last visit cached it as ready', async () => {
  const { requests, patches } = await mount(undefined, {
    unassignedDefault: 'codex',
    globalConnected: true,
    check: Promise.resolve({ status: 'login-required', reason: 'Expired' })
  })
  expect(requests).toContain('/api/harnesses/codex/auth/login')
  expect(patches).toHaveLength(0)
})

test.each(['codex', 'acp:demo'])(
  'connecting %s waits for an explicit retry after failure',
  async defaultHarness => {
    const { patches, click, document } = await mount(undefined, {
      unassignedDefault: defaultHarness,
      globalConnected: true
    })
    expect(patches).toHaveLength(0)
    await click('Add agent')
    expect(document.body.textContent).toContain('Could not connect')
    expect(patches).toEqual([{ harness: defaultHarness, expected: {} }])
    await click('Try again')
    expect(patches).toHaveLength(2)
  }
)

test('signed-out workspace opens without chat', async () => {
  const { document } = await mount()
  expect(document.querySelector('[data-harness-state="setup-required"]')).not.toBeNull()
})

test('fresh readiness from home opens the workspace without another request', async () => {
  const { document, requests } = await mount({ status: 'available' })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(requests).toEqual([])
})

test('one loading state waits for workspace content after readiness succeeds', async () => {
  const { document, setContentPending } = await mount(
    { status: 'available' },
    { contentPending: true }
  )
  expect(document.querySelector('[aria-label="Loading"]')).not.toBeNull()
  expect(document.querySelector('[data-slot="workspace-pane"]')).toBeNull()
  expect(document.querySelector('[data-content]')).toBeNull()
  await setContentPending(false)
  expect(document.querySelector('[aria-label="Loading"]')).toBeNull()
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('a cold entry shows only a loading spinner until readiness is known', async () => {
  await mount(undefined, { environment: 'local' })
  const client = new QueryClient()
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ScreenFixture workspaceId="cold" />
    </QueryClientProvider>
  )
  client.clear()
  expect(html).not.toContain('data-slot="workspace-pane"')
  expect(html).toContain('aria-label="Loading"')
  expect(html).not.toContain('data-content')
})

test('the app sidebar renders known workspaces while the workspace area waits for readiness', async () => {
  await mount(undefined, { demo: true })
  const client = new QueryClient()
  client.setQueryData(workspaceKeys.all, [
    {
      id: 'cold',
      name: 'My workspace',
      path: '/tmp/cold',
      harness: 'codex',
      addedAt: '2026-01-01T00:00:00Z'
    }
  ])
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <router.Router ssrPath="/workspace/cold">
          <AccountProvider>
            <SidebarLayout>
              <ScreenFixture workspaceId="cold" contentPending />
            </SidebarLayout>
          </AccountProvider>
        </router.Router>
      </QueryClientProvider>
    )
    const { document } = parseHTML(`<html><body>${html}</body></html>`)
    expect(document.querySelector('aside a[aria-label="Home"]')).not.toBeNull()
    expect(document.querySelector('aside a[href="/workspace/cold"]')).not.toBeNull()
    expect(document.querySelector('main [aria-label="Loading"]')).not.toBeNull()
    expect(document.querySelector('main [data-slot="workspace-pane"]')).toBeNull()
  } finally {
    client.clear()
  }
})

test('expiry and login toggle chat without remounting workspace content', async () => {
  const { document, update } = await mount({ status: 'available' })
  const content = document.querySelector('[data-harness-state="ready"]')
  expect(content).not.toBeNull()
  await update({ status: 'login-required', reason: 'Expired' })
  expect(document.querySelector('[data-harness-state="setup-required"]')).toBe(content)
  await update({ status: 'available' })
  expect(document.querySelector('[data-harness-state="ready"]')).toBe(content)
})

test('unavailable and failed status checks show recovery and retry a fresh check', async () => {
  const { document, requests, click, setFail } = await mount({
    status: 'unavailable',
    reason: 'Install Codex in your terminal'
  })
  expect(document.body.textContent).toContain('Install Codex in your terminal')
  expect(document.querySelector('img[src="/workspace-agent.svg"]')).not.toBeNull()
  setFail(true)
  await click('Try again')
  expect(document.body.textContent).toContain('Could not check your agent')
  setFail(false)
  await click('Try again')
  expect(document.body.textContent).toContain('Install Codex in your terminal')
  expect(requests.filter(path => path.includes('/status?refresh=true')).length).toBe(2)
})

test('global login success unlocks workspaces without another workspace auth check', async () => {
  const { document, requests } = await mount(undefined, { globalConnected: true })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
  expect(requests).toEqual([])
})

test('a signed-out demo lets visitors retry without asking them to log in', async () => {
  const { document, requests, click } = await mount(undefined, { demo: true })
  expect(document.body.textContent).toContain('The demo agent is unavailable')
  expect(document.body.textContent).not.toContain('Sign in')
  expect(requests).toEqual([])
  await click('Try again')
  expect(requests).toEqual(['/api/harnesses/status?refresh=true'])
})

test('a ready demo opens the workspace normally', async () => {
  const { document } = await mount({ status: 'available' }, { demo: true })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('deleting a workspace with a missing folder returns home', async () => {
  const { document, client, key, click, requests, destinations } = await mount({
    status: 'unavailable',
    reason: 'Workspace folder not found'
  })
  await act(async () => {
    client.setQueryData<WorkspaceHarness>(key, previous => ({
      ...previous!,
      isFolderMissing: true
    }))
    await Bun.sleep(20)
  })
  expect(document.querySelector('h1')?.textContent).toBe('The workspace folder is missing')
  expect(document.body.textContent).not.toContain('/tmp/missing-workspace')
  expect(document.body.textContent).not.toContain('Try again')
  expect(document.body.textContent).not.toContain('Your agent is unavailable')
  expect(document.body.textContent).not.toContain('Log in')
  expect(document.querySelector('img')).toBeNull()
  await click('Delete workspace')
  expect(requests).toContain('/api/workspaces/test')
  expect(destinations).toEqual(['/'])
})

test('cached sign-out waits for verification before opening chat', async () => {
  const check = Promise.withResolvers<HarnessAvailability>()
  const { document, client } = await mount(undefined, { check: check.promise })
  expect(document.querySelector('[aria-label="Loading"]')).not.toBeNull()
  await act(async () => {
    check.resolve({ status: 'available' })
    await client.getQueryCache().find({ queryKey: ['harness-status'] })!.promise
    await new Promise<void>(resolve => notifyManager.schedule(resolve))
  })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('background checks and network failures preserve a ready workspace', async () => {
  const { document, client, key, setCheck, setFail } = await mount({ status: 'available' })
  const previousContent = document.querySelector('[data-harness-state="ready"]')
  expect(previousContent).not.toBeNull()
  const check = Promise.withResolvers<HarnessAvailability>()
  setCheck(check.promise)
  await act(async () => {
    void client.refetchQueries({ queryKey: ['harness-status'] })
    await Bun.sleep(20)
  })
  expect(document.querySelector('[data-harness-state="ready"]')).toBe(previousContent)
  await act(async () => {
    check.resolve({ status: 'available' })
    await Bun.sleep(20)
  })
  setFail(true)
  await act(async () => {
    await client.refetchQueries({ queryKey: key })
    await Bun.sleep(20)
  })
  expect(document.querySelector('[data-harness-state="ready"]')).toBe(previousContent)
})

test('a stale sign-out response cannot hide chat after login', async () => {
  const { document, client, update, setCheck, requests } = await mount()
  const check = Promise.withResolvers<HarnessAvailability>()
  setCheck(check.promise)
  void client.refetchQueries({ queryKey: ['harness-status'] })
  expect(requests).toContain('/api/harnesses/status')
  await update({ status: 'available' })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
  await act(async () => {
    check.resolve({ status: 'login-required', reason: 'Old snapshot' })
    await new Promise<void>(resolve => notifyManager.schedule(resolve))
  })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

// The welcome runs on timers of 500 ms and more. Hold them and advance the
// clock by hand so these tests do not wait three real seconds each.
let timers: ReturnType<typeof holdTimers> | undefined

async function advanceWelcome(elapsed: number) {
  await act(async () => {
    await timers!.advance(elapsed)
    await Bun.sleep(20)
  })
}

const finishWelcome = () => advanceWelcome(3000)

test('the first visit shows welcome for three seconds before revealing the workspace and chat', async () => {
  const { document } = await mount({ status: 'available' }, { welcomeClaimed: true })
  expect(document.querySelector('[aria-label="Workspace welcome"]')).not.toBeNull()
  expect(document.querySelector('[data-content]')).toBeNull()
  expect(document.querySelector('[aria-label="Workspace welcome"] svg')).not.toBeNull()
  await advanceWelcome(2100)
  expect(document.querySelector('[aria-label="Workspace welcome"]')).not.toBeNull()
  expect(document.querySelector('[aria-label="Workspace welcome"] svg')).toBeNull()
  await advanceWelcome(1000)
  expect(document.querySelector('[aria-label="Workspace welcome"]')).toBeNull()
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('welcome opens the workspace with chat hidden until login is verified', async () => {
  const { document, update, requests } = await mount(undefined, { welcomeClaimed: true })
  expect(document.querySelector('[aria-label="Workspace welcome"]')).not.toBeNull()
  expect(requests).toEqual(['/api/workspaces/test/screens/welcome'])
  await finishWelcome()
  expect(document.querySelector('[data-harness-state="setup-required"]')).not.toBeNull()
  await update({ status: 'available' })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('slow content keeps workspace content unmounted until ready', async () => {
  const { document, setContentPending } = await mount(
    { status: 'available' },
    { contentPending: true, welcomeClaimed: true }
  )
  await finishWelcome()
  expect(document.querySelector('[aria-label="Workspace welcome"]')).toBeNull()
  expect(document.querySelector('[role="status"]')).not.toBeNull()
  expect(document.querySelector('[data-content]')).toBeNull()
  await setContentPending(false)
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
  await setContentPending(true)
  expect(document.querySelector('[data-content]')).toBeNull()
})

test('a failed open leaves the welcome unclaimed', async () => {
  const { document, requests } = await mount(
    { status: 'available' },
    { welcomeClaimed: true, openFailed: true }
  )
  expect(document.body.textContent).toContain('Open failed')
  expect(requests).not.toContain('/api/workspaces/test/screens/welcome')
})

test('a second window with a stale welcome flag goes straight to the workspace', async () => {
  const first = await mount({ status: 'available' }, { welcomeClaimed: true })
  expect(first.document.querySelector('[aria-label="Workspace welcome"]')).not.toBeNull()
  await cleanup()
  const second = await mount({ status: 'available' }, { welcomeClaimed: false })
  expect(second.document.querySelector('[aria-label="Workspace welcome"]')).toBeNull()
  expect(second.document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
  await finishWelcome()
  expect(second.document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('welcome finishes while readiness is pending without opening chat', async () => {
  const check = Promise.withResolvers<HarnessAvailability>()
  const { document } = await mount(undefined, { check: check.promise, welcomeClaimed: true })
  await finishWelcome()
  expect(document.querySelector('[role="status"]')).not.toBeNull()
  expect(document.querySelector('[data-content]')).toBeNull()
  await act(async () => {
    check.resolve({ status: 'available' })
    await Bun.sleep(30)
  })
  expect(document.querySelector('[data-harness-state="ready"]')).not.toBeNull()
})

test('unavailable agent replaces welcome and keeps chat hidden', async () => {
  const { document } = await mount(
    { status: 'unavailable', reason: 'Agent is missing' },
    { welcomeClaimed: true }
  )
  expect(document.querySelector('[aria-label="Workspace welcome"]')).not.toBeNull()
  await finishWelcome()
  expect(document.body.textContent).toContain('Agent is missing')
  expect(document.querySelector('[data-content]')).toBeNull()
})

for (const environment of ['local', 'cloud'] as const) {
  test(`missing agent opens the workspace without chat in ${environment}`, async () => {
    const { document } = await mount(
      { status: 'unavailable', code: 'not-installed', reason: 'Missing' },
      { environment }
    )
    expect(document.querySelector('[data-harness-state="setup-required"]')).not.toBeNull()
  })
}
