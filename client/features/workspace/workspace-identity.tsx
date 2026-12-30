import type { ComponentProps, ReactNode } from 'react'

import { WorkspaceIcon } from '@/client/components/shared/workspace-icon'
import { InlineInput } from '@/client/components/ui/inline-input'
import { cn } from '@/client/lib/cn'

type IconProps = Omit<ComponentProps<typeof WorkspaceIcon>, 'className'>

export type WorkspaceHeaderIdentityProps = IconProps & {
  name: string | null
}

export function WorkspaceHeaderIdentity({ name, ...iconProps }: WorkspaceHeaderIdentityProps) {
  return (
    <span className="flex max-w-max min-w-5 flex-1 items-center gap-2">
      <WorkspaceIcon
        {...iconProps}
        className="size-5 rounded-sm group-hover/workspace-menu:hidden group-data-[popup-open]/workspace-menu:hidden"
      />
      <WorkspaceIcon
        icon={{ ...iconProps.icon, type: 'glyph', value: 'dots' }}
        workspaceTheme={iconProps.workspaceTheme}
        className="hidden size-5 rounded-sm group-hover/workspace-menu:inline-flex group-data-[popup-open]/workspace-menu:inline-flex"
      />
      {name && <span className="truncate text-sm font-medium text-foreground">{name}</span>}
    </span>
  )
}

export type WorkspaceIdentityProps = IconProps & {
  name?: string
  onNameChange?: (name: string) => void
  onNameCommit?: (name: string) => void
  renderIcon?: (icon: ReactNode) => ReactNode
}

export function WorkspaceIdentity({
  name = 'Workspace',
  onNameChange,
  onNameCommit,
  renderIcon,
  ...iconProps
}: WorkspaceIdentityProps) {
  const icon = <WorkspaceIcon {...iconProps} className="size-10 rounded-lg" />

  return (
    <div className="flex max-w-full min-w-0 flex-1 items-center gap-4">
      {renderIcon ? renderIcon(icon) : icon}
      <InlineInput
        aria-label="Workspace name"
        value={name}
        onValueChange={onNameChange}
        onValueCommit={onNameCommit}
        readOnly={!onNameChange}
        tabIndex={onNameChange ? undefined : -1}
        className={cn(
          'min-w-0 truncate text-3xl font-semibold md:text-3xl',
          !onNameChange && 'pointer-events-none'
        )}
      />
    </div>
  )
}
