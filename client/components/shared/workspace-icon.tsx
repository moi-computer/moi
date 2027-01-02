import { createElement } from 'react'
import { IconDots } from '@tabler/icons-react'

import { resolveIdentityIcon } from '@/client/lib/identity-icon-registry'
import { cn } from '@/client/lib/cn'
import { resolveThemeColorOverrides } from '@/lib/themes'
import type { WorkspaceIcon as WorkspaceIconValue, WorkspaceLayout } from '@/lib/types'

type WorkspaceIconProps = {
  className?: string
  icon?: WorkspaceIconValue | { type: 'glyph'; value: 'dots'; background?: 'theme' }
  fallbackIconUrl?: string
  workspaceTheme?: WorkspaceLayout['theme']
}

const DEFAULT_ICON = { type: 'glyph', value: 'cube', background: 'theme' } as const
const DEFAULT_ICON_COLORS = {
  primary: 'var(--default-primary)',
  primaryForeground: 'var(--default-primary-foreground)'
}

export function WorkspaceIcon({
  icon,
  fallbackIconUrl,
  workspaceTheme,
  className
}: WorkspaceIconProps) {
  const tile = cn('inline-flex shrink-0 items-center justify-center overflow-hidden', className)
  if (icon?.type === 'upload' || (!icon && fallbackIconUrl)) {
    return (
      <span className={tile}>
        <img
          src={icon?.value ?? fallbackIconUrl}
          alt=""
          className={icon ? 'size-full' : 'size-[95%]'}
        />
      </span>
    )
  }

  const { type, value, background } = icon ?? DEFAULT_ICON
  const colors =
    background === 'theme'
      ? (resolveThemeColorOverrides(workspaceTheme?.color) ?? DEFAULT_ICON_COLORS)
      : undefined
  const Glyph = type === 'glyph' && (value === 'dots' ? IconDots : resolveIdentityIcon(value))
  const size = colors ? 17 : 23
  const inset = (24 - size) / 2

  return (
    <span
      className={cn(
        tile,
        colors &&
          'relative after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_0_1rem_rgba(255,255,255,0.3)]'
      )}
    >
      <svg
        aria-hidden="true"
        className="size-full text-foreground"
        width="48"
        height="48"
        viewBox="0 0 24 24"
      >
        {colors && <rect width="24" height="24" rx="5" fill={colors.primary} />}
        {Glyph &&
          createElement(Glyph, {
            x: inset,
            y: inset,
            size,
            stroke: 1.75,
            color: colors?.primaryForeground
          })}
        {type === 'emoji' && (
          <text
            x="12"
            y="12.5"
            dominantBaseline="central"
            textAnchor="middle"
            fontSize={colors ? 15 : 20}
            fontFamily="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif"
          >
            {value}
          </text>
        )}
      </svg>
    </span>
  )
}
