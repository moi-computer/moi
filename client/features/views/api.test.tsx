import { useDeleteApplet } from '@/client/features/applets/api'
import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { WorkspaceLayoutContext } from '@/client/features/workspace/workspace-layout-context'
import { createDefaultWorkspaceLayout } from '@/lib/workspace-layout'
import type { CompiledView, WorkspaceState } from '@/lib/types'
import { useCreateView, useRenameView, useSaveViewDraft, useSubmitView, useViews } from './api'
import { useDiscardView } from './use-view-actions'

const LOCAL = '/api/workspaces/visitor'
const OWNER = '/api/workspaces/alice:board'

let cleanup = async () => {}
afterEach(() => cleanup())

async function mount(isRemote: boolean, pending: string[], compiled: string[]) {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const apiBase = isRemote ? OWNER : LOCAL
  const state: WorkspaceState = {
    revision: 1,
    selected: {},
    sessions: {},
    pendingViews: Object.fromEntries(
      pending.map(id => [id, { status: 'submitted', requirements: '' }])
    )
  }
  const views: CompiledView[] = compiled.map(id => ({ id, status: 'compiled', title: id }))
  const writes: string[] = []
  const beforeDelete = mock(() => Promise.resolve())
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (method === 'GET')
          return Response.json(url.endsWith('/state') ? state : { views: structuredClone(views) })
        writes.push(`${method} ${url}`)
        if (method === 'DELETE' && url.startsWith(`${LOCAL}/views/`)) {
          const id = url.slice(`${LOCAL}/views/`.length)
          await beforeDelete()
          if (!state.pendingViews[id]) return new Response(null, { status: 404 })
          delete state.pendingViews[id]
          state.revision++
          return new Response(null, { status: 204 })
        }
        if (method === 'DELETE' && url.startsWith(`${OWNER}/views/`)) {
          const index = views.findIndex(view => url.endsWith('/' + view.id))
          if (index < 0) return new Response(null, { status: 404 })
          views.splice(index, 1)
          return new Response(null, { status: 204 })
        }
        if (url.endsWith('/submit'))
          return Response.json({ viewId: 'draft', sessionId: 'chat', state })
        return Response.json({})
      },
      { preconnect: fetch.preconnect }
    )
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let actions!: ReturnType<typeof useActions>
  function useActions() {
    return {
      ...useDiscardView(),
      create: useCreateView('visitor').mutateAsync,
      save: useSaveViewDraft('visitor').mutateAsync,
      submit: useSubmitView('visitor').mutateAsync,
      rename: useRenameView('visitor').mutateAsync,
      deleteView: useDeleteApplet('view').mutateAsync,
      deleteWidget: useDeleteApplet('widget').mutateAsync
    }
  }
  let visibleViews: string[] = []
  function Probe() {
    const views = useViews('visitor', apiBase)
    const current = useActions()
    useLayoutEffect(() => {
      actions = current
      visibleViews = views.data?.map(view => view.id) ?? []
    })
    return null
  }
  const root = createRoot(document.getElementById('root')!)
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
    })
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <WorkspaceLayoutContext
          value={{
            workspaceId: 'visitor',
            layout: createDefaultWorkspaceLayout(),
            setLayout: () => {},
            name: 'Board',
            cwd: null,
            harness: 'codex',
            apiBase,
            isRemote,
            isLoading: false
          }}
        >
          <Probe />
        </WorkspaceLayoutContext>
      </QueryClientProvider>
    )
  )
  await settle()
  cleanup = async () => {
    await act(async () => root.unmount())
    client.clear()
    // Let query notifications drain while the DOM globals still exist.
    await settle()
    fetchSpy.mockRestore()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  return {
    writes,
    beforeDelete,
    isDiscarding: (id: string) => actions.isDiscarding(id),
    visibleViews: () => visibleViews,
    settle,
    run: (action: (current: typeof actions) => Promise<unknown>) => act(() => action(actions))
  }
}

test('a remote view under construction is written to the visitor and a compiled one to the owner', async () => {
  const { writes, run } = await mount(true, ['draft'], ['built'])
  await run(actions => actions.create())
  await run(actions => actions.save({ viewId: 'draft', requirements: 'Cards' }))
  await run(actions =>
    actions.submit({ viewId: 'draft', requirements: 'Cards', sessionId: 's', optimisticId: 'o' })
  )
  await run(actions => actions.rename({ viewId: 'draft', title: 'Cards' }))
  await run(actions => actions.deleteView('draft'))
  await run(actions => actions.rename({ viewId: 'built', title: 'Plan' }))
  await run(actions => actions.deleteView('built'))
  await run(actions => actions.deleteWidget('draft'))
  expect(writes).toEqual([
    `POST ${LOCAL}/views`,
    `PATCH ${LOCAL}/views/draft`,
    `POST ${LOCAL}/views/draft/submit`,
    `PATCH ${LOCAL}/views/draft`,
    `DELETE ${LOCAL}/views/draft`,
    `PATCH ${OWNER}/views/built`,
    `DELETE ${OWNER}/views/built`,
    `DELETE ${OWNER}/widgets/draft`
  ])
})

test('overlapping discards finish independently without a workspace event', async () => {
  const { visibleViews, run, settle, beforeDelete, isDiscarding } = await mount(
    true,
    ['a', 'b'],
    ['built']
  )
  const first = Promise.withResolvers<void>()
  beforeDelete.mockImplementationOnce(() => first.promise)
  let result!: Promise<boolean>
  await run(async actions => {
    result = actions.discard('a')
  })
  await settle()
  expect(isDiscarding('a')).toBe(true)
  expect(isDiscarding('b')).toBe(false)

  await run(async actions => {
    expect(await actions.discard('b')).toBe(true)
  })
  await settle()
  expect(visibleViews()).toEqual(['built', 'a'])
  expect(isDiscarding('a')).toBe(true)
  expect(isDiscarding('b')).toBe(false)

  await act(async () => {
    first.resolve()
    expect(await result).toBe(true)
  })
  await settle()
  expect(visibleViews()).toEqual(['built'])
  expect(isDiscarding('a')).toBe(false)
})

test('a failed discard returns false and allows retry', async () => {
  const { visibleViews, run, settle, beforeDelete, isDiscarding } = await mount(
    false,
    ['draft'],
    []
  )
  beforeDelete.mockRejectedValueOnce(new Error('Offline'))
  await run(async actions => {
    expect(await actions.discard('draft')).toBe(false)
  })
  await settle()
  expect(visibleViews()).toEqual(['draft'])
  expect(isDiscarding('draft')).toBe(false)
  await run(async actions => {
    expect(await actions.discard('draft')).toBe(true)
  })
  await settle()
  expect(visibleViews()).toEqual([])
})
