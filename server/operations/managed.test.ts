import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { chmod, chown, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as config from '../app-config'
import { parse, stringify } from 'devalue'
import { callFunctionEphemeral, restartWorker } from '../applets/functions'
import { invokeRpc } from '../api/rpc-upload'
import { clearScratch } from './sandbox'
import { createOperationsHandler, stopOperations } from './server'
import { uploadFile } from '../remote/upload'
import { RemoteOperationError } from '../remote/client'

const split =
  process.platform === 'linux' && process.getuid?.() === 0 && process.env.MOI_TEST_SPLIT === '1'
const base = await mkdtemp(join(tmpdir(), 'moi-split-'))
const root = join(base, 'one')
const original = config.getAppConfig()
const settings = spyOn(config, 'getAppConfig')
const handler = createOperationsHandler(async id => ({ id, path: join(base, id), addedAt: '' }))
const request = (path: string, init?: RequestInit, id = 'one') =>
  handler(new Request(`http://local/workspaces/${id}/${path}`, init))
const check = (path: string) =>
  request('commands', {
    method: 'POST',
    body: JSON.stringify({ command: 'access', args: [path] })
  })
const put = (path: string, body: BodyInit) => request(`files/${path}`, { method: 'PUT', body })
async function exec(command: string, id = 'one') {
  const response = await request('exec', { method: 'POST', body: JSON.stringify({ command }) }, id)
  return (await response.text())
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
}

beforeAll(async () => {
  await chmod(base, 0o711)
  for (const name of ['one', 'two']) {
    const path = join(base, name)
    await mkdir(path)
    if (split) await chown(path, 0, 65534)
    await chmod(path, 0o2770)
  }
  const launcher = join(base, 'agent-run')
  await Bun.write(
    launcher,
    `#!/bin/sh\numask 002\nexec ${split ? 'setpriv --reuid=65534 --regid=65534 --clear-groups' : ''} "$@"\n`
  )
  await chmod(launcher, 0o755)
  settings.mockReturnValue({ ...original, agentLauncher: launcher })
})

afterAll(async () => {
  stopOperations()
  clearScratch('one')
  clearScratch('two')
  settings.mockRestore()
  await rm(base, { recursive: true, force: true })
})

test.skipIf(process.platform !== 'linux')(
  'managed file operations preserve contents and permissions',
  async () => {
    const bytes = new Uint8Array(1024 * 1024).fill(42)
    expect((await put('file', bytes)).status).toBe(200)
    expect((await stat(join(root, 'file'))).mode & 0o777).toBe(0o664)
    expect(new Uint8Array(await (await request('files/file')).arrayBuffer())).toEqual(bytes)
    expect(await (await check('file')).json()).toEqual({ readable: true })
    expect(await (await check('missing')).json()).toEqual({ readable: false, error: 'ENOENT' })
    await chmod(join(root, 'file'), 0o600)
    expect((await put('file', 'one\n')).status).toBe(200)
    expect(
      (
        await request('files/file', {
          method: 'PATCH',
          body: JSON.stringify({ patch: '@@ -1 +1 @@\n-one\n+two\n' })
        })
      ).status
    ).toBe(200)
    expect(await (await request('files/file')).text()).toBe('two\n')
    expect((await stat(join(root, 'file'))).mode & 0o777).toBe(0o600)
  }
)

test.skipIf(!Bun.which('setfacl') || !Bun.which('getfacl'))(
  'replacement retains named ACL entries',
  async () => {
    const path = join(root, 'protected')
    expect((await put('protected', 'original')).status).toBe(200)
    expect(Bun.spawnSync(['setfacl', '-m', 'u:23456:r--', path]).exitCode).toBe(0)
    const acl = () => Bun.spawnSync(['getfacl', '-cn', path]).stdout.toString()
    const before = acl()
    expect(before).toContain('user:23456:r--')
    expect((await put('protected', 'updated')).status).toBe(200)
    expect(acl()).toBe(before)
  }
)

test.skipIf(!split)(
  'isolated shells share scratch concurrently but not host networking or credentials',
  async () => {
    const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    try {
      const network = `python3 -c 'import socket; assert socket.socket().connect_ex(("127.0.0.1", ${listener.port})) != 0'`
      const [a, b] = await Promise.all([
        exec(`echo shared >/tmp/concurrent; ${network}`),
        exec(
          'for i in 1 2 3 4 5; do test -s /tmp/concurrent && break; sleep .1; done; cat /tmp/concurrent'
        )
      ])
      expect(a).toEqual([{ type: 'exit', code: 0 }])
      expect(b).toEqual([
        { type: 'stdout', data: 'shared\n' },
        { type: 'exit', code: 0 }
      ])
    } finally {
      listener.stop()
    }
    const id = crypto.randomUUID()
    const run = (data: object) => request('exec', { method: 'POST', body: JSON.stringify(data) })
    const response = await run({ id, command: '(sleep .5; touch late) & echo ready >&2; wait' })
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('ready')
    await run({ cancel: id })
    await Bun.sleep(700)
    expect(await Bun.file(join(root, 'late')).exists()).toBe(false)
    await reader.cancel()
    settings.mockReturnValue({ ...original, agentLauncher: '/bin/false' })
    try {
      expect(await exec('touch escaped')).toEqual([{ type: 'exit', code: 1 }])
    } finally {
      settings.mockReturnValue({ ...original, agentLauncher: join(base, 'agent-run') })
    }
    expect(await Bun.file(join(root, 'escaped')).exists()).toBe(false)
  }
)

test.skipIf(!split)('a split worker can read RPC files only for the call lifetime', async () => {
  const module = `
let saved
export async function inspect(file) {
  saved = file
  return [process.getuid(), file.name, file.lastModified, await file.text()]
}
export async function reuse() { return saved.text() }`
  expect((await put('.moi/receipt.server.ts', module)).status).toBe(200)
  const body = new FormData()
  body.set('args', '[[1],["MoiFile",2],"0"]')
  body.set('metadata', JSON.stringify([{ name: 'note.txt', type: 'text/plain', lastModified: 42 }]))
  body.set('file-0', new File(['receipt'], 'upload'))
  try {
    const request = new Request('http://local', { method: 'POST', body })
    expect(parse(await invokeRpc(request, 'receipt', 'inspect', root))).toEqual([
      65534,
      'note.txt',
      42,
      'receipt'
    ])
    const reuse = new Request('http://local', { method: 'POST', body: stringify([]) })
    await expect(invokeRpc(reuse, 'receipt', 'reuse', root)).rejects.toThrow()
  } finally {
    restartWorker(root)
  }
})

test.skipIf(!split)('split worker retains SQLite writes and private extracted assets', async () => {
  const module = `import { Database } from 'bun:sqlite'
export function insert(x: number) {
  const db = new Database('sample.sqlite')
  try {
    db.exec("create table if not exists t(x)")
    db.query("insert into t values(?)").run(x)
    return db.query("select sum(x) from t").values()[0][0]
  } finally {
    db.close()
  }
}
export function read() { return Bun.file('invoices/1.pdf').text() }`
  expect((await put('.moi/fixture.server.ts', module)).status).toBe(200)
  const worker = async (name: string, ...args: number[]) =>
    parse(await callFunctionEphemeral('fixture', name, stringify(args), root))
  expect(await worker('insert', 1)).toBe(1)
  await chmod(join(root, 'sample.sqlite'), 0o644)
  const copy = await (await request('files/sample.sqlite')).arrayBuffer()
  expect((await put('sample.sqlite', copy)).status).toBe(200)
  const source = join(base, 'copy.sqlite')
  await Bun.write(source, copy)
  const receipt = await uploadFile(source, async options => {
    const response = await request('files/sample.sqlite', {
      method: options.method,
      headers: { 'content-type': options.contentType! },
      body: options.body
    })
    if (!response.ok) throw new RemoteOperationError(response.status)
    return response
  })
  expect(receipt.sha256).toBe(new Bun.CryptoHasher('sha256').update(copy).digest('hex'))
  const info = await stat(join(root, 'sample.sqlite'))
  expect(info.uid).toBe(65534)
  expect(info.mode & 0o777).toBe(0o644)
  expect(await worker('insert', 2)).toBe(3)
  await Bun.write(join(root, 'legacy'), 'private')
  await chmod(join(root, 'legacy'), 0o600)
  expect(await (await check('legacy')).json()).toEqual({ readable: false, error: 'EACCES' })
  expect((await request('files/legacy')).status).toBe(403)
  expect((await put('legacy', 'changed')).status).toBe(403)
  const zip = Bun.spawnSync([
    'python3',
    '-c',
    `import zipfile,sys
with zipfile.ZipFile(sys.stdout.buffer,'w') as z: z.writestr('1.pdf',b'fixture')`
  ])
  expect((await put('invoices.zip', new Uint8Array(zip.stdout))).status).toBe(200)
  expect(await exec('mkdir -p /tmp/import && unzip -q invoices.zip -d /tmp/import')).toEqual([
    { type: 'exit', code: 0 }
  ])
  expect(await exec('mkdir -p invoices && cp /tmp/import/1.pdf invoices/1.pdf')).toEqual([
    { type: 'exit', code: 0 }
  ])
  expect(await worker('read')).toBe('fixture')
  expect((await stat(join(root, 'invoices/1.pdf'))).mode & 0o777).toBe(0o600)
  expect(await exec('test ! -f invoices/1.pdf && test ! -f /tmp/import/1.pdf', 'two')).toEqual([
    { type: 'exit', code: 0 }
  ])
  expect(
    await exec(
      'test "$PWD" = /workspace && test "$HOME" = /home && test ! -e /data && test ! -e /run/moi && test ! -e /proc/1/root/data && test -z "$MOI_TEST_SPLIT" && exit 7'
    )
  ).toEqual([{ type: 'exit', code: 7 }])
  clearScratch('one')
  expect(await exec('test ! -f /tmp/import/1.pdf')).toEqual([{ type: 'exit', code: 0 }])
})
