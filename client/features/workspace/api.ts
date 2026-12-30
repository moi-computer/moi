import { rememberOwner } from './remote-workspace-cache'
import { getWorkspaceApiBase, isRemoteWorkspace } from './remote'
import { toast } from '@/client/components/ui/toast'
import { receiveWorkspaceHarness } from './harness-transition'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { jsonRequest, requestJson, requestVoid } from '@/client/api/http'
import { WORKSPACE_RESOURCE_OPTIONS } from '@/client/api/query-options'
import { workspaceKeys } from '@/client/api/workspace-keys'
import { BROWSER_TAB_ID } from '@/client/lib/browser-tab-id'
import { useWorkspaceEvent } from '@/client/runtime/use-client-events'
import { useHarnessStatus, useRetryHarnessStatus } from '@/client/features/harness/api'
import { useUiStore } from '@/client/store/ui'
import type { HarnessType } from '@/lib/harnesses'
import { workspaceApiBase, type RemoteWorkspaceTarget } from '@/lib/workspace-config'
import type {
  WorkspaceEntry,
  WorkspaceScreenName,
  WorkspaceHarness,
  WorkspaceLayoutResponse,
  WorkspaceInfoResponse,
  WorkspaceLayoutPatch,
  WorkspaceSkillsStatus,
  WorkspaceSkillsUpdateFailure,
  WorkspaceSuggestion
} from '@/lib/types'

// The workspace list and loader share one info query per API address.
export function workspaceInfoOptions(apiBase: string) {
  const address = decodeURIComponent(apiBase.slice('/api/workspaces/'.length))
  return {
    queryKey: workspaceKeys.layout(address),
    queryFn: async ({ signal, client }: { signal: AbortSignal; client: QueryClient }) => {
      const info = await requestJson<WorkspaceInfoResponse>(apiBase, { signal })
      if (info.isRemote) return info
      const { thumbnails, ...layout } = info
      if (address.includes(':') && !signal.aborted)
        void rememberOwner(client, apiBase, layout, thumbnails)
      return layout
    },
    staleTime: 60_000,
    retry: false
  }
}

export function upsertWorkspaceEntry(
  entries: WorkspaceEntry[] | undefined,
  entry: WorkspaceEntry
): WorkspaceEntry[] {
  const current = entries ?? []
  const existing = current.findIndex(item => item.id === entry.id || item.path === entry.path)
  if (existing === -1) return [entry, ...current]
  return current.map((item, index) => (index === existing ? { ...item, ...entry } : item))
}

export function useImportWorkspace() {
  const queryClient = useQueryClient()
  return useMutation<WorkspaceEntry, Error, ImportWorkspaceInput>({
    mutationFn: input =>
      requestJson('/api/workspaces', jsonRequest('POST', input), 'Failed to add workspace'),
    onSuccess: (entry, input) => {
      // A remote reference holds no local project files to analyze.
      if (!entry.remote) useUiStore.getState().markWorkspacePendingAnalysis(entry.id)
      queryClient.setQueryData<WorkspaceEntry[]>(workspaceKeys.all, previous =>
        upsertWorkspaceEntry(previous, entry)
      )
      queryClient.setQueryData<WorkspaceSuggestion[]>(workspaceKeys.suggestions, previous =>
        (previous ?? []).filter(item => item.path !== input.path)
      )
    }
  })
}

type ImportWorkspaceInput = {
  path: string
  harness?: HarnessType
}

type CreateWorkspaceInput = {
  name?: string
  harness?: HarnessType
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient()
  return useMutation<WorkspaceEntry, Error, CreateWorkspaceInput>({
    mutationFn: input =>
      requestJson(
        '/api/workspaces/create',
        jsonRequest('POST', input),
        'Failed to create workspace'
      ),
    onSuccess: entry => {
      queryClient.setQueryData<WorkspaceEntry[]>(workspaceKeys.all, previous =>
        upsertWorkspaceEntry(previous, entry)
      )
    }
  })
}

