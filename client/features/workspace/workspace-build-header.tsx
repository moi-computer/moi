import { useHarnessIconUrl } from '@/client/features/harness/api'
import type { WorkspaceTabId } from '@/lib/types'
import { WorkspaceHeaderIdentity } from './workspace-identity'
import { useWorkspaceLayoutCtx } from './workspace-layout-context'
import { type WorkspaceTabItem, WorkspaceTabs } from './workspace-tabs'

type WorkspaceBuildHeaderProps = {
  tabs: WorkspaceTabItem[]
  active: WorkspaceTabId
  onSelect: (tab: WorkspaceTabId) => void
}

// The header during a workspace's first build: its name and the tabs the agent
// adds, with nothing to rearrange, create or configure yet.
export function WorkspaceBuildHeader({ tabs, active, onSelect }: WorkspaceBuildHeaderProps) {
  const { layout, name, harness } = useWorkspaceLayoutCtx()
  const harnessIconUrl = useHarnessIconUrl(harness)
  return (
    <>
      <WorkspaceHeaderIdentity
        name={name}
        icon={layout.icon}
        fallbackIconUrl={harnessIconUrl}
        workspaceTheme={layout.theme}
      />
      <WorkspaceTabs
        tabs={tabs
          .filter(tab => tab.key !== 'scratchpad')
          .map(tab => ({ ...tab, closable: false, reorderable: false }))}
        active={active}
        createItems={[]}
        onSelect={onSelect}
        onClose={() => {}}
        onReorder={() => {}}
      />
    </>
  )
}
