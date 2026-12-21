// `moi harnesses`: list, add and remove the harnesses workspaces can run on.
// A system command: the human at the keyboard adds harnesses, and adding one
// from the ACP registry is the only point where moi downloads an agent.
import { rm } from 'node:fs/promises'
import { basename } from 'node:path'

import * as p from '@clack/prompts'
import { defineCommand } from 'citty'
import { parse as parseShell } from 'shell-quote'

import { acpHarness, isAcpHarness } from '@/lib/harness-types'
import type { BuiltinHarnessType } from '@/lib/types'

import { isAgentCaller } from '../../agent-caller'
import {
  type AcpHarnessConfig,
  addAcpHarness,
  isAcpHarnessId,
  listAcpHarnesses,
  removeAcpHarness,
  updateAcpHarness
} from '../../harness/acp/harnesses'
import {
  type RegistryAgent,
  fetchAcpRegistry,
  installRegistryAgent,
  installedCommand,
  registryAgentDir,
  registryInstall
} from '../../harness/acp/registry-agents'
import { harnessLabel, harnessNames } from '../../harness/detect'
import { findCommand, findHarnessExecutable } from '../../harness/executable'
import { loginShellPath } from '../../harness/shell-path'
import { secretBackend, setHarnessSecretEnv } from '../../workspaces/env'
import { listWorkspaces, tildify } from '../../workspaces/registry'
import pc from '../pc'
import { columns, keyValue } from '../ui'

async function printHarnesses(): Promise<void> {
  await loginShellPath()
  const builtins = harnessNames().filter(h => !isAcpHarness(h)) as BuiltinHarnessType[]
  const rows = [
    ...builtins.map(h => [
      harnessLabel(h),
      h,
      'Built-in',
      findHarnessExecutable(h) ? 'Installed' : pc.dim('Not installed')
    ]),
    ...listAcpHarnesses().map(config => [
      config.name,
      acpHarness(config.id),
      config.registry ? 'Registry' : 'Local',
      findCommand(config.command) ? 'Installed' : pc.yellow('Not found')
    ])
  ]
  console.log(
    '\n' +
      columns(
        ['Harness', 'ID', 'Source', 'Status'].map(h => pc.dim(h)),
        rows
      ) +
      '\n'
  )
}

// Adding and removing harnesses is for the human at the keyboard.
function requireHuman(): void {
  if (isAgentCaller()) {
    console.error(
      pc.red('✗') + ' Only a person can add or remove harnesses. Ask the user to run it.'
    )
    process.exit(1)
  }
  if (process.stdin.isTTY && process.stdout.isTTY) return
  console.error(pc.red('✗') + ' This command is interactive. Run it in a terminal.')
  process.exit(1)
}

// Exits on Ctrl-C or Escape.
function answer<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel('Cancelled')
    process.exit(0)
  }
  return value as Exclude<T, symbol>
}

// Internal id: the wanted one, or the first free numbered variant.
function freeId(wanted: string): string {
  const base =
    wanted
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '') || 'agent'
  const taken = new Set(listAcpHarnesses().map(config => config.id))
  let id = base
  for (let n = 2; taken.has(id) || !isAcpHarnessId(id); n++) id = `${base}-${n}`
  return id
}

// Environment variables go to the secret store, not settings.json. Writing an
// empty set also clears values left by an earlier harness with the same id.
async function saveHarness(config: AcpHarnessConfig, env: Record<string, string> = {}) {
  await setHarnessSecretEnv(config.id, env)
  addAcpHarness(config)
  if (Object.keys(env).length) {
    const where =
      (await secretBackend()) === 'keychain' ? 'the OS keychain' : "moi's secrets file (0600)"
    p.log.step(`Environment variables saved in ${where}`)
  }
}

async function addHarness(query?: string): Promise<void> {
  requireHuman()
  if (query) return addFromRegistry(query)
  const source = answer(
    await p.select({
      message: 'Add a harness',
      options: [
        { value: 'registry', label: 'Search ACP registry' },
        { value: 'custom', label: 'Custom command' }
      ]
    })
  )
  return source === 'registry' ? addFromRegistry() : addCustom()
}

