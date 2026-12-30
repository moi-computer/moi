import { IconLetterCase, IconSettings } from '@tabler/icons-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/client/components/ui/dropdown-menu'
import {
  WorkspaceSettingsDialog,
  WorkspaceSettingsDialogTrigger
} from '@/client/features/workspace/settings/workspace-settings-dialog'
import { WorkspaceHeaderIdentity, type WorkspaceHeaderIdentityProps } from './workspace-identity'

type WorkspaceMenuProps = WorkspaceHeaderIdentityProps & {
  onOpenTheme: () => void
}

export function WorkspaceMenu({ onOpenTheme, ...identity }: WorkspaceMenuProps) {
  return (
    <WorkspaceSettingsDialog>
      <DropdownMenu>
        <DropdownMenuTrigger
          className="group/workspace-menu flex max-w-max min-w-5 flex-1 cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label={`${identity.name ?? 'Workspace'} menu`}
        >
          <WorkspaceHeaderIdentity {...identity} />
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
