import { rememberOwner, remoteDetails } from './remote-workspace-cache'
import { useWorkspaces } from '../home/api'
import { seedWorkspaceInfo } from '@/client/features/workspace/workspace-test-utils'
import { expect, spyOn, test } from 'bun:test'
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useSaveLayout, useWorkspaceLayout, workspaceInfoOptions } from './api'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { DEFAULT_WORKSPACE_THEME } from '@/lib/themes'
import type { WorkspaceLayoutPatch } from '@/lib/types'
import { createDefaultWorkspaceLayout } from '@/lib/workspace-layout'

test.each([false, true])(
  'opening a workspace updates the card from the owner (previously read: %s)',
  async prefetched => {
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
    let failSave = false
    const reads: string[] = []
    const writes: { url: string; body: Record<string, unknown> }[] = []
    const remote = { user_id: 'alice', workspace_id: 'board' }
    const owner = {
      ...createDefaultWorkspaceLayout(),
      name: 'Owner board',
      firstRun: { welcome: true, build: true },
      apiBase: '/api/workspaces/board',
      isRemote: false,
      harness: 'claude-code'
    }
    const visitor = {
      version: 2,
      remote,
      apiBase: '/api/workspaces/alice:board',
      isRemote: true,
      cwd: '/visitor',
      harness: 'codex'
    }
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url === '/api/workspaces')
            return Response.json([{ id: 'visitor', path: '/visitor', addedAt: '', remote }])
          if (init?.method === 'PUT') {
            if (failSave) return new Response('Save failed', { status: 500 })
            writes.push({ url, body: JSON.parse(String(init.body)) })
            return new Response(null, { status: 204 })
          }
          reads.push(url)
          expect(['/api/workspaces/visitor', '/api/workspaces/alice:board']).toContain(url)
          return Response.json(url.endsWith('/visitor') ? visitor : owner)
        },
        { preconnect: fetch.preconnect }
      )
    )
    let loaded: ReturnType<typeof useWorkspaceLayout>['data']
    let save: (value: WorkspaceLayoutPatch) => Promise<void> = async () => {}
    function Probe() {
      const workspace = useWorkspaces().data?.[0]
      const layout = useWorkspaceLayout('visitor')
      const mutation = useSaveLayout('visitor')
      useEffect(() => {
        loaded = layout.data
        save = mutation.mutateAsync
      }, [layout.data, mutation.mutateAsync])
      return <span>{workspace?.name}</span>
    }
    const root = createRoot(document.getElementById('root')!)
    try {
      if (prefetched) {
        await client.fetchQuery(workspaceInfoOptions(visitor.apiBase))
        owner.name = 'Renamed before opening'
      }
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>
        )
      )
      for (let i = 0; !loaded && i < 20; i++)
        await act(async () => {
          await Bun.sleep(10)
        })
      expect(loaded).toMatchObject({
        name: prefetched ? 'Renamed before opening' : 'Owner board',
        apiBase: '/api/workspaces/alice:board',
        isRemote: true,
        cwd: '/visitor',
        // The agent is the visitor's own, never the owner's.
        harness: 'codex'
      })
      expect(loaded?.firstRun).toBeUndefined()
      expect(reads.filter(url => url === visitor.apiBase)).toHaveLength(prefetched ? 2 : 1)
      expect(document.body.textContent).toContain(
        prefetched ? 'Renamed before opening' : 'Owner board'
      )
      writes.length = 0
      reads.length = 0
      owner.name = 'Updated board'
      await act(async () => {
        await save({ widgetGrid: [] })
      })
      expect(writes).toEqual([
        { url: visitor.apiBase, body: { widgetGrid: [], origin: expect.any(String) } }
      ])
      for (let i = 0; i < 20 && !document.body.textContent?.includes('Updated board'); i++)
        await act(async () => {
          await Bun.sleep(10)
        })
      expect(document.body.textContent).toContain('Updated board')
      expect(reads).toContain(visitor.apiBase)

      const key = workspaceKeys.layout('visitor')
      const first = { ...DEFAULT_WORKSPACE_THEME, font: 'serif' as const }
      const latest = { ...DEFAULT_WORKSPACE_THEME, font: 'mono' as const }
      reads.length = 0
      const put = Promise.withResolvers<Response>()
      fetchSpy.mockReturnValueOnce(put.promise)
      let saving: Promise<void>
      await act(async () => {
        client.setQueryData(key, { ...loaded, theme: first })
        saving = save({ theme: first })
      })
      expect(fetchSpy).toHaveBeenLastCalledWith(
        visitor.apiBase,
        expect.objectContaining({ method: 'PUT' })
      )
      await act(async () => {
        client.setQueryData(key, { ...loaded, theme: latest })
        put.resolve(new Response(null, { status: 204 }))
        await saving
      })
      expect(reads).toEqual([])
      expect(client.getQueryData(key)).toMatchObject({ theme: latest })

      failSave = true
      owner.name = 'Changed by owner'
      await act(async () => {
        await expect(save({ widgetGrid: [] })).rejects.toThrow('Save failed')
      })
      for (let i = 0; i < 20 && loaded?.name !== 'Changed by owner'; i++)
        await act(async () => {
          await Bun.sleep(10)
        })
      expect(loaded?.name).toBe('Changed by owner')
    } finally {
      await act(async () => root.unmount())
      client.clear()
      await act(async () => {
        await Bun.sleep(20)
      })
      fetchSpy.mockRestore()
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    }
  }
)

