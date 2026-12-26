import { useMutation, useQuery } from '@tanstack/react-query'
import { useAppConfig } from '@/client/api/app-config'
import { jsonRequest, requestJson } from '@/client/api/http'
import { useAppSettings } from '@/client/features/app-settings/api'
import { useCreateWorkspace } from '@/client/features/workspace/api'
import type { HarnessType } from '@/lib/harnesses'
import type { WorkspaceEntry } from '@/lib/types'
import type { IdeaDiscovery, OnboardingJobResult } from '@/lib/onboarding'

export function useOnboardingSettings() {
  const config = useAppConfig()
  const enabled = !config.demo
  const settings = useAppSettings()
  return {
    loading: enabled && settings.isPending,
    showOnboarding: enabled && settings.isSuccess && settings.data.showOnboarding
  }
}

// A first workspace opens in Overview. Existing workspaces are reached through Home.
export function useStartFromScratch(
  onFinish: (workspaceId?: string) => void,
  beforeCreate?: () => Promise<void>
) {
  const create = useCreateWorkspace()
  return useMutation({
    mutationFn: async (harness: HarnessType) => {
      if (create.data) return create.data.id
      await beforeCreate?.()
      const workspaces = await requestJson<WorkspaceEntry[]>('/api/workspaces')
      if (workspaces.length) return
      const entry = await create.mutateAsync({ harness })
      return entry.id
    },
    onSuccess: id => onFinish(id)
  })
}

export function cancelDiscovery(runId: string) {
  return requestJson('/api/onboarding/cancel', jsonRequest('POST', { runId }))
}

type BuildRequest = IdeaDiscovery & { ideaId: string; operationId: string }
export function useOnboardingJob(
  action: 'discover' | 'create',
  request?: IdeaDiscovery | BuildRequest,
  retry = false
) {
  return useQuery({
    queryKey: ['onboarding-job', action, request, retry],
    queryFn: ({ signal }) =>
      requestJson<OnboardingJobResult>(`/api/onboarding/${action}`, {
        ...jsonRequest('POST', { ...request, retry }),
        signal
      }),
    enabled: !!request,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: query => (query.state.data?.status === 'running' ? 1500 : false)
  })
}
