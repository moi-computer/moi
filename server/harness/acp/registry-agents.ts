// The public ACP registry (https://agentclientprotocol.com/registry). An entry
// in the agent list can name a registry agent instead of a command:
//
//   { "agents": [{ "registry": "gemini" }] }
//
// moi then launches it the way the registry says: through npx or uvx, or from
// the platform's binary archive, downloaded into the data dir on first start.
// The registry is cached in the data dir and refreshed in the background once
// a day, so a lookup never waits on the network.
import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'

import { DATA_DIR } from '../../data-dir'
import { debug } from '../../debug'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

type Launch = { args?: string[]; env?: Record<string, string> }
type BinaryTarget = Launch & { archive: string; sha256?: string; cmd: string }
type PackageTarget = Launch & { package: string }

export type RegistryAgent = {
  id: string
  name: string
  version: string
  description?: string
  icon?: string
  distribution: {
    binary?: Record<string, BinaryTarget>
    npx?: PackageTarget
    uvx?: PackageTarget
  }
}

// How to start a registry agent on this machine. `download` is set when the
// command is a path inside an archive that may not be downloaded yet.
export type RegistryLaunch = {
  command: string
  args: string[]
  env?: Record<string, string>
  download?: { url: string; sha256?: string; dir: string }
}

let cachePath = join(DATA_DIR, 'acp-registry.json')
let agentsDir = join(DATA_DIR, 'acp-agents')
let cache: { mtimeMs: number; agents: RegistryAgent[] } | null = null
let refreshing: Promise<void> | null = null

// Test seam.
export function setAcpRegistryPaths(paths: { cache: string; agents: string }): void {
  cachePath = paths.cache
  agentsDir = paths.agents
  cache = null
}

// The cached registry. A missing or day-old cache starts a background refresh
// and answers with what it has.
export function registryAgents(): RegistryAgent[] {
  let mtimeMs: number
  try {
    mtimeMs = statSync(cachePath).mtimeMs
  } catch {
    void refreshAcpRegistry()
    return []
  }
  if (Date.now() - mtimeMs > MAX_AGE_MS) void refreshAcpRegistry()
  if (cache?.mtimeMs !== mtimeMs) {
    try {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as { agents?: RegistryAgent[] }
      cache = { mtimeMs, agents: Array.isArray(raw.agents) ? raw.agents : [] }
    } catch (err) {
      debug(`acp registry cache unreadable: ${err instanceof Error ? err.message : err}`)
      cache = { mtimeMs, agents: [] }
    }
  }
  return cache.agents
}

export function refreshAcpRegistry(): Promise<void> {
  refreshing ??= (async () => {
    try {
      const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.text()
      JSON.parse(body) // refuse to cache something that is not JSON
      await mkdir(dirname(cachePath), { recursive: true })
      const tmp = `${cachePath}.${process.pid}.tmp`
      await writeFile(tmp, body)
      await rename(tmp, cachePath)
    } catch (err) {
      debug(`acp registry refresh failed: ${err instanceof Error ? err.message : err}`)
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

// The registry's platform key for this machine (glibc builds on Linux).
function platformKey(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch =
    process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch
  return `${os}-${arch}`
}

// npx and uvx come first: they need no download and update themselves. Null
// when the agent ships nothing for this platform.
export function registryLaunch(agent: RegistryAgent): RegistryLaunch | null {
  const { npx, uvx, binary } = agent.distribution
  if (npx) {
    return { command: 'npx', args: ['-y', npx.package, ...(npx.args ?? [])], env: npx.env }
  }
  if (uvx) return { command: 'uvx', args: [uvx.package, ...(uvx.args ?? [])], env: uvx.env }
  const target = binary?.[platformKey()]
  // Both name a directory under the data dir.
  if (!target || !SAFE_SEGMENT.test(agent.id) || !SAFE_SEGMENT.test(agent.version)) return null
  const dir = join(agentsDir, agent.id, agent.version)
  const command = join(dir, target.cmd)
  if (!command.startsWith(dir + sep)) return null // cmd must stay inside the archive
  return {
    command,
    args: target.args ?? [],
    env: target.env,
    download: { url: target.archive, sha256: target.sha256, dir }
  }
}

const downloads = new Map<string, Promise<void>>()

// Download and unpack a binary agent once per version. The archive is checked
// against the registry's sha256 when it gives one.
export function ensureAgentDownloaded(launch: RegistryLaunch): Promise<void> {
  const { download } = launch
  if (!download || existsSync(launch.command)) return Promise.resolve()
  let pending = downloads.get(download.dir)
  if (!pending) {
    pending = downloadAgent(launch.command, download).finally(() => downloads.delete(download.dir))
    downloads.set(download.dir, pending)
  }
  return pending
}

async function downloadAgent(
  command: string,
  { url, sha256, dir }: NonNullable<RegistryLaunch['download']>
): Promise<void> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (sha256) {
    const actual = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
    if (actual !== sha256.toLowerCase())
      throw new Error(`Checksum mismatch for ${url}: expected ${sha256}, got ${actual}`)
  }
  // Unpack beside the final directory and move it in whole, so a failed or
  // concurrent unpack never leaves a half-filled version directory.
  const staging = `${dir}.${process.pid}.tmp`
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  try {
    const name = basename(new URL(url).pathname)
    const archive = join(staging, name)
    await writeFile(archive, bytes)
    if (/\.zip$/i.test(name)) await run(['unzip', '-q', archive, '-d', staging])
    else if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/i.test(name))
      await run(['tar', '-xf', archive, '-C', staging])
    else await rename(archive, join(staging, basename(command)))
    if (archive !== join(staging, basename(command))) await rm(archive, { force: true })
    const unpacked = join(staging, command.slice(dir.length + 1))
    if (!existsSync(unpacked)) throw new Error(`${url} does not contain ${basename(command)}`)
    chmodSync(unpacked, 0o755)
    await mkdir(dirname(dir), { recursive: true })
    await rm(dir, { recursive: true, force: true })
    await rename(staging, dir)
  } catch (err) {
    await rm(staging, { recursive: true, force: true })
    throw err
  }
}

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'pipe' })
  const code = await proc.exited
  if (code !== 0) {
    const stderr = await new Response(proc.stderr).text()
    throw new Error(`${cmd[0]} exited with ${code}: ${stderr.trim()}`)
  }
}
