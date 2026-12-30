import { useState } from 'react'

import { IconLetterCase, IconSettings } from '@tabler/icons-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/client/components/ui/dropdown-menu'
import { useHarnessIconUrl } from '@/client/features/harness/api'
import {
  WorkspaceSettingsDialog,
  WorkspaceSettingsDialogTrigger
} from '@/client/features/workspace/settings/workspace-settings-dialog'
import { WorkspaceHeaderIdentity } from './workspace-identity'
import { useWorkspaceLayoutCtx } from './workspace-layout-context'

type WorkspaceMenuProps = {
  onOpenTheme: () => void
}

export function WorkspaceMenu({ onOpenTheme }: WorkspaceMenuProps) {
  const { layout, name, harness } = useWorkspaceLayoutCtx()
  const harnessIconUrl = useHarnessIconUrl(harness)
  const [iconHovered, setIconHovered] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <WorkspaceSettingsDialog>
      <DropdownMenu onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          className="flex max-w-max min-w-5 flex-1 cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label={`${name ?? 'Workspace'} menu`}
          onPointerEnter={() => setIconHovered(true)}
          onPointerLeave={() => setIconHovered(false)}
        >
          <WorkspaceHeaderIdentity
            name={name}
            icon={layout.icon}
            fallbackIconUrl={harnessIconUrl}
            workspaceTheme={layout.theme}
            menuHint={iconHovered || menuOpen}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={6} className="w-36">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={onOpenTheme}>
              <IconLetterCase stroke={1.75} />
              Theme
            </DropdownMenuItem>
            <DropdownMenuItem
              nativeButton
              render={<WorkspaceSettingsDialogTrigger />}
              className="w-full"
            >
              <IconSettings stroke={1.75} />
              Settings
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </WorkspaceSettingsDialog>
  )
}
