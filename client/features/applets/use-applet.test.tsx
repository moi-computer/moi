import { seedWorkspaceInfo } from '@/client/features/workspace/workspace-test-utils'
import { expect, spyOn, test } from 'bun:test'
import { act, useEffect, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { AppContext } from '@/client/runtime/app-context'
import { AppEventsClient, type ClientEvent } from '@/client/runtime/app-events'
import { useAppletCacheInvalidation, useView } from './use-applet'
import { useAppletStyle } from './applet-styles'
import * as cache from './applet-cache'
import * as journal from './applet-log'
import { Workspace } from '../workspace/workspace-context'
import { queryClient } from '@/client/api/query-client'

test('a view keeps the winning build’s stylesheet through remounts and live rebuilds', async () => {
  const { window, document } = parseHTML(
    '<html><head></head><body><div id="root"></div></body></html>'
  )
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  const workspace = `local-${crypto.randomUUID()}`
  seedWorkspaceInfo(workspace)
  const events = new AppEventsClient()
  const key = cache.appletKey('views', workspace, 'board')
  const styleKey = cache.appletStyleKey('views', workspace, 'board')
  const release = Promise.withResolvers<void>()
  Object.assign(window, { firstResponse: release.promise })
  const url = spyOn(cache, 'appletUrl').mockImplementation((_segment, _id, _name, revision) => {
    const code = [
      revision === 'old' ? 'await window.firstResponse;' : '',
      `export const __moiAppletCss = ".${revision} { color: red }";`,
      `(window.__moiAppletCss ||= new Map()).set(${JSON.stringify(styleKey)}, __moiAppletCss);`,
      `export default () => "${revision}";`
    ].join('\n')
    return `data:text/javascript;base64,${btoa(code)}`
  })
  const root = createRoot(document.getElementById('root')!)
  type BoardProps = { revision: string }
  function Board({ revision }: BoardProps) {
    const state = useView('board', revision)
    useAppletStyle(styleKey, state.version)
    useAppletCacheInvalidation()
    return state.status === 'ready' ? <state.Component /> : null
  }
  const show = (revision: string) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppContext value={{ events }}>
            <Workspace id={workspace}>
              <Board revision={revision} />
            </Workspace>
          </AppContext>
        </QueryClientProvider>
      )
    )
  try {
    await show('old')
    const old = cache.getCachedApplet(key)
    await show('new')
    await act(async () => {
      await cache.getCachedApplet(key)
    })
    expect(document.body.textContent).toBe('new')
    expect(document.head.textContent).toContain('.new')
    release.resolve()
    await act(async () => {
      await old
    })
    await act(async () => root.render(null))
    await show('new')
    expect(document.body.textContent).toBe('new')
    expect(document.head.textContent).toContain('.new')
    expect(document.head.textContent).not.toContain('.old')
    await act(async () => {
      events.emit({ type: 'view:changed', workspaceId: workspace, name: 'board', revision: 'live' })
      await Promise.resolve()
      await cache.getCachedApplet(key)
    })
    expect(document.head.textContent).toContain('.live')
    expect(document.body.textContent).toBe('live')
  } finally {
    release.resolve()
    await act(async () => root.unmount())
    url.mockRestore()
    cache.invalidateApplet('views', workspace, 'board')
    queryClient.clear()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a remote view reloads only when its revision changes, staying visible meanwhile', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const first = () => <p>First view</p>
  const second = () => <p>Second view</p>
  let finish: (component: typeof first) => void = () => {}
  let next = Promise.resolve(first)
  const load = spyOn(cache, 'getCachedApplet').mockImplementation(() => next)
  const log = spyOn(journal, 'reportAppletError').mockImplementation(() => {})
  seedWorkspaceInfo('visitor', { user_id: 'alice', workspace_id: 'board' })
  type ProbeProps = { name: string; revision: string }
  function Probe({ name, revision }: ProbeProps) {
    const state = useView(name, revision)
    return state.status === 'ready' ? <state.Component /> : <p>{state.status}</p>
  }
  const root = createRoot(document.getElementById('root')!)
  const render = (name: string, revision: string) =>
    act(async () =>
      root.render(
        <Workspace id="visitor">
          <Probe name={name} revision={revision} />
        </Workspace>
      )
    )
  try {
    await render('first', 'a')
    expect(document.body.textContent).toContain('First view')
    // An unchanged revision (a list refetch on focus) loads nothing.
    const loads = load.mock.calls.length
    await render('first', 'a')
    expect(load.mock.calls.length).toBe(loads)
    next = new Promise(resolve => {
      finish = resolve
    })
    await render('first', 'b')
    expect(load.mock.calls.length).toBe(loads + 1)
    expect(document.body.textContent).toContain('First view')
    next = Promise.resolve(second)
    await render('second', 'a')
    expect(document.body.textContent).toContain('Second view')
    await act(async () => finish(first))
    expect(document.body.textContent).toContain('Second view')
    next = Promise.reject(new Error('Owner unavailable'))
    await render('second', 'b')
    expect(document.body.textContent).toContain('Second view')
    expect(log).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    load.mockRestore()
    log.mockRestore()
    queryClient.clear()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a view rebuilt while its workspace was closed reloads when the list names the new build', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const workspace = `local-${crypto.randomUUID()}`
  seedWorkspaceInfo(workspace)
  const key = cache.appletKey('views', workspace, 'board')
  const builds = {
    a: () => <p>Build a</p>,
    b: () => <p>Build b</p>,
    c: () => <p>Build c</p>
  }
  // The module the page imported before the workspace was left.
  cache.setCachedApplet(key, Promise.resolve(builds.a), 'a')
  // Stands in for the network: dropping the module "fetches" the next build.
  let next: keyof typeof builds = 'b'
  const invalidate = spyOn(cache, 'invalidateApplet').mockImplementation(() => {
    cache.setCachedApplet(key, Promise.resolve(builds[next]), next)
  })
  const log = spyOn(journal, 'reportAppletError').mockImplementation(() => {})
  let mounts = 0
  type ProbeProps = { revision: string }
  function Probe({ revision }: ProbeProps) {
    const state = useView('board', revision)
    if (state.status !== 'ready') return <p>{state.status}</p>
    return <Mounted key={state.version} Component={state.Component} />
  }
  type MountedProps = { Component: ComponentType }
  function Mounted({ Component }: MountedProps) {
    useEffect(() => {
      mounts++
    }, [])
    return <Component />
  }
  const root = createRoot(document.getElementById('root')!)
  const render = (revision: string) =>
    act(async () =>
      root.render(
        <Workspace id={workspace}>
          <Probe revision={revision} />
        </Workspace>
      )
    )
  try {
    // Back in the workspace: the cached list still names the old build.
    await render('a')
    expect(document.body.textContent).toContain('Build a')
    expect(invalidate).not.toHaveBeenCalled()
    // The refetched list names the build made while the workspace was closed.
    await render('b')
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith('views', workspace, 'board')
    expect(document.body.textContent).toContain('Build b')
    const afterReload = mounts
    // The same list again changes nothing.
    await render('b')
    expect(mounts).toBe(afterReload)
    // A build this page already loaded off its rebuild event is not outdated
    // when the list catches up: no second reload, no remount.
    cache.setCachedApplet(key, cache.getCachedApplet(key)!, 'c')
    await render('c')
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(mounts).toBe(afterReload)
    expect(document.body.textContent).toContain('Build b')
    expect(log).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    invalidate.mockRestore()
    log.mockRestore()
    cache.invalidateApplet('views', workspace, 'board')
    queryClient.clear()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test.each([true, false])(
  'moi refresh re-reads the owner’s applet lists only in a remote workspace (remote: %s)',
  async remote => {
    const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
    const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
    const descriptors = new Map(
      Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    )
    for (const [key, value] of Object.entries(globals))
      Object.defineProperty(globalThis, key, { configurable: true, value })
    const client = new QueryClient()
    seedWorkspaceInfo(
      'visitor',
      remote ? { user_id: 'alice', workspace_id: 'board' } : undefined,
      client
    )
    const lists = [workspaceKeys.views('visitor'), workspaceKeys.widgets('visitor')]
    for (const key of lists) client.setQueryData(key, [])
    let emit: (event: ClientEvent) => void = () => {}
    // Only `subscribe` is reached by the hook under test.
    const events = {
      subscribe: (handler: (event: ClientEvent) => void) => {
        emit = handler
        return () => {}
      }
    } as unknown as AppEventsClient
    function Probe() {
      useAppletCacheInvalidation()
      return null
    }
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <AppContext value={{ events }}>
              <Workspace id="visitor">
                <Probe />
              </Workspace>
            </AppContext>
          </QueryClientProvider>
        )
      )
      const stale = () => lists.map(key => client.getQueryState(key)?.isInvalidated)
      // Another workspace's refresh never touches this one.
      await act(async () => emit({ type: 'applets:refresh', workspaceId: 'other' }))
      expect(stale()).toEqual([false, false])
      await act(async () => emit({ type: 'applets:refresh', workspaceId: 'visitor' }))
      expect(stale()).toEqual([remote, remote])
    } finally {
      await act(async () => root.unmount())
      client.clear()
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    }
  }
)
