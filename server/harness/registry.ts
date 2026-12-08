// HarnessType → Harness lookup. This is the single import surface for the
// rest of the server: web.ts/api/index.ts/etc. dispatch through harnessFor()
// instead of branching on workspace.type (documented exceptions: cli.ts
// provisioning and tests import harness internals directly).
//
// Built-in harnesses are fixed. ACP agents (`acp:<id>`) come from the agent
// list (./acp/agents.ts) and are built on first use.
import { acpAgentId, acpHarness, isAcpHarness } from '@/lib/harness-types'
import type { AcpHarnessType, BuiltinHarnessType, HarnessType, WorkspaceEntry } from '@/lib/types'

import { type AcpAgentEntry, findAcpAgent, listAcpAgents } from './acp/agents'
import { acpAgentHarness } from './acp/harness'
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

// Rebuilt when the entry changes, so an edited command applies to the next spawn.
const acpHarnesses = new Map<AcpHarnessType, { agent: AcpAgentEntry; harness: Harness }>()

function harnessForAgent(harness: AcpHarnessType, agent: AcpAgentEntry): Harness {
  const cached = acpHarnesses.get(harness)
  if (cached?.agent === agent) return cached.harness
  const built = acpAgentHarness(harness, agent)
  acpHarnesses.set(harness, { agent, harness: built })
  return built
}

// A workspace bound to an agent that left the list keeps its harness id, and
// reports why it cannot run.
function missingAgentHarness(harness: AcpHarnessType): Harness {
  return acpAgentHarness(harness, {
    id: acpAgentId(harness),
    name: acpAgentId(harness),
    command: acpAgentId(harness),
    args: []
  })
}

// An untyped registry entry is a Claude Code workspace (pre-typing legacy).
export function harnessFor(ws: Pick<WorkspaceEntry, 'harness'> | HarnessType | undefined): Harness {
  const harness = typeof ws === 'string' ? ws : ws?.harness
  if (isAcpHarness(harness)) {
    const agent = findAcpAgent(acpAgentId(harness))
    return agent ? harnessForAgent(harness, agent) : missingAgentHarness(harness)
  }
  return (harness && harness in builtins && builtins[harness]) || claudeCodeHarness
}

export function allHarnesses(): Harness[] {
  return [
    ...Object.values(builtins),
    ...listAcpAgents().map(agent => harnessForAgent(acpHarness(agent.id), agent))
  ]
}

// The UI facts for an ACP agent in the list.
export function acpAgentFor(harness: AcpHarnessType): AcpAgentEntry | undefined {
  return findAcpAgent(acpAgentId(harness))
}

// Is this string a harness moi can actually drive? (Validates the `harness`
// field on workspace registration.)
export function isHarnessType(value: unknown): value is HarnessType {
  if (typeof value !== 'string') return false
  if (isAcpHarness(value)) return Boolean(findAcpAgent(acpAgentId(value)))
  return value in builtins
}
