import { useHarnessIconUrl } from '@/client/features/harness/api'
import { useAppConfig } from '@/client/api/app-config'
import { isSwitchableHarness } from '@/lib/harnesses'

import { WorkspaceLoadingState } from '../workspace-fallback-screen'
import { useWorkspaceHarnessAvailability } from '../api'
import { useWorkspaceWelcome, WorkspaceWelcome } from './workspace-welcome'
import { useWorkspaceLayoutCtx } from '../workspace-layout-context'
import {
  HarnessUnavailableState,
  HarnessCheckFailedState,
  WorkspaceErrorMessage,
  WorkspaceFolderMissingState
} from '../workspace-error-states'

export type WorkspaceHarnessState = 'ready' | 'unassigned' | 'setup-required'

export function useWorkspaceReadiness(contentPending = false, workspaceReady = true) {
  const { workspaceId, name, layout, harness, pendingScreens } = useWorkspaceLayoutCtx()
  const harnessIconUrl = useHarnessIconUrl(harness)
  const { demo } = useAppConfig()
  const { data, availability, isPending, isFetching, isError, refetch } =
    useWorkspaceHarnessAvailability(workspaceId)
  const needsLoginOrInstall =
    availability?.status === 'login-required' ||
    (availability?.status === 'unavailable' && availability.code === 'not-installed')
  const harnessState: WorkspaceHarnessState =
    availability?.status === 'available' ? 'ready' : data?.harness ? 'setup-required' : 'unassigned'

  function renderRecovery() {
    if (isPending) return undefined
    if (
      needsLoginOrInstall &&
      !demo &&
      !data?.isFolderMissing &&
      (!data?.harness || isSwitchableHarness(data.harness))
    )
      return undefined
    // Background network failures do not invalidate a known working workspace.
    if (isError && availability?.status === 'available') return undefined
    if (isError || !data || !availability) {
      return <HarnessCheckFailedState retrying={isFetching} onRetry={refetch} />
    }
    if (data.isFolderMissing) {
      return <WorkspaceFolderMissingState workspaceId={workspaceId} />
    }
    if (availability.status === 'available') return undefined
    if (demo && needsLoginOrInstall) {
      return (
        <WorkspaceErrorMessage
          title="The demo agent is unavailable"
          iconUrl={harnessIconUrl}
          retrying={isFetching}
          onRetry={refetch}
        />
      )
    }
    return (
      <HarnessUnavailableState
        iconUrl={harnessIconUrl}
        availability={availability}
        retrying={isFetching}
        onRetry={refetch}
      />
    )
  }

  const welcome = useWorkspaceWelcome(workspaceId, workspaceReady && !!pendingScreens?.welcome)
  const recovery = welcome === 'done' ? renderRecovery() : undefined
  return {
    content:
      welcome === 'visible' ? (
        <WorkspaceWelcome
          name={name ?? 'Workspace'}
          icon={layout.icon}
          fallbackIconUrl={harnessIconUrl}
          workspaceTheme={layout.theme}
        />
      ) : (
        (recovery ?? <WorkspaceLoadingState />)
      ),
    harnessState,
    ready: welcome === 'done' && !recovery && !contentPending && !isPending,
    showPanel: welcome === 'visible' || !!recovery
  }
}
