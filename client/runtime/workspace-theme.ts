import { useEffect, type CSSProperties } from 'react'

import {
  DEFAULT_WORKSPACE_THEME,
  FONT_THEMES,
  RADIUS_THEMES,
  resolveThemeColorOverrides,
  resolveWorkspaceTheme
} from '@/lib/themes'
import type { ColorTheme, RadiusTheme, WorkspaceTheme } from '@/lib/types'

type WorkspaceThemeStyle = CSSProperties & {
  [property: `--${string}`]: string | undefined
}

type WorkspaceThemeProps = {
  'data-themed'?: boolean
  style: WorkspaceThemeStyle
}

export function getWorkspaceColorProps(color?: ColorTheme): WorkspaceThemeProps {
  if (color === undefined) return { style: {} }
  const colors = resolveThemeColorOverrides(color)
  if (!colors) return { 'data-themed': false, style: {} }
  return {
    'data-themed': true,
    style: {
      '--primary': colors.primary,
      '--primary-foreground': colors.primaryForeground
    }
  }
}

export function getWorkspaceRadiusStyle(radius: RadiusTheme): WorkspaceThemeStyle {
  return { '--radius': RADIUS_THEMES[radius].radius }
}

export function getWorkspaceThemeProps(theme?: WorkspaceTheme): WorkspaceThemeProps {
  const { font, radius } = resolveWorkspaceTheme(theme)
  const colors = getWorkspaceColorProps(theme?.color)
  const fonts = font === DEFAULT_WORKSPACE_THEME.font ? undefined : FONT_THEMES[font]
  return {
    ...colors,
    style: {
      ...colors.style,
      '--sans': fonts?.sans,
      '--mono': fonts?.mono,
      ...(radius !== DEFAULT_WORKSPACE_THEME.radius && getWorkspaceRadiusStyle(radius))
    }
  }
}

// Portals and the sidebar inherit the active workspace from the document root.
export function useWorkspaceTheme(theme?: WorkspaceTheme) {
  useEffect(() => {
    const root = document.documentElement
    const { 'data-themed': themed, style } = getWorkspaceThemeProps(theme)
    if (themed !== undefined) root.dataset.themed = String(themed)
    for (const [property, value] of Object.entries(style)) {
      if (value) root.style.setProperty(property, value)
    }

    return () => {
      delete root.dataset.themed
      for (const property of Object.keys(style)) root.style.removeProperty(property)
    }
  }, [theme])
}