test('unknown workspace identity cannot silently select the visitor API', async () => {
  const { getWorkspaceApiBase } = await import('./remote')
  const { queryClient } = await import('@/client/api/query-client')
  const { workspaceKeys } = await import('@/client/api/workspace-keys')
  const id = 'cold-remote'
  expect(() => getWorkspaceApiBase(id)).toThrow('Workspace identity is not loaded')
  seedWorkspaceInfo(id, { user_id: 'alice', workspace_id: 'board' })
  expect(getWorkspaceApiBase(id)).toBe('/api/workspaces/alice:board')
  queryClient.removeQueries({ queryKey: workspaceKeys.layout(id) })
})

test('non-React consumers use the workspace info cache and follow its updates', async () => {
  const { getWorkspaceApiBase, isRemoteWorkspace } = await import('./remote')
  const { workspaceKeys } = await import('@/client/api/workspace-keys')
  const client = new QueryClient()
  try {
    seedWorkspaceInfo('visitor', { user_id: 'alice', workspace_id: 'board' }, client)
    expect(getWorkspaceApiBase('visitor', client)).toBe('/api/workspaces/alice:board')
    expect(isRemoteWorkspace('visitor', client)).toBe(true)
    seedWorkspaceInfo('visitor', { user_id: 'bob', workspace_id: 'board' }, client)
    expect(getWorkspaceApiBase('visitor', client)).toBe('/api/workspaces/bob:board')
    seedWorkspaceInfo('visitor', undefined, client)
    expect(getWorkspaceApiBase('visitor', client)).toBe('/api/workspaces/visitor')
    expect(isRemoteWorkspace('visitor', client)).toBe(false)
    client.removeQueries({ queryKey: workspaceKeys.layout('visitor') })
    expect(() => getWorkspaceApiBase('visitor', client)).toThrow('Workspace identity is not loaded')
  } finally {
    client.clear()
  }
})

test('a late or failed image refresh keeps the latest complete preview', async () => {
  const client = new QueryClient()
  const base = '/api/workspaces/alice:image-race'
  const slow = Promise.withResolvers<Response>()
  const image = (body: string) => new Response(body, { headers: { 'content-type': 'image/webp' } })
  const requests = spyOn(globalThis, 'fetch')
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(image('new'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  try {
    const first = rememberOwner(client, base, { name: 'Old' }, ['view/example:v1'])
    await rememberOwner(client, base, { name: 'New' }, ['view/example:v2'])
    slow.resolve(image('old'))
    await first
    await rememberOwner(client, base, { name: 'Renamed' }, ['view/example:v3'])
    expect(client.getQueryData(remoteDetails.queryKey)?.get(base)).toMatchObject({
      name: 'Renamed',
      preview: { thumbnails: ['data:image/webp;base64,bmV3'] }
    })
  } finally {
    requests.mockRestore()
    client.clear()
  }
})
