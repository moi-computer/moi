// Outside `workspaceKeys.all` on purpose: trash changes without any
// per-workspace query needing a refetch.
export const trashedWorkspacesKey = ['trashed-workspaces'] as const

export const workspaceKeys = {
  all: ['workspaces'] as const,
  suggestions: ['workspaces', 'suggestions'] as const,
  layout: (id: string) => ['workspaces', 'layout', id] as const,
  verifiedRemoteAccess: (id: string) => ['workspaces', 'verified-remote-access', id] as const,
  widgets: (id: string) => ['workspaces', 'widgets', id] as const,
  appletThumbnails: (id: string) => ['workspaces', 'applet-thumbnails', id] as const,
  views: (id: string, apiBase?: string) =>
    ['workspaces', 'views', id, ...(apiBase ? [apiBase] : [])] as const,
  sessions: (id: string) => ['workspaces', 'sessions', id] as const,
  events: (id: string, sessionId: string) => ['workspaces', 'events', id, sessionId] as const,
  // Per-user chat state (`GET /api/workspaces/:id/state`).
  state: (id: string) => ['workspaces', 'state', id] as const,
  mcp: (id: string) => ['workspaces', 'mcp', id] as const,
  harness: (id: string) => ['workspaces', 'harness', id] as const,
  skills: (id: string) => ['workspaces', 'skills', id] as const,
  env: (id: string) => ['workspaces', 'env', id] as const
}
