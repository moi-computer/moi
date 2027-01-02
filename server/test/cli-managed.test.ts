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

function startControl(root: string) {
  return Bun.spawn(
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
}

test(
  'check handles a server predating check and never retries a server failure locally',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'moi-legacy-check-'))
    let supported = false
    let requests = 0
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, server) {
        if (!server.upgrade(req)) return new Response(null, { status: 426 })
      },
      websocket: {
        message(ws, message) {
          const { type } = JSON.parse(String(message))
          if (type === 'server:info')
            ws.send(
              JSON.stringify({ version: '0.19.0', checkTarget: supported ? 'server' : undefined })
            )
          if (type === 'check' && supported) {
            requests++
            ws.send(JSON.stringify({ error: 'Worker unavailable' }))
          }
        }
      }
    })
    try {
      await mkdir(join(root, '.moi'))
      const check = () => runCli(['check', root], String(server.port), root)
      const legacy = await check()
      expect(legacy.code).toBe(1)
      expect(legacy.stderr).toContain('restart Moi')
      supported = true
      const failed = await check()
      expect(failed.code).toBe(1)
      expect(failed.stdout).toBe('')
      expect(failed.stderr).toContain('Worker unavailable')
      expect(requests).toBe(1)
    } finally {
      server.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  },
  SPAWN_TIMEOUT
)

test(
  'check runs on an unregistered local worktree while Moi is running',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'moi-local-check-'))
    const worktree = join(root, 'worktree')
    const server = startControl(root)
    try {
      const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim()
      expect(port).toMatch(/^\d+$/)
      await Bun.write(
        join(worktree, '.moi/views/example.tsx'),
        'export const value: number = "wrong"'
      )
      const result = await runCli(['check', worktree], port, root)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('TS2322')
      expect(existsSync(join(root, 'workspaces.json'))).toBe(false)
    } finally {
      server.kill()
      await server.exited
      await rm(root, { recursive: true, force: true })
    }
  },
  SPAWN_TIMEOUT
)

test.skipIf(asRoot || process.platform === 'win32')(
  'check from a managed linked subdirectory reaches the owner instead of the empty reference',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'moi-linked-check-')))
    const linked = join(root, 'linked')
    const nested = join(linked, 'nested')
    const requests: unknown[] = []
    const cloud = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        requests.push({ path: new URL(request.url).pathname, body: await request.json() })
        return Response.json({ exitCode: 1, stdout: '', stderr: 'Owner diagnostic' })
      }
    })
    const url = cloud.url.origin
    await mkdir(nested, { recursive: true })
    await Bun.write(join(root, 'config.json'), JSON.stringify({ remote: { url } }))
    await Bun.write(
      join(root, 'remote-auth.json'),
      JSON.stringify({
        accessToken: `e30.${Buffer.from('{"exp":4102444800}').toString('base64url')}.signature`,
        refreshToken: 'refresh',
        url,
        clientId: 'moi-cli'
      })
    )
    await Bun.write(
      join(root, 'workspaces.json'),
      JSON.stringify([{ id: 'linked', path: linked, addedAt: new Date().toISOString() }])
    )
    await Bun.write(
      join(linked, '.moi/.workspace.json'),
      JSON.stringify({ version: 2, remote: { user_id: 'owner', workspace_id: 'board' } })
    )
    const server = startControl(root)
    try {
      const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim()
      expect(port).toMatch(/^\d+$/)
      const result = await runCli(['check', nested, '--only', 'views/example'], port)
      expect(result.stderr).toBe('Owner diagnostic')
      expect(result.code).toBe(1)
      expect(requests).toEqual([
        {
          path: '/api/workspaces/owner:board/ops/commands',
          body: { command: 'check', args: ['--only', 'views/example'] }
        }
      ])
    } finally {
      server.kill()
      await server.exited
      cloud.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  },
  SPAWN_TIMEOUT
)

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
    const server = startControl(root)
    try {
      const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim()
      expect(port).toMatch(/^\d+$/)
      const unregistered = join(root, 'unregistered')
      await mkdir(join(unregistered, '.moi'), { recursive: true })
      expect((await runCli(['check', unregistered], port, join(root, 'local'))).code).toBe(1)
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
