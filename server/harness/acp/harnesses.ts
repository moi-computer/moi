// User-configured harnesses: ACP agents moi drives through the generic
// adapter, keyed by id. A workspace bound to one stores the harness `acp:<id>`.
//
// The list is the `harnesses` key of settings.json in the data dir.
// `moi harnesses` adds and removes entries, downloading registry agents as it
// adds them (./registry-agents.ts). The server only reads the list: it never
// fetches the registry or downloads an agent. Environment variables entered in
// `moi harnesses add` live in the secret store, not here.
//
// Any agent that follows the ACP spec works from an entry alone. Agents that
// need protocol workarounds get a provider folder instead (see ../hermes).
import { statSync } from 'node:fs'

import { z } from 'zod'

import { appSettingsPath, getAcpHarnessList, updateAcpHarnessList } from '../../app-settings'

const HARNESS_ID = /^[a-z0-9][a-z0-9._-]*$/

const harnessConfigSchema = z
  .object({
    id: z.string().regex(HARNESS_ID, 'use lowercase letters, digits, ".", "_" or "-"'),
    name: z.string().optional(),
    // Image URL shown in the agent picker.
    icon: z.string().optional(),
    // Executable name (looked up on the login-shell PATH) or absolute path.
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
    // ACP auth method id to select after initialize (`authMethods` in the
    // agent's initialize response), e.g. "gemini-api-key".
    auth: z.string().min(1).optional(),
    // Set when the harness was added from the ACP registry.
    registry: z.object({ id: z.string(), version: z.string() }).optional()
  })
  .transform(entry => ({ ...entry, name: entry.name ?? entry.id }))

export type AcpHarnessConfig = z.output<typeof harnessConfigSchema>

// Keyed on the inode too: settings are written by replacing the file, and two
// writes can share a modification time.
let cache: { key: string; harnesses: AcpHarnessConfig[] } | null = null

// Re-read when settings.json changes, so `moi harnesses` edits apply without a
// restart. A missing or unreadable file is an empty list: on a managed machine
// the agent's OS user may not read it. Synchronous because harness lookups are.
export function listAcpHarnesses(): AcpHarnessConfig[] {
  const path = appSettingsPath()
  try {
    const { ino, mtimeMs } = statSync(path)
    const key = `${path}:${ino}:${mtimeMs}`
    if (cache?.key !== key) {
      cache = { key, harnesses: parseAcpHarnesses(getAcpHarnessList(), path) }
    }
    return cache.harnesses
  } catch {
    cache = null
    return []
  }
}

export function findAcpHarness(id: string): AcpHarnessConfig | undefined {
  return listAcpHarnesses().find(config => config.id === id)
}

export function isAcpHarnessId(id: string): boolean {
  return HARNESS_ID.test(id)
}

export function addAcpHarness(config: AcpHarnessConfig): void {
  updateAcpHarnessList(list => {
    if (parseAcpHarnesses(list, appSettingsPath()).some(c => c.id === config.id)) {
      throw new Error(`A harness with id "${config.id}" already exists`)
    }
    return [...list, config]
  })
}

// Same id, so workspaces bound to the harness keep working.
export function updateAcpHarness(id: string, patch: Partial<Omit<AcpHarnessConfig, 'id'>>): void {
  updateAcpHarnessList(list =>
    list.map(item =>
      (item as { id?: unknown } | null)?.id === id ? { ...(item as object), ...patch } : item
    )
  )
}

// Entries this file cannot parse are left in place for the user to fix.
export function removeAcpHarness(id: string): void {
  updateAcpHarnessList(list => list.filter(item => (item as { id?: unknown } | null)?.id !== id))
}

// Invalid entries are dropped with a warning naming the problem, so one bad
// entry does not hide the others.
export function parseAcpHarnesses(list: unknown[], source: string): AcpHarnessConfig[] {
  const configs: AcpHarnessConfig[] = []
  list.forEach((item, index) => {
    const parsed = harnessConfigSchema.safeParse(item)
    if (!parsed.success) {
      console.warn(`${source}: harnesses[${index}] ${z.prettifyError(parsed.error)}`)
    } else if (configs.some(config => config.id === parsed.data.id)) {
      console.warn(`${source}: harnesses[${index}] repeats id "${parsed.data.id}"`)
    } else {
      configs.push(parsed.data)
    }
  })
  return configs
}
