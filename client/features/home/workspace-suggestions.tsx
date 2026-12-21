import { IconPlus } from '@tabler/icons-react'
import { useLocation } from 'wouter'

import { Button } from '@/client/components/ui/button'
import { AddWorkspaceDialog } from '@/client/features/workspace/add/add-workspace-dialog'
import { useWorkspaceImport } from '@/client/features/workspace/add/use-workspace-import'
import { workspaceDisplayName } from '@/client/features/workspace/workspace-display-name'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import type { HarnessType } from '@/lib/types'
import { useWorkspaceSuggestions } from './api'
import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

export function WorkspaceSuggestions() {
  const suggestions = useWorkspaceSuggestions()
  const workspaces = suggestions.isSuccess ? suggestions.data : []
  const [, navigate] = useLocation()
  const importFlow = useWorkspaceImport({
    onSuccess: entry => navigate(`/workspace/${entry.id}`)
  })

  return (
    <>
      {workspaces.length > 0 && (
        <WorkspaceListSection title="Suggestions" defaultOpen={false}>
          {workspaces.map(workspace => (
            <WorkspaceListRow key={workspace.path}>
              <SuggestionIcons harnesses={workspace.harnesses} />
              <span className="shrink-0 text-sm font-medium text-foreground">
                {workspaceDisplayName(workspace)}
              </span>
              <span
                title={workspace.path}
                className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
              >
                {workspace.displayPath ?? workspace.path}
              </span>
              <Button variant="outline" size="sm" onClick={() => importFlow.startImport(workspace)}>
                <IconPlus stroke={1.75} />
                Add
              </Button>
            </WorkspaceListRow>
          ))}
        </WorkspaceListSection>
      )}

      {importFlow.workspace && (
        <AddWorkspaceDialog
          key={importFlow.workspace.path}
          workspace={importFlow.workspace}
          isPending={importFlow.isPending}
          errorMessage={importFlow.error?.message}
          onSubmit={importFlow.submit}
          onClose={importFlow.reset}
        />
      )}
    </>
  )
}

type SuggestionIconsProps = {
  harnesses: HarnessType[]
}

function SuggestionIcons({ harnesses }: SuggestionIconsProps) {
  // Only built-in harnesses contribute suggestions, so their display data is bundled.
  const icons = harnesses.map(harness => harnessPresentation(harness))
  const label = icons.map(icon => icon.label).join(', ')

  return (
    <span role="img" aria-label={label} className="inline-flex shrink-0 items-center -space-x-0.5">
      {icons.map(({ harness, iconUrl }) => (
        <img
          key={harness}
          src={iconUrl}
          alt=""
          className="size-4 shrink-0 rounded-full bg-muted ring-2 ring-muted"
        />
      ))}
    </span>
  )
}
