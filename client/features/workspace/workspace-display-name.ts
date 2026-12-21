import type { WorkspaceSuggestion, WorkspaceEntry } from '@/lib/types'

type WorkspaceDisplaySource = WorkspaceEntry | WorkspaceSuggestion

export function workspaceDisplayName(workspace: WorkspaceDisplaySource): string {
  if ('harnesses' in workspace) return workspace.path.split('/').pop() || workspace.path
  if (workspace.name) return workspace.name
  if (workspace.remote) return workspace.id
  if (workspace.harness === 'openclaw') return workspace.agentId ?? 'OpenClaw agent'
  if (workspace.harness === 'hermes') return workspace.agentId ?? 'Hermes agent'
  return workspace.path.split('/').pop() || workspace.path
}
