// Model state (catalog + the backend's own default) per ACP harness and
// workspace. The state only ever arrives inline on `session/new`, so there is
// no standalone list RPC to poll: creating a session just to read models
// leaves a zero-history row in the agent's store (Hermes lists them as blank
// entries in `hermes sessions list`). The cache lets every real chat start
// keep the picker fresh for free, and a provider fingerprint (Hermes: config
// file mtimes) invalidates it when the default changes outside moi.
import type { AcpModelState } from './wire'
import type { HarnessType } from '@/lib/harnesses'

import { type AcpScope, scopeKey } from './scope'

type Entry = {
  state: Promise<AcpModelState | undefined>
  // Opaque provider-supplied version of the inputs that shape the state. A
  // lookup with a different fingerprint is a miss; `undefined` on either side
  // matches anything, for backends with no external source to track.
  fingerprint?: string
}

const entries = new Map<string, Entry>()

export function peekAcpModelState(
  scope: AcpScope,
  fingerprint?: string
): Promise<AcpModelState | undefined> | undefined {
  const entry = entries.get(scopeKey(scope))
  if (!entry) return undefined
  if (
    fingerprint !== undefined &&
    entry.fingerprint !== undefined &&
    entry.fingerprint !== fingerprint
  )
    return undefined
  return entry.state
}

export function storeAcpModelState(
  scope: AcpScope,
  state: Promise<AcpModelState | undefined>,
  fingerprint?: string
): void {
  entries.set(scopeKey(scope), { state, fingerprint })
}

// Seed from a `session/new` moi made anyway. Empty catalogs are skipped so a
// degraded response cannot shadow a good one.
export function cacheAcpModelState(
  scope: AcpScope,
  models: AcpModelState | null | undefined,
  fingerprint?: string
): void {
  if (models?.availableModels?.length) {
    storeAcpModelState(scope, Promise.resolve(models), fingerprint)
  }
}

export function clearAcpModelCache(scope: AcpScope): void {
  entries.delete(scopeKey(scope))
}

// Every workspace's catalog for a harness that changed: a new version can
// offer different models.
export function clearAcpModelCaches(harness: HarnessType): void {
  const prefix = scopeKey({ harness, workspacePath: '' })
  for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key)
}
