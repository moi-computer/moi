// Import the vivid palette here as plain CSS. Putting it in the Tailwind entry
// causes the current plugin to drop color mixes for button text and hover states.
import '../vivid-surface.css'

import { useEffect } from 'react'
import type { CSSProperties } from 'react'

import {
  DEFAULT_WORKSPACE_THEME,
  FONT_THEMES,
  RADIUS_THEMES,
  THEME_COLOR_TOKENS,
  resolveThemeColorOverrides,
  resolveWorkspaceTheme
} from '@/lib/themes'
import type { ThemeColorToken } from '@/lib/themes'
import type { WorkspaceLayout } from '@/lib/types'

const WORKSPACE_FONT_PROPERTIES = [
  ['sans', '--sans'],
  ['mono', '--mono']
] as const
const WORKSPACE_COLOR_PROPERTIES = THEME_COLOR_TOKENS.map(
  token => [token, themeColorProperty(token)] as const
)
const WORKSPACE_RADIUS_PROPERTY = '--radius' as const
const WORKSPACE_COLOR_ALIASES = {
  '--vivid-background': 'var(--primary)',
  '--vivid-foreground': 'var(--primary-foreground)',
  '--secondary': 'var(--accent)',
  '--secondary-foreground': 'var(--accent-foreground)'
} as const
const WORKSPACE_THEME_PROPERTIES = [
  ...WORKSPACE_FONT_PROPERTIES.map(([, property]) => property),
  ...WORKSPACE_COLOR_PROPERTIES.map(([, property]) => property),
  ...(Object.keys(WORKSPACE_COLOR_ALIASES) as (keyof typeof WORKSPACE_COLOR_ALIASES)[]),
  WORKSPACE_RADIUS_PROPERTY
]

type WorkspaceThemeStyle = CSSProperties & {
  [property: `--${string}`]: string | undefined
}

function themeColorProperty(token: ThemeColorToken): `--${string}` {
  const name = token.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
  return `--${name}`
}

export function getWorkspaceThemeFontStyle(theme: WorkspaceLayout['theme']): WorkspaceThemeStyle {
  const style: WorkspaceThemeStyle = {}
  const resolved = resolveWorkspaceTheme(theme)

  const font =
    resolved.font === DEFAULT_WORKSPACE_THEME.font ? undefined : FONT_THEMES[resolved.font]

  for (const [token, property] of WORKSPACE_FONT_PROPERTIES) {
    style[property] = font?.[token]
  }
  return style
}

export function getWorkspaceThemeColorStyle(theme: WorkspaceLayout['theme']): WorkspaceThemeStyle {
  const style: WorkspaceThemeStyle = {}
  const colors = resolveThemeColorOverrides(theme)

  for (const [token, property] of WORKSPACE_COLOR_PROPERTIES) {
    style[property] = colors?.[token]
  }
  // CSS aliases resolve where declared; inherited root aliases keep the root colors.
  for (const [property, value] of Object.entries(WORKSPACE_COLOR_ALIASES)) {
    style[property as keyof typeof WORKSPACE_COLOR_ALIASES] = colors ? value : undefined
  }
  return style
}

export function getWorkspaceThemeRadiusStyle(theme: WorkspaceLayout['theme']): WorkspaceThemeStyle {
  const style: WorkspaceThemeStyle = {}
  const resolved = resolveWorkspaceTheme(theme)

  const radius =
    resolved.radius === DEFAULT_WORKSPACE_THEME.radius ? undefined : RADIUS_THEMES[resolved.radius]

  style[WORKSPACE_RADIUS_PROPERTY] = radius?.radius
  return style
}

export function getWorkspaceThemeStyle(theme: WorkspaceLayout['theme']): WorkspaceThemeStyle {
  return {
    ...getWorkspaceThemeFontStyle(theme),
    ...getWorkspaceThemeColorStyle(theme),
    ...getWorkspaceThemeRadiusStyle(theme)
  }
}

// Applies the active workspace theme to the document root so the workspace,
// sidebar, and body-level portals all resolve the same tokens.
export function useWorkspaceTheme(theme: WorkspaceLayout['theme']) {
  useEffect(() => {
    const element = document.documentElement
    const style = getWorkspaceThemeStyle(theme)

    for (const property of WORKSPACE_THEME_PROPERTIES) {
      const value = style[property]
      if (value) {
        element.style.setProperty(property, value)
      } else {
        element.style.removeProperty(property)
      }
    }

    return () => {
      for (const property of WORKSPACE_THEME_PROPERTIES) {
        element.style.removeProperty(property)
      }
    }
  }, [theme])
}
