import { expect, spyOn, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useWorkspaces } from './api'

test.each(['ready', 'failed', 'slow', 'cached', 'damaged'] as const)(
  'home deduplicates owner requests and keeps cards available (%s)',
  async state => {
    const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
    const storage = new Map<string, string>()
    const key = (owner: string) => 'moi:workspace-card:/api/workspaces/' + owner
    storage.set(key('bob:other'), JSON.stringify({ name: 'Other owner', thumbnails: [] }))
    if (state === 'cached')
      storage.set(
        key('alice:board'),
        JSON.stringify({ name: 'Remembered', thumbnails: ['view/design:v1'] })
      )
    if (state === 'damaged') storage.set(key('alice:board'), '{')
    const globals = {
      window,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value)
      },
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
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        async (input: RequestInfo | URL) => {
          const path = String(input)
          calls.push(path)
          if (path === '/api/workspaces')
            return Response.json([
              { id: 'local', path: '/local', name: 'Local', addedAt: '' },
              {
                id: 'visitor',
                path: '/visitor',
                addedAt: '',
                remote: { user_id: 'alice', workspace_id: 'board' }
              },
              {
                id: 'another',
                path: '/another',
                addedAt: '',
                remote: { user_id: 'bob', workspace_id: 'other' }
              }
            ])
          if (path === '/api/workspaces/alice:board') {
            if (state === 'slow') return sleepingOwner
            if (state === 'failed') return new Response('Owner unavailable', { status: 503 })
            return Response.json({
              name: 'Fresh owner name',
              isRemote: false
            })
          }
          throw new Error(`Unexpected request: ${path}`)
        },
        { preconnect: fetch.preconnect }
      )
    )
    function Probe() {
      const { data: entries = [] } = useWorkspaces()
      return (
        <span data-images={entries.flatMap(entry => entry.preview?.thumbnails ?? []).length}>
          {entries.map(entry => entry.name ?? entry.id).join(',')}
        </span>
      )
    }
    const root = createRoot(document.getElementById('root')!)
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Probe />
            <Probe />
          </QueryClientProvider>
        )
      )
      const expectedLabel = {
        ready: 'Fresh owner name',
        failed: 'visitor',
        slow: 'visitor',
        cached: 'Remembered',
        damaged: 'Fresh owner name'
      }[state]
      const expectedCards = `Local,${expectedLabel},Other owner`
      for (let i = 0; i < 20 && !document.body.textContent?.includes(expectedCards); i++)
        await act(async () => {
          await Bun.sleep(10)
        })
      expect(document.body.textContent).toContain(expectedCards)
      if (state === 'slow') {
        wakeOwner(Response.json({ name: 'Awake owner', isRemote: false }))
        for (let i = 0; i < 20 && !document.body.textContent?.includes('Awake owner'); i++)
          await act(async () => {
            await Bun.sleep(10)
          })
        expect(document.body.textContent).toContain('Local,Awake owner,Other owner')
      }
      expect(calls.filter(path => path === '/api/workspaces')).toHaveLength(1)
      expect(calls.filter(path => path === '/api/workspaces/alice:board')).toHaveLength(
        state === 'cached' ? 0 : 1
      )
      expect(calls).not.toContain('/api/workspaces/bob:other')
      if (state === 'cached') {
        expect(calls).toEqual(['/api/workspaces'])
        expect(document.querySelector('span')?.getAttribute('data-images')).toBe('0')
      }
      if (state === 'slow' || state === 'ready' || state === 'damaged') {
        expect(JSON.parse(storage.get(key('alice:board'))!)).toEqual({
          name: state === 'slow' ? 'Awake owner' : 'Fresh owner name'
        })
      }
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
