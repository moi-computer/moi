// ACP agents moi drives through the generic adapter, keyed by id. A workspace
// bound to one stores the harness `acp:<id>`.
//
// The list is `acp-agents.json` in the data dir, owned by the user. An entry
// either gives a command, or names an agent in the public ACP registry
// (./registry-agents.ts), whose fields it may override:
//
//   {
//     "agents": [
//       { "id": "towa", "name": "towa", "command": "towa", "args": ["serve"] },
//       { "registry": "gemini" }
//     ]
//   }
//
// Any agent that follows the ACP spec works from an entry alone. Agents that
// need protocol workarounds get a provider folder instead (see ../hermes).
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { DATA_DIR } from '../../data-dir'
import {
  type RegistryAgent,
  type RegistryLaunch,
  registryAgents,
  registryLaunch
} from './registry-agents'

export type AcpAgentEntry = {
  id: string
  name: string
  description?: string
  // Image URL shown in the agent picker.
  icon?: string
  // Executable name (looked up on the login-shell PATH) or absolute path.
  command: string
  args: string[]
  env?: Record<string, string>
  // ACP auth method id to select after initialize (`authMethods` in the
  // agent's initialize response), e.g. "gemini-api-key".
  auth?: string
  // Set for a registry binary: `command` is inside an archive fetched on first start.
  download?: RegistryLaunch['download']
}

// An entry as written in the file, before registry references are resolved.
type ListedAgent = Partial<Omit<AcpAgentEntry, 'download'>> & { registry?: string }

const AGENT_ID = /^[a-z0-9][a-z0-9._-]*$/

let agentsPath = join(DATA_DIR, 'acp-agents.json')
let fileCache: { mtimeMs: number; listed: ListedAgent[] } | null = null
let resolved: { listed: ListedAgent[]; registry: RegistryAgent[]; agents: AcpAgentEntry[] } | null =
  null

// Test seam.
export function setAcpAgentsPath(path: string): void {
  agentsPath = path
  fileCache = null
  resolved = null
}

export function acpAgentsPath(): string {
  return agentsPath
}

// Re-read when the file or the registry cache changes, so edits apply without
// a restart. A missing file is an empty list.
export function listAcpAgents(): AcpAgentEntry[] {
  const listed = listedAgents()
  const registry = listed.some(agent => agent.registry) ? registryAgents() : []
  if (resolved?.listed !== listed || resolved.registry !== registry) {
    resolved = { listed, registry, agents: resolveAgents(listed, registry) }
  }
  return resolved.agents
}

export function findAcpAgent(id: string): AcpAgentEntry | undefined {
  return listAcpAgents().find(agent => agent.id === id)
}

function listedAgents(): ListedAgent[] {
  let mtimeMs: number
  try {
    mtimeMs = statSync(agentsPath).mtimeMs
  } catch {
    fileCache = null
    return []
  }
  if (fileCache?.mtimeMs !== mtimeMs) {
    fileCache = { mtimeMs, listed: parseAcpAgents(readFileSync(agentsPath, 'utf8'), agentsPath) }
  }
  return fileCache.listed
}

function resolveAgents(listed: ListedAgent[], registry: RegistryAgent[]): AcpAgentEntry[] {
  const agents: AcpAgentEntry[] = []
  for (const entry of listed) {
    const agent = entry.registry
      ? resolveRegistryEntry(entry, registry)
      : resolveCommandEntry(entry)
    if (agent && !agents.some(a => a.id === agent.id)) agents.push(agent)
  }
  return agents
}

function resolveCommandEntry(entry: ListedAgent): AcpAgentEntry | null {
  if (!entry.id || !entry.command) return null
  return {
    id: entry.id,
    name: entry.name ?? entry.id,
    command: entry.command,
    args: entry.args ?? [],
    ...(entry.description && { description: entry.description }),
    ...(entry.icon && { icon: entry.icon }),
    ...(entry.env && { env: entry.env }),
    ...(entry.auth && { auth: entry.auth })
  }
}

