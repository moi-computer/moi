import { z } from 'zod'

import { AGENT_THEMES, COLOR_THEMES, FONT_THEMES, RADIUS_THEMES } from '@/lib/themes'

function preset<T extends string>(presets: Record<T, unknown>) {
  return z.custom<T>(value => typeof value === 'string' && Object.hasOwn(presets, value))
}

export const workspaceThemeSchema = z.strictObject({
  font: preset(FONT_THEMES),
  color: preset(COLOR_THEMES),
  radius: preset(RADIUS_THEMES),
  agent: preset(AGENT_THEMES)
})
