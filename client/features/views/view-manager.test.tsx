import { expect, jest, spyOn, test } from 'bun:test'
import { QueryClientProvider } from '@tanstack/react-query'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { queryClient } from '@/client/api/query-client'
import { workspaceKeys } from '@/client/api/workspace-keys'
import {
  appletKey,
  invalidateApplet,
  setCachedApplet
} from '@/client/features/applets/applet-cache'
import { appletThumbnailRevision } from '@/client/features/applets/applet-thumbnail'
import { Workspace } from '@/client/features/workspace/workspace-context'
import { WorkspaceLayoutProvider } from '@/client/features/workspace/workspace-layout-context'
import { seedWorkspaceInfo } from '@/client/features/workspace/workspace-test-utils'
import { ViewManager } from './view-manager'

test('thumbnail work waits for typing to pause and never renders the view again', async () => {
  const { window, document } = parseHTML(
    '<html><body><textarea></textarea><div id="root"></div></body></html>'
  )
  Object.defineProperty(document, 'visibilityState', { value: 'visible' })
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    CSS: { escape: (value: string) => value },
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  jest.useFakeTimers()
  const id = `local-${crypto.randomUUID()}`
  const info = seedWorkspaceInfo(id)
  const stamp = new Date().toISOString()
  const thumbnails = [
    {
      kind: 'view',
      id: 'board',
      revision: appletThumbnailRevision('v1'),
      capturedAt: stamp,
      viewedAt: stamp
    }
  ]
  queryClient.setQueryData(workspaceKeys.appletThumbnails(id), thumbnails)
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json({ thumbnails }), { preconnect: fetch.preconnect })
  )
  const saves = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT').length
  let renders = 0
  function Board() {
    renders++
    return <p>Long view</p>
  }
  setCachedApplet(appletKey('views', id, 'board'), Promise.resolve(Board), 'v1')
  const root = createRoot(document.getElementById('root')!)
  const advance = (ms: number) => act(async () => jest.advanceTimersByTime(ms))
  const edit = () =>
    document.querySelector('textarea')!.dispatchEvent(new window.Event('input', { bubbles: true }))
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Workspace id={id}>
            <WorkspaceLayoutProvider id={id} data={info}>
              <ViewManager
                views={[{ id: 'board', title: 'Board', status: 'compiled', revision: 'v1' }]}
                activeViewId="board"
                params={{}}
              />
            </WorkspaceLayoutProvider>
          </Workspace>
        </QueryClientProvider>
      )
    )
    await advance(4_900)
    expect(document.body.textContent).toContain('Long view')
    const initial = renders
    for (let i = 0; i < 6; i++) {
      edit()
      await advance(400)
      expect(saves()).toBe(0)
    }
    await advance(5_000)
    expect(saves()).toBe(1)
    edit()
    await advance(6_000)
    expect(saves()).toBe(1)
    expect(renders).toBe(initial)
  } finally {
    await act(async () => root.unmount())
    fetchSpy.mockRestore()
    invalidateApplet('views', id, 'board')
    queryClient.clear()
    jest.useRealTimers()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
