// The public ACP registry (https://agentclientprotocol.com/registry), used by
// `moi harnesses add` only. Adding a registry agent installs its pinned
// version into `acp-agents/<id>/<version>/` in the data dir and stores the
// resulting command in the harness list, so the server never fetches or
// downloads code.
import { chmod, mkdir, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'

import { z } from 'zod'

import { DATA_DIR } from '../../data-dir'
import type { AcpHarnessConfig } from './harnesses'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
// A single path segment: no `..`, no separators.
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

// The registry's contents are downloaded and run, so every agent is checked;
// one that does not match is left out.
const launch = {
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional()
}
const binaryTarget = z.object({
  archive: z.url({ protocol: /^https$/ }),
  sha256: z.string().optional(),
  cmd: z.string().min(1),
  ...launch
})
const packageTarget = z.object({ package: z.string().min(1), ...launch })
const segment = z.string().regex(SAFE_SEGMENT)
const registryAgentSchema = z.object({
  id: segment,
  name: z.string(),
  version: segment,
  description: z.string().optional(),
  icon: z.string().optional(),
  distribution: z.object({
    binary: z.record(z.string(), binaryTarget).optional(),
    npx: packageTarget.optional(),
    uvx: packageTarget.optional()
  })
})

type BinaryTarget = z.infer<typeof binaryTarget>
type PackageTarget = z.infer<typeof packageTarget>
export type RegistryAgent = z.infer<typeof registryAgentSchema>

// How an agent gets onto this machine. `command` is where it will be once
// installed; npm packages name their executable only after install.
export type RegistryInstall =
  | { kind: 'binary'; dir: string; command: string; target: BinaryTarget }
  | { kind: 'npm' | 'uv'; dir: string; target: PackageTarget }

const agentsDir = () => join(DATA_DIR, 'acp-agents')

// Where a registry agent's versions are installed. Null for an id that could
// name a path outside that folder (`..`, `a/b`), so nothing else is deleted.
export function registryAgentDir(id: string): string | null {
  return SAFE_SEGMENT.test(id) ? join(agentsDir(), id) : null
}

export async function fetchAcpRegistry(): Promise<RegistryAgent[]> {
  const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`Could not load the ACP registry: HTTP ${res.status}`)
  const body = z.object({ agents: z.array(z.unknown()) }).safeParse(await res.json())
  if (!body.success) throw new Error('The ACP registry returned an unexpected response')
  return body.data.agents.flatMap(item => {
    const agent = registryAgentSchema.safeParse(item)
    return agent.success ? [agent.data] : []
  })
}

// The registry's platform key for this machine (glibc builds on Linux).
function platformKey(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const arch =
    process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch
  return `${os}-${arch}`
}

// A platform binary comes first: it needs no Node.js or uv. Null when the
// agent ships nothing for this platform.
export function registryInstall(agent: RegistryAgent): RegistryInstall | null {
  const agentDir = registryAgentDir(agent.id)
  if (!agentDir || !SAFE_SEGMENT.test(agent.version)) return null
  const dir = join(agentDir, agent.version)
  const { binary, npx, uvx } = agent.distribution
  const target = binary?.[platformKey()]
  if (target) {
    const command = join(dir, target.cmd)
    if (!command.startsWith(dir + sep)) return null // cmd must stay inside the archive
    return { kind: 'binary', dir, command, target }
  }
  if (npx) return { kind: 'npm', dir, target: npx }
  if (uvx) return { kind: 'uv', dir, target: uvx }
  return null
}

// Where the executable is when the install lives in `dir`.
async function commandIn(install: RegistryInstall, dir: string): Promise<string | null> {
  if (install.kind === 'binary') return join(dir, relative(install.dir, install.command))
  if (install.kind === 'uv') return join(dir, 'venv', 'bin', packageName(install.target.package))
  return npmBin(dir, install.target.package)
}

// The installed executable, or null when the agent is not installed yet.
export async function installedCommand(install: RegistryInstall): Promise<string | null> {
  const command = await commandIn(install, install.dir)
  return command && (await Bun.file(command).exists()) ? command : null
}

