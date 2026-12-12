import type { ReactNode } from 'react'
import { WorkspaceTabMetadata } from './workspace-tab-metadata'
import { WorkspaceRegistration } from './workspace-registration'
import {
  WorkspaceErrorMessage,
  WorkspaceOpenError,
  WorkspaceUnavailableState
} from '@/client/features/workspace/workspace-error-states'
import { useWorkspaceHarnessChanges } from '@/client/features/workspace/harness-transition'
import { useWorkspaceTheme } from '@/client/runtime/workspace-theme'
import { CollabProvider } from '@/client/features/collab'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'wouter'
import { AddWorkspaceDialog } from '@/client/features/workspace/add/add-workspace-dialog'
import { useChangeWorkspaceHarness, useWorkspaceLayout } from '@/client/features/workspace/api'
import { useWorkspaceSocket } from '@/client/features/workspace/use-workspace-socket'
import { useStoreSocket } from '@/client/features/store/use-store-socket'

import { workspaceKeys } from '@/client/api/workspace-keys'
import { homePath, useAppConfig } from '@/client/api/app-config'
import { SidebarLayout } from '@/client/app/shell/sidebar-layout'
import { useWorkspaces } from '@/client/features/home/api'
import { useAppletCacheInvalidation } from '@/client/features/applets/use-applet'
import { Workspace } from '@/client/features/workspace/workspace-context'
import { WorkspaceLayoutProvider } from '@/client/features/workspace/workspace-layout-context'
import { WorkspaceScreen } from '@/client/features/workspace/workspace-screen'
import { useWorkspaceState } from '@/client/features/workspace/workspace-state'
import { useViews } from '@/client/features/views/api'
import { useWidgets } from '@/client/features/overview/api'
import { useWorkspaceEvent } from '@/client/runtime/use-client-events'
import { BROWSER_TAB_ID } from '@/client/lib/browser-tab-id'
import { workspaceApiBase } from '@/lib/workspace-config'

type WorkspaceRouteProps = {
  id: string
}

// Navigation reads the raw browser address so encoded paths and query params
// are decoded exactly once; the route only owns the workspace ID.
export function WorkspaceRoute({ id }: WorkspaceRouteProps) {
  const separator = id.indexOf(':')
  if (separator !== -1)
    return (
      <WorkspaceRegistration
        key={id}
        userId={id.slice(0, separator)}
        workspaceId={id.slice(separator + 1)}
      />
    )
  return (
    <SidebarLayout>
      <Workspace id={id}>
        <WorkspaceStartup id={id} />
      </Workspace>
    </SidebarLayout>
  )
}

function WorkspaceStartup({ id }: WorkspaceRouteProps) {
  const { environment, experimental } = useAppConfig()
  const [, navigate] = useLocation()
  const queryClient = useQueryClient()
  const change = useChangeWorkspaceHarness(id)
  const layout = useWorkspaceLayout(id)
  const personal = useWorkspaceState(id)
  const { data: workspaces } = useWorkspaces()
  const entry = workspaces?.find(workspace => workspace.id === id)
  const missing = workspaces !== undefined && !entry
  // A Home visit already cached the address. A cold Cloud link can wait for the
  // list or the layout to resolve it. The confirmed address wins if they differ.
  const listedApiBase = entry?.remote
    ? workspaceApiBase(entry.remote.workspace_id, entry.remote.user_id)
    : entry || environment === 'local'
      ? workspaceApiBase(id)
      : undefined
  const confirmed = layout.data
  const views = useViews(id, missing ? undefined : (confirmed?.apiBase ?? listedApiBase))
  const widgets = useWidgets(id, missing ? undefined : confirmed?.apiBase)
  const workspacePending = layout.isPending || personal.isPending
  const openError = (!confirmed && layout.error) || (!personal.data && personal.error)
  const needsAgent = confirmed?.isRemote && !confirmed.harness
  const canOpen = Boolean(confirmed && !workspacePending && !openError && !missing)
  const live = canOpen && !needsAgent
  // Use the authoritative address for live updates, including the initial catch-up.
  const socket = useWorkspaceSocket(id, live)
  useStoreSocket(id, socket, live && experimental?.remoteStore === true)
  useWorkspaceHarnessChanges(id, live ? (confirmed?.harness ?? 'claude-code') : null)
  useWorkspaceTheme(live ? confirmed?.theme : undefined)
  useAppletCacheInvalidation()

  useWorkspaceEvent(id, event => {
    if (event.type === 'workspace-config:changed') {
      // Skip our own save: the cache already holds it, and the refetch could
      // land an older value over a newer optimistic change.
      if (event.origin === BROWSER_TAB_ID) return
      queryClient.invalidateQueries({ queryKey: workspaceKeys.layout(id) })
    } else if (event.type === 'widgets-list:changed' || event.type === 'widget:changed') {
      // widget:changed too: a rebundle bumps the widget's content revision, and
      // the thumbnail invalidation hook reads it off this query.
      queryClient.invalidateQueries({ queryKey: workspaceKeys.widgets(id) })
    } else if (event.type === 'view:changed') {
      // view:changed also bumps the built bundle revision used by thumbnail
      // freshness checks.
      queryClient.invalidateQueries({ queryKey: workspaceKeys.views(id) })
    }
  })

  if (canOpen && needsAgent) {
    return (
      <WorkspaceLayoutProvider id={id} data={confirmed}>
        <WorkspaceTabMetadata />
        <AddWorkspaceDialog
          workspaceName={confirmed.name || id}
          isPending={change.isPending}
          errorMessage={change.error?.message}
          onClose={() => navigate(homePath())}
          onSubmit={agent =>
            change.mutate(agent, {
              onSuccess: () =>
                void queryClient.invalidateQueries({ queryKey: workspaceKeys.layout(id) })
            })
          }
        />
      </WorkspaceLayoutProvider>
    )
  }

  let problem: ReactNode
  if (missing) {
    problem = <WorkspaceUnavailableState />
  } else if (!workspacePending && openError) {
    problem = (
      <WorkspaceOpenError
        error={openError}
        retrying={layout.isFetching || personal.isFetching}
        onRetry={() => {
          void layout.refetch()
          void personal.refetch()
        }}
      />
    )
  } else if (!workspacePending && !views.data && views.isError) {
    problem = (
      <WorkspaceErrorMessage
        title="Couldn’t load workspace content"
        retrying={views.isFetching}
        onRetry={() => void views.refetch()}
      >
        Please try again.
      </WorkspaceErrorMessage>
    )
  }

  return (
    <WorkspaceLayoutProvider id={id} data={confirmed}>
      <CollabProvider workspaceId={id} enabled={live && environment === 'cloud'} socket={socket}>
        {live && <WorkspaceTabMetadata />}
        <WorkspaceScreen
          workspacePending={workspacePending}
          contentPending={!views.data}
          problem={problem}
          widgets={widgets}
          views={views.data ?? []}
        />
      </CollabProvider>
    </WorkspaceLayoutProvider>
  )
}
