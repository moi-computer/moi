import type { ChatSettings } from '@/lib/types'
import { updateWorkspaceState, type WorkspaceRef } from './index'

// null clears a setting, undefined leaves it unchanged.
export type ChatSettingsPatch = { [K in keyof ChatSettings]?: ChatSettings[K] | null }

export function saveChatSettings(ws: WorkspaceRef, patch: ChatSettingsPatch) {
  return updateWorkspaceState(ws, state => {
    const settings = (state.chatSettings ??= {})
    for (const key of ['model', 'effort', 'speedMode'] as const) {
      const value = patch[key]
      if (value === null) delete settings[key]
      else if (value !== undefined) Object.assign(settings, { [key]: value })
    }
  })
}
