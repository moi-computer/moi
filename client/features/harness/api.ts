import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { jsonRequest, requestJson, requestVoid } from '@/client/api/http'
import { isAcpHarness } from '@/lib/harness-types'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import type { HarnessStatuses, HarnessLogin, HarnessType, LoginHarnessType } from '@/lib/types'

export function startHarnessLogin(harness: HarnessType): Promise<HarnessLogin> {
  return requestJson(
    `/api/harnesses/${harness}/auth/login`,
    { method: 'POST' },
    'Could not start sign-in'
  )
}

export type { HarnessStatus, LoginHarnessType } from '@/lib/types'

const harnessStatusOptions = queryOptions({
  queryKey: ['harness-status'],
  queryFn: ({ signal }) => requestJson<HarnessStatuses>('/api/harnesses/status', { signal }),
  staleTime: Infinity,
  gcTime: Infinity,
  refetchOnWindowFocus: 'always',
  refetchInterval: query =>
    Object.values(query.state.data ?? {}).some(
      status => status?.login?.state === 'starting' || status?.login?.state === 'pending'
    )
      ? 2_000
      : false
})

// Only user-requested retries bypass the server's availability cache.
export function useRetryHarnessStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => requestJson<HarnessStatuses>('/api/harnesses/status?refresh=true'),
    onMutate: async () => {
      await client.cancelQueries({ queryKey: harnessStatusOptions.queryKey })
      return client.getQueryData(harnessStatusOptions.queryKey)
    },
    onSuccess: (statuses, _variables, previous) => {
      // An auth event received during the retry is newer than this response.
      if (client.getQueryData(harnessStatusOptions.queryKey) === previous)
        client.setQueryData(harnessStatusOptions.queryKey, statuses)
    }
  })
}

type HarnessStatusOptions = Pick<
  typeof harnessStatusOptions,
  'retry' | 'refetchOnMount' | 'refetchOnWindowFocus' | 'refetchOnReconnect'
>

export function useHarnessStatuses(options?: HarnessStatusOptions) {
  return useQuery({ ...harnessStatusOptions, ...options })
}

export function useHarnessLogout(harness: LoginHarnessType) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestVoid(`/api/harnesses/${harness}/auth/logout`, jsonRequest('POST'), 'Couldn’t log out'),
    onSettled: () => client.invalidateQueries({ queryKey: harnessStatusOptions.queryKey })
  })
}

export function useHarnessIconUrl(workspaceHarness: HarnessType | null | undefined): string {
  const harness = workspaceHarness ?? 'claude-code'
  const { data: iconUrl } = useQuery({
    ...harnessStatusOptions,
    enabled: isAcpHarness(harness),
    // Icon consumers don't need their own login polling timers.
    refetchInterval: false,
    select: statuses => statuses[harness]?.iconUrl
  })
  return iconUrl ?? harnessPresentation(harness).iconUrl
}

export function useHarnessStatus(harness: HarnessType | undefined) {
  return useQuery({
    ...harnessStatusOptions,
    enabled: harness === 'claude-code' || harness === 'codex',
    select: statuses => (harness ? statuses[harness] : undefined)
  })
}

export function submitHarnessLoginCode(harness: HarnessType, id: string, code: string) {
  return requestVoid(
    `/api/harnesses/${harness}/auth/login/${id}/code`,
    jsonRequest('POST', { code })
  )
}

export function installHarness(harness: LoginHarnessType) {
  return requestVoid(`/api/harnesses/${harness}/auth/install`, { method: 'POST' })
}
