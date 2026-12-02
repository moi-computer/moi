import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeCacheFile } from './cache'

import { sameRemoteWorkspace, type RemoteWorkspaceTarget } from '@/lib/workspace-config'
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

export const remotePresentationSchema = z.strictObject({
  remote: z.strictObject({ user_id: z.string(), workspace_id: z.string() }),
  name: z.string().min(1),
  icon: z.custom(isWorkspaceIcon).optional(),
  theme: workspaceThemeSchema.optional()
})

const filename = 'remote-presentation.json'

export async function readRemotePresentation(path: string, target: RemoteWorkspaceTarget) {
  const file = Bun.file(join(path, '.moi', '.cache', filename))
  const result = remotePresentationSchema.safeParse(await file.json().catch(() => undefined))
  if (!result.success || !sameRemoteWorkspace(result.data.remote, target)) return
  const { name, icon, theme } = result.data
  return { name, icon, theme }
}

export async function saveRemotePresentation(
  path: string,
  data: z.infer<typeof remotePresentationSchema>
) {
  const dir = join(path, '.moi', '.cache')
  // A late response should never recreate a removed reference folder.
  await mkdir(dir).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  await writeCacheFile(dir, filename, JSON.stringify(data))
}
