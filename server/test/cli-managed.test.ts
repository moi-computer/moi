// E2e for the agent's `moi` CLI on a managed machine: the agent runs as its own
// OS user and can't open moi's data folder. Simulated here with a data folder
// this test process can't open. System commands are refused, `version` still
// works, and `moi env` goes to the server (none runs here, so it says so).
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'path'

const CLI = join(import.meta.dir, '..', 'cli.ts')
// Spawns are cold Bun starts of the whole CLI graph; see cli-demo.test.ts.
const SPAWN_TIMEOUT = 30_000
// Root opens any folder, so the simulation needs a regular user.
const asRoot = process.getuid?.() === 0

let closedDataDir: string

beforeAll(async () => {
  closedDataDir = await mkdtemp(join(tmpdir(), 'moi-cli-managed-'))
  await chmod(closedDataDir, 0o000)
})

afterAll(async () => {
  await chmod(closedDataDir, 0o700)
  await rm(closedDataDir, { recursive: true })
})

async function runCli(args: string[], port = '1', dataDir = closedDataDir) {
  const proc = Bun.spawn(['bun', CLI, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      MOI_DATA_DIR: dataDir,
      MOI_SERVER: undefined,
      MOI_CONTROL_PORT: port
    }
  })
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text()
  ])
  return { code, stdout, stderr }
}

test.skipIf(asRoot || process.platform === 'win32')(
  'check uses the managed launcher and server configuration, never the private service folder',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'moi-check-')))
    const workspace = join(root, 'workspace')
    const views = join(workspace, '.moi/views')
    const launcher = join(root, 'launcher')
    const collab = join(workspace, '.moi/collab.d.ts')
    await mkdir(views, { recursive: true })
    await Bun.write(
      launcher,
      `#!/bin/sh
export MOI_DATA_DIR="$CLOSED_DIR"
echo "$2" >> "$LAUNCHES"
exec "$@" 2>> "$WORKER_ERRORS"
`
    )
    await chmod(launcher, 0o700)
    await Bun.write(
      join(root, 'config.json'),
      JSON.stringify({ environment: 'cloud', agentLauncher: launcher })
    )
    await Bun.write(
      join(root, 'workspaces.json'),
      JSON.stringify([{ id: 'test', path: workspace, addedAt: new Date().toISOString() }])
    )
    const server = Bun.spawn(
      [
        process.execPath,
        '-e',
        `
      import { mock } from 'bun:test'
      const constants = await import('./constants')
      mock.module('./constants', () => ({ ...constants, CONTROL_PORT: 0 }))
      const { control } = await import('./control')
      console.log(control.port)
    `
      ],
      {
        cwd: join(import.meta.dir, '..'),
        env: {
          ...process.env,
          MOI_DATA_DIR: root,
          CLOSED_DIR: closedDataDir,
          LAUNCHES: join(root, 'launches'),
          WORKER_ERRORS: join(root, 'errors')
        },
        stdout: 'pipe',
        stderr: 'inherit'
      }
    )
    try {
      const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim()
      expect(port).toMatch(/^\d+$/)
      const check = (...args: string[]) => runCli(['check', views, ...args], port)
      expect((await check()).stdout).toContain('No applet source files')
      expect((await check('--only', 'views/missing')).code).toBe(1)
      expect((await check('--only', '../bad')).stderr).toContain('Invalid --only')
      const source = join(views, 'example.tsx')
      await Bun.write(source, 'export const value: number = 1')
      const args = ['check', views, '--only', 'views/example']
      const offline = await runCli(args)
      expect(offline.code).toBe(1)
      expect(offline.stderr).toContain('Is the main process running?')
      expect(offline.stderr).not.toContain('EACCES')
      expect((await runCli(args, '1', root)).code).toBe(1)
      expect(existsSync(collab)).toBe(false)
      const valid = await runCli(args, port)
      expect(valid.code).toBe(0)
      expect(valid.stdout).toContain('1 file (views/example)')
      expect(valid.stderr).toBe('')
      expect(existsSync(collab)).toBe(true)
      expect((await runCli(args, '1', join(root, 'local'))).code).toBe(0)
      await Bun.write(source, 'export const value: number = "wrong"')
      const invalid = await check()
      expect(invalid.code).toBe(1)
      expect(invalid.stderr).toContain('example.tsx')
      expect(invalid.stderr).toContain('TS2322')
      expect(invalid.stderr).not.toContain('EACCES')
      expect(await Bun.file(join(root, 'launches')).text()).toContain('check-worker.ts')
      expect(await Bun.file(join(root, 'errors')).text()).not.toContain('EACCES')
      expect(existsSync(join(workspace, '.moi/.build'))).toBe(false)
      const local = await runCli(args, '1', join(root, 'local'))
      expect(local.code).toBe(1)
      expect(local.stderr).toBe(invalid.stderr)
      expect(existsSync(collab)).toBe(true)
    } finally {
      server.kill()
      await server.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  SPAWN_TIMEOUT
)

test.skipIf(asRoot)(
  'a system command is refused when moi’s data folder is closed',
  async () => {
    const result = await runCli(['update'])
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('moi update is only available to the user that runs moi')
    expect(result.stderr).not.toContain('could not read')
  },
  SPAWN_TIMEOUT
)

test.skipIf(asRoot)(
  '`moi version` still works',
  async () => {
    const result = await runCli(['version'])
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(/\d+\.\d+\.\d+/)
  },
  SPAWN_TIMEOUT
)

test.skipIf(asRoot)(
  '`moi env` asks the server instead of reading moi’s files',
  async () => {
    const result = await runCli(['env'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Is the main process running?')
    expect(result.stderr).not.toContain('EACCES')
  },
  SPAWN_TIMEOUT
)
