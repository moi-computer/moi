import { z } from 'zod'

import { isWorkspaceIcon } from '@/lib/workspace-icon'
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

export const presentationSchema = z.strictObject({
  name: z.string().min(1),
  icon: z.custom(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional()
})

export type WorkspacePresentation = z.infer<typeof presentationSchema>

export const remotePresentationSchema = presentationSchema.extend({
  remote: z.strictObject({ user_id: z.string(), workspace_id: z.string() })
})