export async function ensureLocalWorkspace(client: QueryClient, remote: RemoteWorkspaceTarget) {
  const apiBase = workspaceApiBase(remote.workspace_id, remote.user_id)
  const owner = await client.fetchQuery({
    ...workspaceInfoOptions(apiBase),
    staleTime: 0
  })
  if (owner.isRemote) throw new Error('The owner address points to another remote reference')
  const entry = await requestJson<WorkspaceEntry>(
    '/api/workspaces',
    jsonRequest('POST', { remote }),
    'Could not open shared workspace'
  )
  await client.cancelQueries({ queryKey: workspaceKeys.all, exact: true })
  client.setQueryData<WorkspaceEntry[]>(
    workspaceKeys.all,
    entries => entries && upsertWorkspaceEntry(entries, entry)
  )
  void client.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
  return entry.id
}

export function useWorkspaceLayout(workspaceId: string) {
  const client = useQueryClient()
  const options = workspaceInfoOptions(`/api/workspaces/${workspaceId}`)
  return useQuery<WorkspaceLayoutResponse>({
    queryKey: options.queryKey,
    queryFn: async context => {
      // Reuse the owner access check once after opening a remote workspace.
      const accessKey = workspaceKeys.verifiedRemoteAccess(workspaceId)
      const checkedApiBase = client.getQueryData(accessKey)
      if (checkedApiBase) client.removeQueries({ queryKey: accessKey, exact: true })
      const local = await options.queryFn(context)
      if (context.signal.aborted) throw context.signal.reason
      if (!local.isRemote) return local
      const info = workspaceInfoOptions(local.apiBase)
      const owner = await client.fetchQuery(
        checkedApiBase === local.apiBase ? info : { ...info, staleTime: 0 }
      )
      if (context.signal.aborted) throw context.signal.reason
      if (owner.isRemote) throw new Error('The owner address points to another remote reference')
      // The folder, onboarding screens and agent belong to this visitor.
      return {
        ...owner,
        apiBase: local.apiBase,
        isRemote: local.isRemote,
        cwd: local.cwd,
        pendingScreens: local.pendingScreens,
        harness: local.harness,
        agentId: local.agentId
      }
    },
    ...WORKSPACE_RESOURCE_OPTIONS,
    retry: false
  })
}

function applyWorkspaceScreenDismissal(
  client: QueryClient,
  workspaceId: string,
  screen: WorkspaceScreenName
) {
  const queryKey = workspaceKeys.layout(workspaceId)
  function clearScreen() {
    client.setQueryData<WorkspaceLayoutResponse>(queryKey, current => {
      if (!current?.pendingScreens?.[screen]) return
      const pendingScreens = { ...current.pendingScreens }
      delete pendingScreens[screen]
      return { ...current, pendingScreens }
    })
  }
  clearScreen()
  // An older request can still bring a new name or theme. Keep those changes
  // and clear the dismissed screen again when the response arrives.
  const query = client.getQueryCache().find({ queryKey })
  if (query?.state.fetchStatus === 'fetching') void query.promise?.then(clearScreen, clearScreen)
}

export function useDismissWorkspaceScreen(workspaceId: string, screen: WorkspaceScreenName) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson<{ dismissed: boolean }>(`${workspaceApiBase(workspaceId)}/screens/${screen}`, {
        method: 'DELETE'
      }),
    onSuccess: () => applyWorkspaceScreenDismissal(client, workspaceId, screen),
    onError: error => {
      if (screen !== 'build') return
      toast.add({
        title: 'Couldn’t save your Overview preference',
        description: error.message,
        type: 'error'
      })
    }
  })
}

// Workspace models, capabilities, and readiness for credential overrides or gateways.
export function useWorkspaceHarness(workspaceId: string) {
  const queryClient = useQueryClient()
  useWorkspaceEvent(workspaceId, event => {
    // Env can swap credentials; the server dropped its cache — refetch.
    if (event.type === 'env:changed') {
      queryClient.invalidateQueries({ queryKey: workspaceKeys.harness(workspaceId) })
    }
  })
  return useQuery<WorkspaceHarness>({
    queryKey: workspaceKeys.harness(workspaceId),
    queryFn: async ({ signal }) => {
      const previous = queryClient.getQueryData<WorkspaceHarness>(
        workspaceKeys.harness(workspaceId)
      )
      const refresh = previous?.hasAuthOverrides && previous.availability.status !== 'available'
      return requestJson<WorkspaceHarness>(
        `/api/workspaces/${workspaceId}/harness${refresh ? '?refresh=true' : ''}`,
        { signal }
      )
    },
    staleTime: 30_000,
    refetchOnWindowFocus: true
  })
}

