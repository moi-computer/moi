import { describe, expect, test } from 'bun:test'
import colors from 'tailwindcss/colors'

import {
  COLOR_THEMES,
  DEFAULT_WORKSPACE_THEME,
  FONT_THEMES,
  RADIUS_THEMES,
  type ColorTheme,
  type FontTheme,
  type RadiusTheme
} from '@/lib/themes'

import { getWorkspaceColorProps, getWorkspaceThemeProps } from './workspace-theme'

describe('workspace theme props', () => {
  test('inherits stylesheet defaults without activating a color scope', () => {
    const props = getWorkspaceThemeProps(undefined)
    expect(props['data-themed']).toBeUndefined()
    expect(Object.values(props.style).every(value => value === undefined)).toBe(true)
  })

  test('inherits omitted colors and resets explicit Default colors', () => {
    expect(getWorkspaceColorProps()).toEqual({ style: {} })
    expect(getWorkspaceColorProps('default')).toEqual({ 'data-themed': false, style: {} })
    expect(getWorkspaceThemeProps(DEFAULT_WORKSPACE_THEME)['data-themed']).toBe(false)
  })

  test('falls back to the default theme for invalid saved presets', () => {
    const props = getWorkspaceThemeProps({
      ...DEFAULT_WORKSPACE_THEME,
      color: 'missing' as ColorTheme,
      font: 'missing' as FontTheme,
      radius: 'missing' as RadiusTheme
    })
    expect(props).toEqual(getWorkspaceThemeProps(DEFAULT_WORKSPACE_THEME))
  })

  test('scopes the swatch without overriding values derived by CSS', () => {
    const theme = {
      font: 'blobby',
      color: 'paper',
      radius: 'squishy',
      agent: 'boxy'
    } as const
    const swatch = {
      '--primary': COLOR_THEMES.paper.primary,
      '--primary-foreground': colors.white
    }
    expect(getWorkspaceColorProps(theme.color)).toEqual({
      'data-themed': true,
      style: swatch
    })
    expect(getWorkspaceThemeProps(theme)).toEqual({
      'data-themed': true,
      style: {
        ...swatch,
        '--sans': FONT_THEMES.blobby.sans,
        '--mono': FONT_THEMES.blobby.mono,
        '--radius': RADIUS_THEMES.squishy.radius
      }
    })
  })
})
