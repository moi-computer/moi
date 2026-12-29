import { chmodSync, chownSync, lstatSync, mkdtempSync, statfsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { agentCommand } from '../agent-launcher'
import { getAppConfig } from '../app-config'
import { OperationError } from './files'

const idleMs = 60 * 60 * 1000
type Scratch = { path: string; active: number; timeout?: Timer }
const scratch = new Map<string, Scratch>()
const isolate = [
  '/usr/bin/bwrap',
  '--unshare-all',
  '--unshare-user',
  '--disable-userns',
  '--new-session',
  '--die-with-parent',
  '--clearenv',
  '--ro-bind',
  '/usr',
  '/usr',
  '--symlink',
  'usr/bin',
  '/bin',
  '--symlink',
  'usr/lib',
  '/lib',
  '--symlink',
  'usr/lib64',
  '/lib64',
  '--dev',
  '/dev'
]
const launch = { cwd: '/', env: { PATH: '/usr/bin:/bin' } }
const setupRuntime = `
uid=$(/usr/bin/id -u)
gid=$(/usr/bin/id -g)
printf 'agent:x:%s:%s::/home:/bin/sh\\n' "$uid" "$gid" > /etc/passwd
printf 'agent:x:%s:\\n' "$gid" > /etc/group
mkdir /etc/alternatives
for awk in /usr/bin/mawk /usr/bin/gawk /usr/bin/original-awk; do
  if [ -x "$awk" ]; then
    ln -s "$awk" /etc/alternatives/awk
    break
  fi
done
if [ -x /usr/bin/which.debianutils ]; then
  ln -s /usr/bin/which.debianutils /etc/alternatives/which
fi
exec "$@"
`
let privateProc: boolean | undefined

function procMount() {
  privateProc ??= Bun.spawnSync(agentCommand([...isolate, '--proc', '/proc', '/bin/true']), {
    ...launch,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore'
  }).success
  return privateProc ? '--proc' : '--dir'
}

function remove(entry: Scratch) {
  clearTimeout(entry.timeout)
  void rm(entry.path, { recursive: true, force: true }).catch(() =>
    console.warn('[operations] Could not remove remote scratch')
  )
}

export function clearScratch(id: string) {
  const entry = scratch.get(id)
  scratch.delete(id)
  if (entry && !entry.active) remove(entry)
}

export function clearAllScratch() {
  for (const id of scratch.keys()) clearScratch(id)
}

function acquire(id: string, gid: number) {
  let entry = scratch.get(id)
  if (!entry) {
    const fs = statfsSync('/dev/shm')
    if (fs.type !== 0x01021994 || !fs.blocks)
      throw new OperationError('Remote scratch requires bounded tmpfs', 503)
    const path = mkdtempSync('/dev/shm/moi-exec-')
    entry = { path, active: 0 }
    try {
      chownSync(path, -1, gid)
      chmodSync(path, 0o2770)
    } catch (error) {
      remove(entry)
      throw error
    }
    scratch.set(id, entry)
  }
  clearTimeout(entry.timeout)
  entry.active++
  return entry
}

function release(id: string, entry: Scratch) {
  if (--entry.active) return
  if (scratch.get(id) !== entry) remove(entry)
  else entry.timeout = setTimeout(() => clearScratch(id), idleMs).unref()
}

export function spawnShell(id: string, root: string, command: string) {
  const args = ['/bin/sh', '-c', command]
  const options = { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true } as const
  if (!getAppConfig().agentLauncher) return Bun.spawn(args, { ...options, cwd: root })
  const directory = lstatSync(root)
  if (!directory.isDirectory()) throw new OperationError('Workspace unavailable', 404)
  const entry = acquire(id, directory.gid)
  try {
    const child = Bun.spawn(
      agentCommand([
        ...isolate,
        procMount(),
        '/proc',
        '--size',
        '65536',
        '--tmpfs',
        '/etc',
        '--size',
        '16777216',
        '--tmpfs',
        '/home',
        '--bind',
        root,
        '/workspace',
        '--bind',
        entry.path,
        '/tmp',
        '--remount-ro',
        '/',
        '--chdir',
        '/workspace',
        '--setenv',
        'HOME',
        '/home',
        '--setenv',
        'LANG',
        'C.UTF-8',
        '--setenv',
        'PATH',
        '/usr/local/bin:/usr/bin:/bin',
        '/bin/sh',
        '-ec',
        setupRuntime,
        'moi-exec',
        ...args
      ]),
      { ...options, ...launch }
    )
    void child.exited.finally(() => release(id, entry))
    return child
  } catch (error) {
    release(id, entry)
    throw error
  }
}
