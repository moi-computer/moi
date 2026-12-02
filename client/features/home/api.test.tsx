import { expect, spyOn, test } from 'bun:test'
import type { WorkspaceEntry } from '@/lib/types'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useWorkspaces, useWorkspacePresentation } from './api'

test.each(['ready', 'failed', 'slow', 'cached', 'unchanged'] as const)(
  'home deduplicates owner requests and keeps cards available (%s)',
  async state => {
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
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let wakeOwner: (response: Response) => void = () => {}
    const sleepingOwner = new Promise<Response>(resolve => {
      wakeOwner = resolve
    })
    const calls: string[] = []
    const saves: unknown[] = []
    let savedName = state === 'cached' || state === 'unchanged' ? 'Remembered' : undefined
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = String(input)
          if (path.endsWith('/remote-presentation')) {
            const saved = JSON.parse(String(init?.body))
            saves.push(saved)
            if (path === '/api/workspaces/visitor/remote-presentation') savedName = saved.name
            return new Response(null, { status: 204 })
          }
          calls.push(path)
          if (path === '/api/workspaces')
            return Response.json([
              { id: 'local', path: '/local', name: 'Local', addedAt: '' },
              {
                id: 'visitor',
                path: '/visitor',
                name: savedName,
                addedAt: '',
                remote: { user_id: 'alice', workspace_id: 'board' }
              },
              {
                id: 'another',
                name: 'Other owner',
                path: '/another',
                addedAt: '',
                remote: { user_id: 'bob', workspace_id: 'other' }
              }
            ])
          if (path === '/api/workspaces/alice:board') {
            if (state === 'slow' || state === 'cached') return sleepingOwner
            if (state === 'failed') return new Response('Owner unavailable', { status: 503 })
            return Response.json({
              name: state === 'unchanged' ? 'Remembered' : 'Fresh owner name',
              isRemote: false
            })
          }
          if (path === '/api/workspaces/bob:other')
            return Response.json({ name: 'Other owner', isRemote: false })
          throw new Error(`Unexpected request: ${path}`)
        },
        { preconnect: fetch.preconnect }
      )
    )
    type CardProps = { entry: WorkspaceEntry }
    function Card({ entry }: CardProps) {
      const { workspace, loading } = useWorkspacePresentation(entry)
      return <span>{loading ? 'Loading' : (workspace.name ?? 'Unavailable')},</span>
    }
    function Probe() {
      const { data: entries = [] } = useWorkspaces()
      return entries.map(entry => <Card key={entry.id} entry={entry} />)
    }
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>
        )
      )
      const expectedLabel = {
        ready: 'Fresh owner name',
        failed: 'Unavailable',
        slow: 'Loading',
        cached: 'Remembered',
        unchanged: 'Remembered'
      }[state]
      const expectedCards = `Local,${expectedLabel},Other owner`
      for (let i = 0; i < 20 && !document.body.textContent?.includes(expectedCards); i++)
        await act(async () => {
          await Bun.sleep(10)
        })
      expect(document.body.textContent).toContain(expectedCards)
      if (state === 'slow' || state === 'cached') {
        wakeOwner(Response.json({ name: 'Awake owner', isRemote: false }))
        for (let i = 0; i < 20 && !document.body.textContent?.includes('Awake owner'); i++)
          await act(async () => {
            await Bun.sleep(10)
          })
        expect(document.body.textContent).toContain('Local,Awake owner,Other owner')
        expect(saves).toContainEqual({
          remote: { user_id: 'alice', workspace_id: 'board' },
          name: 'Awake owner'
        })
      }
      const changed = state !== 'failed' && state !== 'unchanged'
      expect(saves).toHaveLength(changed ? 1 : 0)
      expect(calls.filter(path => path === '/api/workspaces')).toHaveLength(changed ? 2 : 1)
      expect(calls.filter(path => path !== '/api/workspaces').sort()).toEqual([
        '/api/workspaces/alice:board',
        '/api/workspaces/bob:other'
      ])
    } finally {
      await act(async () => root.unmount())
      client.clear()
      fetchSpy.mockRestore()
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    }
  }
)
