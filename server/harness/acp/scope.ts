// What ACP state belongs to: one harness in one workspace. Several ACP
// harnesses can drive the same workspace over time (a switch, a reinstall),
// so processes, sessions, model catalogs and stored chat data are kept per
// harness, never shared by workspace path alone.
import type { HarnessType } from '@/lib/harnesses'

export type AcpScope = { harness: HarnessType; workspacePath: string }

// Key for in-memory maps.
export function scopeKey({ harness, workspacePath }: AcpScope): string {
  return `${harness}\0${workspacePath}`
}

// Key for the stores in the data dir (archived chats, run durations). Those
// were keyed by workspace path while Hermes was the only ACP harness, so
// Hermes keeps that key and its saved entries stay readable.
export function storeKey({ harness, workspacePath }: AcpScope): string {
  return harness === 'hermes' ? workspacePath : `${harness} ${workspacePath}`
}
