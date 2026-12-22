// Only Hermes profiles and OpenClaw agents own their directories.
import { resolve } from 'node:path'

import {
  BUILTIN_HARNESS_LABEL,
  acpHarnessId,
  isAcpHarness,
  type HarnessType
} from '@/lib/harnesses'

import { findAcpHarness } from './acp/harnesses'
import { type HermesProfile, discoverHermesProfiles } from './hermes/discovery'
import { type OpenClawAgent, discoverOpenClawAgents } from './openclaw/discovery'

export function harnessLabel(harness: HarnessType): string {
  if (isAcpHarness(harness))
    return findAcpHarness(acpHarnessId(harness))?.name ?? acpHarnessId(harness)
  return BUILTIN_HARNESS_LABEL[harness]
}

// The provider binding a registry entry carries for agent-owned workspaces
// (OpenClaw agents, Hermes profiles). Mirrors the fields registerWorkspace
// stores; plain directory harnesses have none.
export type DetectedAgent = {
  agentId: string
  name?: string
  isDefault: boolean
  lastRunAt?: string
}

type WorkspaceOwner = {
  harness: 'hermes' | 'openclaw'
  agent: DetectedAgent
  // What gave it away, as a noun phrase for the CLI's "Detected …" line.
  reason: string
}

// Tests supply fakes for the gateway and filesystem.
export type DetectionSources = {
  hermesProfiles: () => Promise<HermesProfile[]>
  openclawAgents: () => Promise<OpenClawAgent[]>
}

const defaultSources: DetectionSources = {
  hermesProfiles: discoverHermesProfiles,
  openclawAgents: discoverOpenClawAgents
}

// A provider being unreachable (gateway down, SDK throwing) is a miss, not a
// failure — detection falls through to the next candidate.
async function safely<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn()
  } catch {
    return fallback
  }
}

function detectionForProfile(profile: HermesProfile): WorkspaceOwner {
  return {
    harness: 'hermes',
    agent: {
      agentId: profile.agentId,
      ...(profile.name ? { name: profile.name } : {}),
      isDefault: profile.isDefault
    },
    reason: `a Hermes profile workspace (${profile.agentId})`
  }
}

function detectionForAgent(agent: OpenClawAgent): WorkspaceOwner {
  return {
    harness: 'openclaw',
    agent: {
      agentId: agent.agentId,
      ...(agent.name ? { name: agent.name } : {}),
      isDefault: agent.isDefault,
      ...(agent.lastRunAt ? { lastRunAt: agent.lastRunAt } : {})
    },
    reason: `an OpenClaw agent workspace (${agent.agentId}${agent.name ? ', ' + agent.name : ''})`
  }
}

export async function detectWorkspaceOwner(
  workspacePath: string,
  sources: Partial<DetectionSources> = {}
): Promise<WorkspaceOwner | null> {
  const src = { ...defaultSources, ...sources }
  const path = resolve(workspacePath)

  const profile = (await safely(src.hermesProfiles, [])).find(p => p.path === path)
  if (profile) return detectionForProfile(profile)

  const agent = (await safely(src.openclawAgents, [])).find(a => a.path === path)
  return agent ? detectionForAgent(agent) : null
}

// The agent/profile bound to a path for an explicitly chosen harness, so an
// overridden `moi init` still registers the provider metadata auto-detection
// would have found. Null for the directory-only harnesses, and for a provider
// that cannot confirm the path (gateway down, profile removed).
export async function agentBindingFor(
  harness: HarnessType,
  workspacePath: string,
  sources: Partial<DetectionSources> = {}
): Promise<DetectedAgent | null> {
  const src = { ...defaultSources, ...sources }
  const path = resolve(workspacePath)

  if (harness === 'hermes') {
    const profile = (await safely(src.hermesProfiles, [])).find(p => p.path === path)
    return profile ? detectionForProfile(profile).agent : null
  }
  if (harness === 'openclaw') {
    const agent = (await safely(src.openclawAgents, [])).find(a => a.path === path)
    return agent ? detectionForAgent(agent).agent : null
  }
  return null
}
