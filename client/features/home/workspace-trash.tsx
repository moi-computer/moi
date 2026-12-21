import { IconLoader2 } from '@tabler/icons-react'

import { WorkspaceIcon } from '@/client/components/shared/workspace-icon'
import { Button } from '@/client/components/ui/button'
import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'
import { toast } from '@/client/components/ui/toast'
import { workspaceDisplayName } from '@/client/features/workspace/workspace-display-name'

import { useHarnessIconUrl } from '@/client/features/harness/api'
import type { WorkspaceEntry } from '@/lib/types'
import { useRestoreWorkspace, useTrashedWorkspaces } from './api'

export function WorkspaceTrash() {
  const trash = useTrashedWorkspaces()
  const workspaces = trash.isSuccess ? (trash.data ?? []) : []
  if (workspaces.length === 0) return null
  return (
    <WorkspaceListSection
      title="Trash"
      defaultOpen={false}
      footerNote="Workspaces in trash are automatically deleted after 30 days"
    >
      {workspaces.map(workspace => (
        <TrashRow key={workspace.id} workspace={workspace} />
      ))}
    </WorkspaceListSection>
  )
}

type TrashRowProps = { workspace: WorkspaceEntry }

function TrashRow({ workspace }: TrashRowProps) {
  const harnessIconUrl = useHarnessIconUrl(workspace.harness)
  const restore = useRestoreWorkspace()
  return (
    <WorkspaceListRow>
      <WorkspaceIcon
        icon={workspace.icon}
        fallbackIconUrl={harnessIconUrl}
        workspaceTheme={workspace.theme}
        className="size-4 shrink-0 rounded-xs"
      />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
        {workspaceDisplayName(workspace)}
      </span>
      <Button
        variant="outline"
        size="sm"
        aria-busy={restore.isPending}
        disabled={restore.isPending}
        onClick={() =>
          restore.mutate(workspace.id, {
            onError: error => toast.add({ title: error.message, type: 'error' })
          })
        }
      >
        {restore.isPending && (
          <IconLoader2 data-icon="inline-start" stroke={1.75} className="animate-spin" />
        )}
        Restore
      </Button>
    </WorkspaceListRow>
  )
}