async function loadRegistry(): Promise<RegistryAgent[]> {
  const spin = p.spinner()
  spin.start('Loading the ACP registry')
  try {
    const agents = (await fetchAcpRegistry()).filter(agent => registryInstall(agent))
    spin.stop(`${agents.length} agents available`)
    return agents
  } catch (err) {
    spin.error('Could not load the ACP registry')
    p.log.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}

function matches(agent: RegistryAgent, query: string): boolean {
  const q = query.toLowerCase()
  return agent.id.toLowerCase().includes(q) || agent.name.toLowerCase().includes(q)
}

async function addFromRegistry(query?: string): Promise<void> {
  const agents = await loadRegistry()
  const exact =
    query && agents.find(a => a.id === query || a.name.toLowerCase() === query.toLowerCase())
  const found = query ? agents.filter(a => matches(a, query)) : agents
  if (query && !found.length) {
    p.log.error(`No agent in the ACP registry matches "${query}"`)
    process.exit(1)
  }
  const agent =
    exact ||
    (found.length === 1
      ? found[0]!
      : answer(
          await p.autocomplete({
            message: 'Search the ACP registry',
            placeholder: 'Type to search',
            initialUserInput: query,
            options: agents.map(a => ({ value: a, label: a.name, hint: a.description }))
          })
        ))

  await loginShellPath()
  const existing = listAcpHarnesses().find(config => config.registry?.id === agent.id)
  if (existing && findCommand(existing.command)) {
    p.outro(`${agent.name} is already added`)
    return
  }
  const install = registryInstall(agent)!
  const source = install.kind === 'binary' ? install.target.archive : install.target.package
  console.log(
    '\n  ' +
      pc.bold(agent.name) +
      '  ' +
      pc.dim(`v${agent.version}`) +
      (agent.description ? '\n  ' + pc.dim(agent.description) : '') +
      '\n\n' +
      keyValue([[pc.dim('Package'), source]]) +
      '\n'
  )
  if (!(await installedCommand(install))) {
    const message = existing
      ? `${agent.name} is added but not installed. Download and reinstall it?`
      : `Download and add ${agent.name}?`
    if (!answer(await p.confirm({ message, initialValue: false }))) {
      return p.outro(existing ? 'Nothing changed' : 'Nothing added')
    }
  }

  const spin = p.spinner()
  spin.start(`Installing ${agent.name}`)
  let launch: Pick<AcpHarnessConfig, 'command' | 'args' | 'env'>
  try {
    launch = await installRegistryAgent(agent, install)
    spin.stop(`Installed ${agent.name}`)
  } catch (err) {
    spin.error(`Could not install ${agent.name}`)
    p.log.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  const registry = { id: agent.id, version: agent.version }
  if (existing) {
    // Same id, so workspaces on this harness keep working.
    updateAcpHarness(existing.id, { ...launch, registry })
    return p.outro(pc.green('✓') + ` Reinstalled ${agent.name}`)
  }
  await saveHarness({
    id: freeId(agent.id),
    name: agent.name,
    ...launch,
    ...(agent.icon && { icon: agent.icon }),
    registry
  })
  p.outro(pc.green('✓') + ` Added ${agent.name}`)
}

// Shell word splitting. `$VAR` stays literal and operators such as `|` are
// refused: the agent is started directly, not through a shell.
function parseCommand(line: string): string[] | null {
  let words: ReturnType<typeof parseShell>
  try {
    words = parseShell(line.trim(), key => `$${key}`)
  } catch {
    return null
  }
  if (!words.length || !words.every(w => typeof w === 'string')) return null
  return words as string[]
}

async function addCustom(): Promise<void> {
  await loginShellPath()
  const words = parseCommand(
    answer(
      await p.text({
        message: 'Command',
        placeholder: 'fx acp',
        validate: value =>
          parseCommand(value ?? '')
            ? undefined
            : 'Enter the command that starts the agent in ACP mode'
      })
    )
  )!
  const [command, ...args] = words as [string, ...string[]]
  const found = findCommand(command)
  if (found) p.log.step(`Found ${tildify(found)}`)
  else {
    p.log.warn(`${command} was not found on PATH`)
    if (!answer(await p.confirm({ message: 'Add it anyway?', initialValue: false }))) {
      return p.outro('Nothing added')
    }
  }
  const name = answer(
    await p.text({
      message: 'Name',
      initialValue: basename(command),
      validate: value => (value?.trim() ? undefined : 'Enter a name')
    })
  ).trim()
  const env: Record<string, string> = {}
  if (answer(await p.confirm({ message: 'Advanced settings?', initialValue: false }))) {
    for (;;) {
      const line = answer(
        await p.text({
          message: 'Environment variable (NAME=value, leave empty to finish)',
          validate: value =>
            !value || /^[A-Za-z_][A-Za-z0-9_]*=/.test(value) ? undefined : 'Use NAME=value'
        })
      )
      if (!line) break
      const eq = line.indexOf('=')
      env[line.slice(0, eq)] = line.slice(eq + 1)
    }
  }
  await saveHarness({ id: freeId(name), name, command, args }, env)
  p.outro(pc.green('✓') + ` Added ${name}`)
}

async function removeHarness(): Promise<void> {
  requireHuman()
  const configs = listAcpHarnesses()
  if (!configs.length) {
    p.log.info('No harnesses to remove. Built-in harnesses cannot be removed.')
    return
  }
  const workspaces = await listWorkspaces()
  const usedBy = (config: AcpHarnessConfig) =>
    workspaces.filter(ws => ws.harness === acpHarness(config.id))
  const config = answer(
    await p.select({
      message: 'Which harness would you like to remove?',
      options: configs.map(c => {
        const n = usedBy(c).length
        return { value: c, label: c.name, hint: `${n} workspace${n === 1 ? '' : 's'}` }
      })
    })
  )
  const affected = usedBy(config)
  if (affected.length) {
    p.note(
      affected.map(ws => `${ws.name ?? basename(ws.path)}  ${pc.dim(tildify(ws.path))}`).join('\n'),
      'These workspaces will need another harness'
    )
  }
  if (!answer(await p.confirm({ message: `Remove ${config.name}?`, initialValue: false }))) {
    return p.outro('Nothing removed')
  }
  removeAcpHarness(config.id)
  await setHarnessSecretEnv(config.id, {})
  // Downloaded files go too, unless another entry still runs them.
  const registryId = config.registry?.id
  const dir = registryId && registryAgentDir(registryId)
  if (dir && !listAcpHarnesses().some(c => c.registry?.id === registryId)) {
    await rm(dir, { recursive: true, force: true })
  }
  p.outro(pc.green('✓') + ` Removed ${config.name}`)
}

const subCommands = {
  list: defineCommand({
    meta: { name: 'list', description: 'Print the harnesses and exit' },
    run: printHarnesses
  }),
  add: defineCommand({
    meta: {
      name: 'add',
      description: 'Add a harness from the ACP registry or a custom command'
    },
    args: {
      agent: { type: 'positional', required: false, description: 'ACP registry agent to add' }
    },
    run: ({ args }) => addHarness(args.agent)
  }),
  remove: defineCommand({
    meta: { name: 'remove', description: 'Remove a harness' },
    run: removeHarness
  })
}

export const harnesses = defineCommand({
  meta: { name: 'harnesses', description: 'Manage the harnesses workspaces run on' },
  subCommands,
  async run({ rawArgs }) {
    // citty runs this after a subcommand too.
    if (rawArgs[0] && rawArgs[0] in subCommands) return
    await printHarnesses()
    requireHuman()
    const action = answer(
      await p.select({
        message: 'What would you like to do?',
        options: [
          { value: 'add', label: 'Add a harness' },
          { value: 'remove', label: 'Remove a harness' },
          { value: 'exit', label: 'Exit' }
        ]
      })
    )
    if (action === 'add') await addHarness()
    else if (action === 'remove') await removeHarness()
  }
})
