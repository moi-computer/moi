import { useSyncExternalStore } from 'react'

import type { ClientAppConfig, StartupResponse } from '@/lib/types'

import { requestJson } from './http'

// Config from GET /api/startup: frozen for the server process lifetime,
// so it is fetched once before the app mounts (see init() in index.tsx) and
// read synchronously everywhere after that — no query, no loading states.
// Only a server restart can change it, and a restart is picked up on the next
// page load.

const DEFAULTS: ClientAppConfig = {
  environment: 'local',
  demo: false,
  demoInstallUrl: 'https://moi.computer'
}

let current: ClientAppConfig = DEFAULTS
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Failures keep the last known value (defaults on the very first fetch):
// non-demo is the safe presentation, and the server still enforces its gates.
export async function loadStartup(): Promise<StartupResponse | undefined> {
  try {
    const startup = await requestJson<StartupResponse>('/api/startup')
    if (!startup?.config) return undefined
    current = startup.config
    for (const listener of listeners) listener()
    return startup
  } catch {}
}

// Demo serves home at /demo: '/' belongs to whatever fronts the demo. A bare
// pathname, used as a route pattern and a navigation target; the config is
// frozen before mount, so this is safe in callbacks and render alike.
export function homePath(): string {
  return current.demo ? '/demo' : '/'
}

// For code outside React; the config is frozen before the app mounts.
export function getAppConfig(): ClientAppConfig {
  return current
}

export function useAppConfig(): ClientAppConfig {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current
  )
}
