import { isSwitchableHarness, type HarnessType } from '@/lib/harnesses'
import { useImportWorkspace } from '@/client/features/workspace/api'
import { toast } from '@/client/components/ui/toast'
import { IconPlus } from '@tabler/icons-react'
import { useLocation } from 'wouter'

import { Button } from '@/client/components/ui/button'
import { workspaceDisplayName } from '@/client/features/workspace/workspace-display-name'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import type { WorkspaceSuggestion } from '@/lib/types'
import { useWorkspaceSuggestions } from './api'
import { WorkspaceListRow, WorkspaceListSection } from './workspace-list-section'

export function WorkspaceSuggestions() {
  const suggestions = useWorkspaceSuggestions()
  const workspaces = suggestions.isSuccess ? suggestions.data : []
  const [, navigate] = useLocation()
  const add = useImportWorkspace()
  function addSuggestion({ path, harnesses }: WorkspaceSuggestion) {
    const owner = harnesses.find(id => id === 'hermes' || id === 'openclaw')
    const detectedHarness = harnesses.find(isSwitchableHarness)
    add.mutate(owner ? { path, harness: owner } : { path, detectedHarness }, {
      onSuccess: entry => navigate(`/workspace/${entry.id}`),
      onError: error => toast.add({ type: 'error', title: error.message })
    })
  }

  if (!workspaces.length) return null
  return (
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
          <Button
            variant="outline"
            size="sm"
            disabled={add.isPending}
            onClick={() => addSuggestion(workspace)}
          >
            <IconPlus stroke={1.75} />
            Add
          </Button>
        </WorkspaceListRow>
      ))}
    </WorkspaceListSection>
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
