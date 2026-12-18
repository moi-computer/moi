import { type ReactNode, createContext, useCallback, useContext, useMemo, useRef } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { type WorkspaceLayoutResponse, useSaveLayout } from '@/client/features/workspace/api'
import { useAcpHarnessInfo } from '@/client/features/harness/api'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { harnessIcon } from '@/client/lib/harness-presentation'
import { useLatestRef } from '@/client/lib/use-latest-ref'
import type { WorkspaceLayout, WorkspaceLayoutPatch, HarnessType } from '@/lib/types'
import { createDefaultWorkspaceLayout } from '@/lib/workspace-layout'

export type WorkspaceLayoutContextValue = {
  // Shared widget layout and theme. Falls back to an
  // empty default while the query is still loading.
  layout: WorkspaceLayout
  // Merge a partial update into the layout: updates the query cache immediately
  // (optimistic) then debounces a PUT to the server via the save mutation.
  setLayout: (update: WorkspaceLayoutPatch) => void
  // Workspace metadata that rides along on the layout endpoint.
  name: string | null
  cwd: string | null
  // The agent backend (claude-code / openclaw …). Exposed here so descendants
  // can reuse the shared layout query instead of spawning another observer
  // that could refetch on mount and clobber an optimistic layout update.
  harness: HarnessType | null
  // The harness logo, shown when the workspace has no icon of its own.
  fallbackIcon: string
  // The workspace's registry id (the route param), so descendants can key
  // their own queries (e.g. the model picker) without prop-drilling.
  workspaceId: string
  apiBase: string
  isRemote: boolean
  isLoading: boolean
}

// Exported (with its value type) so fixture surfaces like /dev/chat-states can
// provide a static value without mounting the query-backed provider.
export const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null)

export function useWorkspaceLayoutCtx(): WorkspaceLayoutContextValue {
  const ctx = useContext(WorkspaceLayoutContext)
  if (!ctx) throw new Error('useWorkspaceLayoutCtx must be used within <WorkspaceLayoutProvider>')
  return ctx
}

// The theme alone, for chrome that only needs to paint itself (widget frames,
// previews). Unlike `useWorkspaceLayoutCtx` this tolerates being read outside a
// provider and returns `undefined` there, which callers already treat as "use
// the default theme" — so the same component still renders in isolation.
export function useWorkspaceThemeSetting(): WorkspaceLayout['theme'] {
  return useContext(WorkspaceLayoutContext)?.layout.theme
}

// Expose the layout separately from its routing metadata.
function stripMeta(data: WorkspaceLayoutResponse): WorkspaceLayout {
  const {
    cwd: _cwd,
    name: _name,
    harness: _harness,
    agentId: _agentId,
    apiBase: _apiBase,
    isRemote: _isRemote,
    ...layout
  } = data
  return layout
}

type WorkspaceLayoutProviderProps = {
  id: string
  data: WorkspaceLayoutResponse | undefined
  children: ReactNode
}

// The route loads the workspace. This provider exposes the layout and keeps
// layout edits optimistic through the same React Query cache.
export function WorkspaceLayoutProvider({ id, data, children }: WorkspaceLayoutProviderProps) {
  const qc = useQueryClient()
  const save = useSaveLayout(id)
  const harness = data?.harness ?? (data && !data.isRemote ? 'claude-code' : null)
  const acpInfo = useAcpHarnessInfo([harness])
  const fallbackIcon = harnessIcon(harness ?? 'claude-code', acpInfo(harness))

  // `setLayout` must be referentially stable (it feeds effect deps in the grid
  // reconcile), so reach the latest mutate via a ref instead of closing over it.
  const saveRef = useLatestRef(save.mutate)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSave = useRef<WorkspaceLayoutPatch | null>(null)

  const setLayout = useCallback(
    (update: WorkspaceLayoutPatch) => {
      const key = workspaceKeys.layout(id)
      const prev = qc.getQueryData<WorkspaceLayoutResponse>(key)
      if (!prev) return
      // A GET already in flight would land the pre-change layout over this edit.
      void qc.cancelQueries({ queryKey: key })
      // Optimistic: the grid/theme reflects the change before the PUT lands.
      const next = { ...prev, ...update }
      qc.setQueryData<WorkspaceLayoutResponse>(key, next)
      pendingSave.current = { ...pendingSave.current, ...update }

      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        timer.current = null
        const payload = pendingSave.current
        pendingSave.current = null
        if (payload) saveRef.current(payload)
      }, 600)
    },
    [id, qc, saveRef]
  )

  // Memoized so the context value keeps a stable identity across unrelated
  // renders — otherwise every consumer (WorkspaceView, Overview, ModelPicker,
  // TurnView, …) would re-render whenever this provider re-renders. `setLayout`
  // is already stable; the rest derive from `query.data`.
  const value = useMemo<WorkspaceLayoutContextValue>(
    () => ({
      layout: data ? stripMeta(data) : createDefaultWorkspaceLayout(),
      setLayout,
      name: data?.name ?? null,
      cwd: data?.cwd ?? null,
      harness,
      fallbackIcon,
      workspaceId: id,
      apiBase: data?.apiBase ?? '',
      isRemote: data?.isRemote ?? false,
      isLoading: !data
    }),
    [data, setLayout, id, harness, fallbackIcon]
  )

  return <WorkspaceLayoutContext value={value}>{children}</WorkspaceLayoutContext>
}