// Install once per version, then return the harness-list fields that launch
// it. The install runs in a sibling folder that moves into place only once it
// is complete, so a failed install leaves no partial version behind.
export async function installRegistryAgent(
  agent: RegistryAgent,
  install: RegistryInstall
): Promise<Pick<AcpHarnessConfig, 'command' | 'args' | 'env'>> {
  let command = await installedCommand(install)
  if (!command) {
    const staging = join(dirname(install.dir), `.staging-${basename(install.dir)}-${process.pid}`)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    try {
      await runInstall(install, staging)
      await rm(install.dir, { recursive: true, force: true })
      await rename(staging, install.dir)
    } catch (err) {
      await rm(staging, { recursive: true, force: true })
      // The agent's folder too, when no other version is in it.
      await rmdir(dirname(install.dir)).catch(() => {})
      throw err
    }
    command = await installedCommand(install)
    if (!command) throw new Error(`${agent.name} did not install an executable`)
  }
  const { args = [], env } = install.target
  return { command, args, ...(env && { env }) }
}

// Installs into `dir`. Every kind must still run after `dir` is moved.
async function runInstall(install: RegistryInstall, dir: string): Promise<void> {
  if (install.kind === 'binary') {
    await downloadBinary(install.target, dir, (await commandIn(install, dir))!)
    return
  }
  const { package: spec } = install.target
  if (install.kind === 'npm') {
    // Bun runs moi, so it is always there. `--trust` lets the agent's own
    // install script run, as npm would. Its `.bin` links are relative.
    await run([process.execPath, 'add', '--cwd', dir, '--trust', spec])
    if (!(await commandIn(install, dir))) throw new Error(`${spec} has no executable to run`)
    return
  }
  // A relocatable venv: its scripts find Python relative to themselves.
  const venv = join(dir, 'venv')
  await run(['uv', 'venv', '--quiet', '--relocatable', venv])
  await run(['uv', 'pip', 'install', '--python', join(venv, 'bin', 'python'), pipRequirement(spec)])
  const command = (await commandIn(install, dir))!
  if (!(await Bun.file(command).exists())) throw new Error(`${spec} did not install ${command}`)
}

// uvx takes `name@1.2.3`; pip takes `name==1.2.3`.
function pipRequirement(spec: string): string {
  const pinned = /^([^@\s]+)@([\w.!+-]+)$/.exec(spec)
  return pinned ? `${pinned[1]}==${pinned[2]}` : spec
}

// `@scope/name@1.2.3` → `@scope/name`; `name==1.2.3` → `name`.
function packageName(spec: string): string {
  const at = spec.lastIndexOf('@')
  const name = at > 0 ? spec.slice(0, at) : spec
  return name.split(/[=<>~!]/)[0]!
}

// The executable npx would pick: the package's only bin, or the one named
// after the package.
async function npmBin(dir: string, spec: string): Promise<string | null> {
  const name = packageName(spec)
  let bin: unknown
  try {
    bin = (await Bun.file(join(dir, 'node_modules', name, 'package.json')).json()).bin
  } catch {
    return null
  }
  const unscoped = name.split('/').pop()!
  const names = typeof bin === 'string' ? [unscoped] : bin ? Object.keys(bin) : []
  const pick = names.length === 1 ? names[0] : names.find(n => n === unscoped)
  return pick ? join(dir, 'node_modules', '.bin', pick) : null
}

// The archive is checked against the registry's sha256 when it gives one.
async function downloadBinary(target: BinaryTarget, dir: string, command: string): Promise<void> {
  const { archive: url, sha256 } = target
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (sha256) {
    const actual = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
    if (actual !== sha256.toLowerCase())
      throw new Error(`Checksum mismatch for ${url}: expected ${sha256}, got ${actual}`)
  }
  const name = basename(new URL(url).pathname)
  const archive = join(dir, `.download-${name}`)
  await Bun.write(archive, bytes)
  if (/\.zip$/i.test(name)) await run(['unzip', '-q', archive, '-d', dir])
  else if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/i.test(name))
    await run(['tar', '-xf', archive, '-C', dir])
  else await Bun.write(command, bytes)
  await rm(archive, { force: true })
  if (!(await Bun.file(command).exists()))
    throw new Error(`${url} does not contain ${basename(command)}`)
  await chmod(command, 0o755)
}

async function run(cmd: string[], env?: Record<string, string>): Promise<void> {
  if (!Bun.which(cmd[0]!)) throw new Error(`Installing this agent needs \`${cmd[0]}\` on PATH`)
  const proc = Bun.spawn(cmd, {
    stdout: 'ignore',
    stderr: 'pipe',
    ...(env && { env: { ...process.env, ...env } })
  })
  const code = await proc.exited
  if (code !== 0) {
    const stderr = await new Response(proc.stderr).text()
    throw new Error(`${cmd.join(' ')} exited with ${code}: ${stderr.trim()}`)
  }
}