export function useWorkspaceHarnessAvailability(workspaceId: string) {
  const workspace = useWorkspaceHarness(workspaceId)
  const { data } = workspace
  const shared = useHarnessStatus(
    data?.hasAuthOverrides || data?.isFolderMissing ? undefined : data?.harness
  )
  const retry = useRetryHarnessStatus()
  const status = shared.isEnabled ? shared : workspace

  return {
    data,
    availability: status.data?.availability,
    isPending: workspace.isPending || status.isPending,
    isFetching: workspace.isFetching || status.isFetching || retry.isPending,
    isError: workspace.isError || status.isError || retry.isError,
    refetch() {
      if (shared.isEnabled && !workspace.isError) retry.mutate()
      else void workspace.refetch()
    }
  }
}

export function useWorkspaceSkills(workspaceId: string) {
  return useQuery<WorkspaceSkillsStatus>({
    queryKey: workspaceKeys.skills(workspaceId),
    queryFn: () => requestJson(`/api/workspaces/${workspaceId}/skills`),
    ...WORKSPACE_RESOURCE_OPTIONS
  })
}

type WorkspaceSkillUpdateError = Error & {
  status?: WorkspaceSkillsStatus
}

async function updateWorkspaceSkills(workspaceId: string): Promise<WorkspaceSkillsStatus> {
  const response = await fetch(`/api/workspaces/${workspaceId}/skills/update`, { method: 'POST' })
  const text = await response.text()
  let body: WorkspaceSkillsStatus | WorkspaceSkillsUpdateFailure | null = null
  try {
    body = JSON.parse(text) as WorkspaceSkillsStatus | WorkspaceSkillsUpdateFailure
  } catch {}

  if (!response.ok) {
    const message = body && 'error' in body ? body.error : text
    const error = new Error(message || 'Failed to update workspace skill')
    if (body?.skills) {
      ;(error as WorkspaceSkillUpdateError).status = {
        skills: body.skills,
        updateAvailable: body.updateAvailable
      }
    }
    throw error
  }
  if (!body) throw new Error('Invalid workspace skill update response')
  return body
}

export function useUpdateWorkspaceSkills(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<WorkspaceSkillsStatus, WorkspaceSkillUpdateError>({
    mutationFn: () => updateWorkspaceSkills(workspaceId),
    onSuccess: status => {
      queryClient.setQueryData(workspaceKeys.skills(workspaceId), status)
    },
    onError: error => {
      if (error.status) {
        queryClient.setQueryData(workspaceKeys.skills(workspaceId), error.status)
      }
    }
  })
}

export function useSaveLayout(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<void, Error, WorkspaceLayoutPatch>({
    mutationFn: layout =>
      requestVoid(
        getWorkspaceApiBase(workspaceId, queryClient),
        jsonRequest('PUT', { ...layout, origin: BROWSER_TAB_ID })
      ),
    onError: error => {
      toast.add({ title: 'Couldn’t save workspace', description: error.message, type: 'error' })
      if (isRemoteWorkspace(workspaceId, queryClient))
        void queryClient.invalidateQueries({
          queryKey: workspaceInfoOptions(getWorkspaceApiBase(workspaceId, queryClient)).queryKey,
          refetchType: 'none'
        })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.layout(workspaceId) })
    },
    onSuccess: () => {
      if (isRemoteWorkspace(workspaceId, queryClient))
        void queryClient.invalidateQueries({
          queryKey: workspaceInfoOptions(getWorkspaceApiBase(workspaceId, queryClient)).queryKey
        })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.layout(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.all, exact: true })
    }
  })
}

export function useChangeWorkspaceHarness(
  workspaceId: string,
  expected?: Pick<WorkspaceEntry, 'harness'>
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (harness: HarnessType) =>
      requestJson<WorkspaceEntry>(
        `/api/workspaces/${workspaceId}/harness`,
        jsonRequest('PATCH', { harness, expected })
      ),
    onError: () => {
      // The server may have just rejected a login that still looks ready here.
      if (expected) return queryClient.invalidateQueries({ queryKey: ['harness-status'] })
    },
    onSuccess: entry => {
      if (!entry.harness) return
      const key = workspaceKeys.harness(workspaceId)
      const current = queryClient.getQueryData<WorkspaceHarness>(key)
      if (current?.harness === entry.harness && current.hasAuthOverrides)
        return queryClient.invalidateQueries({ queryKey: key })
      return receiveWorkspaceHarness(queryClient, workspaceId, entry.harness)
    }
  })
}