// Fields set on the entry win over the registry's. An agent missing from the
// registry cache is left out until the cache has it (it is fetched in the
// background on first use).
function resolveRegistryEntry(entry: ListedAgent, registry: RegistryAgent[]): AcpAgentEntry | null {
  const agent = registry.find(a => a.id === entry.registry)
  const launch = agent && registryLaunch(agent)
  if (!agent || !launch) {
    if (registry.length) {
      console.warn(
        `${agentsPath}: registry agent "${entry.registry}" ${agent ? 'has no launchable build for this platform' : 'is not in the ACP registry'}`
      )
    }
    return null
  }
  const env = launch.env || entry.env ? { ...launch.env, ...entry.env } : undefined
  const id = entry.id ?? agent.id
  if (!AGENT_ID.test(id)) {
    console.warn(`${agentsPath}: registry agent "${agent.id}" needs an "id" to use in moi`)
    return null
  }
  return {
    id,
    name: entry.name ?? agent.name,
    command: entry.command ?? launch.command,
    args: entry.args ?? launch.args,
    ...((entry.description ?? agent.description) && {
      description: entry.description ?? agent.description
    }),
    ...((entry.icon ?? agent.icon) && { icon: entry.icon ?? agent.icon }),
    ...(env && { env }),
    ...(entry.auth && { auth: entry.auth }),
    ...(!entry.command && launch.download && { download: launch.download })
  }
}

// Invalid entries are dropped with a warning naming the problem, so one bad
// entry does not hide the others.
export function parseAcpAgents(text: string, source: string): ListedAgent[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    console.warn(`${source}: not valid JSON: ${err instanceof Error ? err.message : err}`)
    return []
  }
  const list = (raw as { agents?: unknown })?.agents
  if (!Array.isArray(list)) {
    console.warn(`${source}: expected { "agents": [...] }`)
    return []
  }
  const seen = new Set<string>()
  const agents: ListedAgent[] = []
  list.forEach((item, index) => {
    const problem = entryProblem(item)
    if (problem) {
      console.warn(`${source}: agents[${index}] ${problem}`)
      return
    }
    const entry = item as ListedAgent
    const id = entry.id ?? entry.registry!
    if (seen.has(id)) {
      console.warn(`${source}: agents[${index}] repeats id "${id}"`)
      return
    }
    seen.add(id)
    agents.push(entry)
  })
  return agents
}

function entryProblem(item: unknown): string | null {
  if (!item || typeof item !== 'object') return 'is not an object'
  const entry = item as Record<string, unknown>
  if (entry.registry !== undefined && (typeof entry.registry !== 'string' || !entry.registry))
    return '"registry" must be an agent id from the ACP registry'
  if (entry.registry === undefined) {
    if (typeof entry.id !== 'string') return 'needs an "id"'
    if (typeof entry.command !== 'string' || !entry.command)
      return 'needs a "command", or a "registry" agent id'
  }
  if (entry.id !== undefined && (typeof entry.id !== 'string' || !AGENT_ID.test(entry.id)))
    return 'needs an "id" of lowercase letters, digits, ".", "_" or "-"'
  if (entry.command !== undefined && (typeof entry.command !== 'string' || !entry.command))
    return '"command" must be a string'
  if (entry.name !== undefined && typeof entry.name !== 'string') return '"name" must be a string'
  if (entry.description !== undefined && typeof entry.description !== 'string')
    return '"description" must be a string'
  if (entry.icon !== undefined && typeof entry.icon !== 'string') return '"icon" must be a string'
  if (entry.auth !== undefined && (typeof entry.auth !== 'string' || !entry.auth))
    return '"auth" must be an auth method id'
  if (
    entry.args !== undefined &&
    !(Array.isArray(entry.args) && entry.args.every(a => typeof a === 'string'))
  )
    return '"args" must be a list of strings'
  if (
    entry.env !== undefined &&
    !(
      entry.env &&
      typeof entry.env === 'object' &&
      Object.values(entry.env).every(v => typeof v === 'string')
    )
  )
    return '"env" must map names to strings'
  return null
}
