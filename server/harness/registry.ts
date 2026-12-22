// HarnessType → Harness lookup. This is the single import surface for the
// rest of the server: web.ts/api/index.ts/etc. dispatch through harnessFor()
// instead of branching on workspace.type (documented exceptions: cli.ts
// provisioning and tests import harness internals directly).
//
// Built-in harnesses are fixed. User-configured ACP harnesses (`acp:<id>`)
// come from the harness list (./acp/harnesses.ts) and are built on first use.
import {
  HARNESS_ORDER,
  acpHarnessId,
  acpHarness,
  isAcpHarness,
  type AcpHarnessType,
  type BuiltinHarnessType,
  type HarnessType
} from '@/lib/harnesses'
import type { WorkspaceEntry } from '@/lib/types'

import { type AcpHarnessConfig, findAcpHarness, listAcpHarnesses } from './acp/harnesses'
import { configuredAcpHarness, removedAcpHarness, retireAcpHarness } from './acp/harness'
import { claudeCodeHarness } from './claude-code'
import { codexHarness } from './codex'
import { hermesHarness } from './hermes'
import { openclawHarness } from './openclaw'
import type { Harness } from './types'

export type { Harness, HarnessCapabilities, SendMessageInput } from './types'

const builtins = {
  'claude-code': claudeCodeHarness,
  openclaw: openclawHarness,
  codex: codexHarness,
  hermes: hermesHarness
} satisfies Record<BuiltinHarnessType, Harness>

// Keyed by the entry's content: an edited entry gets a new harness, so its
// command applies to the next spawn, and other settings changes keep it. The
// old one is retired: its processes restart once idle, its cached models and
// availability go.
const acpHarnesses = new Map<AcpHarnessType, { key: string; harness: Harness }>()
// Removed harnesses that may still be finishing a turn (see allActiveSessions).
const retiring = new Set<AcpHarnessType>()

function harnessForConfig(config: AcpHarnessConfig): Harness {
  const harness = acpHarness(config.id)
  const key = JSON.stringify(config)
  retiring.delete(harness)
  const cached = acpHarnesses.get(harness)
  if (cached?.key === key) return cached.harness
  if (cached) retireAcpHarness(harness)
  const built = configuredAcpHarness(harness, config)
  acpHarnesses.set(harness, { key, harness: built })
  return built
}

// The entry left the list: running turns finish, then its processes stop.
function forgetRemoved(harness: AcpHarnessType): void {
  if (!acpHarnesses.delete(harness)) return
  retireAcpHarness(harness)
  retiring.add(harness)
}

// An untyped registry entry is a Claude Code workspace (pre-typing legacy).
export function harnessFor(ws: Pick<WorkspaceEntry, 'harness'> | HarnessType | undefined): Harness {
  const harness = typeof ws === 'string' ? ws : ws?.harness
  if (isAcpHarness(harness)) {
    const config = findAcpHarness(acpHarnessId(harness))
    if (config) return harnessForConfig(config)
    forgetRemoved(harness)
    return removedAcpHarness(harness)
  }
  return harness && Object.hasOwn(builtins, harness) ? builtins[harness] : claudeCodeHarness
}

export function allHarnesses(): Harness[] {
  const configs = listAcpHarnesses()
  const configured = new Set(configs.map(config => acpHarness(config.id)))
  for (const harness of acpHarnesses.keys()) {
    if (!configured.has(harness)) forgetRemoved(harness)
  }
  return [...Object.values(builtins), ...configs.map(harnessForConfig)]
}

// Running chats of every harness, including a removed one still finishing a
// turn, so status and update checks see that turn until it ends.
export function allActiveSessions(): ReturnType<Harness['activeSessions']> {
  const sessions = allHarnesses().flatMap(harness => harness.activeSessions())
  for (const harness of retiring) {
    const running = removedAcpHarness(harness).activeSessions()
    if (running.length) sessions.push(...running)
    else retiring.delete(harness)
  }
  return sessions
}

// List built-ins first, then configured IDs, without starting or retiring harnesses.
export function registeredHarnessIds(): HarnessType[] {
  return [...HARNESS_ORDER, ...listAcpHarnesses().map(config => acpHarness(config.id))]
}

export function isRegisteredHarness(value: unknown): value is HarnessType {
  if (typeof value !== 'string') return false
  if (isAcpHarness(value)) return Boolean(findAcpHarness(acpHarnessId(value)))
  return Object.hasOwn(builtins, value)
}
