import { createElement } from 'react'
import { IconDots } from '@tabler/icons-react'

import { harnessIcon } from '@/client/lib/harness-presentation'
import { resolveIdentityIcon } from '@/client/lib/identity-icon-registry'
import { cn } from '@/client/lib/cn'
import { DEFAULT_PRIMARY_COLOR, deriveThemeColors, resolveThemeColorOverrides } from '@/lib/themes'
import type { WorkspaceIcon as WorkspaceIconValue, WorkspaceLayout } from '@/lib/types'

type WorkspaceIconProps = {
  className?: string
  icon?: WorkspaceIconValue | { type: 'glyph'; value: 'dots'; background?: 'theme' }
  // Image shown when the workspace has no icon of its own: its harness logo.
  fallbackIcon?: string
  workspaceTheme?: WorkspaceLayout['theme']
}

function renderIconContent(
  icon: WorkspaceIconProps['icon'],
  themed: boolean,
  fallbackIcon: string
) {
  switch (icon?.type) {
    case 'emoji':
      return (
        <span
          aria-hidden="true"
          className={cn(
            'flex size-full translate-y-[2cqi] items-center justify-center font-[Apple_Color_Emoji,Segoe_UI_Emoji,Noto_Color_Emoji,sans-serif] leading-none',
            themed ? 'text-[60cqi]' : 'text-[85cqi]'
          )}
        >
          {icon.value}
        </span>
      )
    case 'upload':
      return <img src={icon.value} alt="" className="size-full" />
    case 'glyph': {
      const Glyph = icon.value === 'dots' ? IconDots : resolveIdentityIcon(icon.value)
      if (Glyph) {
        return createElement(Glyph, {
          'aria-hidden': true,
          stroke: 1.75,
          className: themed ? 'size-[70%]' : 'size-[95%] text-foreground'
        })
      }
      // Fall through to the default provider icon.
    }
    default:
      return <img src={fallbackIcon} alt="" className="size-[95%]" />
  }
}

export function workspaceIconColors(
  icon: WorkspaceIconProps['icon'],
  theme: WorkspaceLayout['theme']
) {
  if (icon?.type !== 'upload' && icon?.background === 'theme') {
    return resolveThemeColorOverrides(theme) ?? deriveThemeColors(DEFAULT_PRIMARY_COLOR)
  }
}

export function WorkspaceIcon({
  className,
  icon,
  fallbackIcon = harnessIcon('claude-code'),
  workspaceTheme
}: WorkspaceIconProps) {
  const colors = workspaceIconColors(icon, workspaceTheme)
  const themed = !!colors

  return (
    <span
      className={cn(
        '@container inline-flex shrink-0 items-center justify-center overflow-hidden',
        themed && 'shadow-[inset_0_0_1rem_rgba(255,255,255,0.3)]',
        className
      )}
      style={
        colors ? { backgroundColor: colors.primary, color: colors.primaryForeground } : undefined
      }
    >
      {renderIconContent(icon, themed, fallbackIcon)}
    </span>
  )
}
