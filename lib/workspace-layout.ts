import { createDefaultWidgetGrid, isDefaultWidget } from './default-widgets'
import type { WorkspaceLayout, WorkspaceTabsState } from './types'
import { isWorkspaceTabId } from './workspace-tabs'

export const HOME_THUMBNAIL_LIMIT = 3

export function homeWidgetThumbnails<T>(
  grid: WorkspaceLayout['widgetGrid'],
  widgets: ReadonlyMap<string, T>
): T[] {
  const ordered = [...grid].sort((a, b) => a.y - b.y || a.x - b.x)
  const slots = new Map<string, T>()
  for (const { i } of ordered) {
    const widget = widgets.get(i)
    if (widget === undefined || isDefaultWidget(i)) continue
    slots.set(i, widget)
    if (slots.size === HOME_THUMBNAIL_LIMIT) break
  }
  return [...slots.values()]
}

export function normalizeOpenTabs(value: unknown): WorkspaceTabsState['open'] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(tab => isWorkspaceTabId(tab) && tab !== 'overview'))]
}

export function createDefaultWorkspaceLayout(): WorkspaceLayout {
  return {
    version: 2,
    widgetGrid: createDefaultWidgetGrid()
  }
}
