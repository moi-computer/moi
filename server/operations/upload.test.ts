import { afterAll, expect, test } from 'bun:test'
import {
  mkdtemp,
  mkdir,
  open,
  readdir,
  rm,
  rmdir,
  utimes,
  stat as fileStat
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOperationsHandler } from './server'
import { writeWorkspaceFile } from './files'
import { expireUploads, key, stagingDirectory } from './staging'

const root = await mkdtemp(join(tmpdir(), 'moi-upload-test-'))
afterAll(() => rm(root, { recursive: true, force: true }))
const handle = createOperationsHandler(async id => ({ id, path: root, addedAt: '' }))
const send = (path: string, init: RequestInit) =>
  handle(new Request(`http://local/workspaces/test/files/${path}`, init))
const frame = (path: string, header: object, data = new Uint8Array()) =>
  send(path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/vnd.moi.upload' },
    body: new Blob([JSON.stringify(header), '\n', data])
  })
const stat = async (path: string) => (await frame(path, { op: 'stat' })).json()
const chunk = (path: string, id: string, offset: number, data: Uint8Array<ArrayBuffer>) =>
  frame(path, { op: 'chunk', id, offset }, data)
const part = async (path: string, id: string) =>
  Bun.file(join(await stagingDirectory(), `${key(root, path, id)}.part`))

test('100 MB arrives incrementally and publication requires a verified final frame', async () => {
  const path = 'max.bin'
  const id = crypto.randomUUID()
  const data = new Uint8Array(4_000_000)
  const hash = new Bun.CryptoHasher('sha256')
  for (let offset = 0; offset < 100_000_000; offset += data.length) {
    data.fill(offset / data.length)
    hash.update(data)
    expect((await chunk(path, id, offset, data)).status).toBe(200)
    if (offset === 0) {
      expect((await part(path, id)).size).toBe(4_000_000)
      expect(await stat(path)).toEqual({ ok: true, exists: false })
      expect((await send('other', { method: 'PUT', body: 'unrelated' })).status).toBe(200)
    }
  }
  const sha256 = hash.digest('hex')
  const commit = { op: 'commit', id, bytes: 100_000_000, sha256, ifMatch: null }
  const result = await frame(path, commit)
  expect(result.status).toBe(200)
  const receipt = await result.json()
  expect(receipt).toMatchObject({ ok: true, bytes: 100_000_000, sha256 })
  expect(await stat(path)).toEqual({ ...receipt, exists: true })
  expect(await (await part(path, id)).exists()).toBe(false)
  expect((await frame(path, commit)).status).toBe(409)
})

test('bad digest, oversized and abandoned uploads do not replace existing bytes', async () => {
  const path = 'original'
  const { revision } = await (await send(path, { method: 'PUT', body: 'keep' })).json()
  const data = new Uint8Array(4_000_000)
  const id = crypto.randomUUID()
  for (let offset = 0; offset < 100_000_000; offset += data.length)
    expect((await chunk(path, id, offset, data)).status).toBe(200)
  expect((await chunk(path, id, 100_000_000, new Uint8Array(1))).status).toBe(413)
  expect(await (await part(path, id)).exists()).toBe(false)
  await chunk(path, id, 0, data)
  expect(
    (
      await frame(path, {
        op: 'commit',
        id,
        bytes: data.length,
        sha256: '0'.repeat(64),
        ifMatch: revision
      })
    ).status
  ).toBe(422)
  expect(await (await part(path, id)).exists()).toBe(false)
  await chunk(path, id, 0, data)
  await utimes((await part(path, id)).name!, 0, 0)
  await expireUploads()
  expect(await (await part(path, id)).exists()).toBe(false)
  expect(await Bun.file(join(root, path)).text()).toBe('keep')
})

test('a changed staging copy cannot replace the destination or produce a false receipt', async () => {
  const path = 'preserved'
  const target = join(root, path)
  await Bun.write(target, 'original')
  const before = await stat(path)
  let sent = false
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(Buffer.from('alpha'))
          return
        }
        const temp = (await readdir(root)).find(name => name.startsWith('.moi-write-'))!
        const staged = join(root, temp, 'content')
        expect(await Bun.file(staged).text()).toBe('alpha')
        await Bun.write(staged, 'bravo')
        controller.close()
      }
    },
    { highWaterMark: 0 }
  )
  await expect(
    writeWorkspaceFile(root, path, body, undefined, {
      bytes: 5,
      sha256: new Bun.CryptoHasher('sha256').update('alpha').digest('hex'),
      ifMatch: before.revision
    })
  ).rejects.toThrow('Staged file changed')
  expect(await Bun.file(target).text()).toBe('original')
  expect((await readdir(root)).some(name => name.startsWith('.moi-write-'))).toBe(false)
})

test('two creates or replacements from the same revision have one winner', async () => {
  const path = 'competing'
  for (const create of [true, false]) {
    const before = await stat(path)
    const results = await Promise.all(
      [1, 2].map(async n => {
        const id = crypto.randomUUID()
        const data = Uint8Array.of(n)
        await chunk(path, id, 0, data)
        return frame(path, {
          op: 'commit',
          id,
          bytes: 1,
          sha256: new Bun.CryptoHasher('sha256').update(data).digest('hex'),
          ifMatch: create ? null : before.revision
        })
      })
    )
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
  }
})

test('a same-size edit through the original inode prevents conditional replacement', async () => {
  const path = 'edited'
  const id = crypto.randomUUID()
  const target = join(root, path)
  await Bun.write(target, 'alpha')
  const before = await stat(path)
  const data = new TextEncoder().encode('delta')
  await chunk(path, id, 0, data)
  const local = await open(target, 'r+')
  try {
    await local.write('bravo', 0)
  } finally {
    await local.close()
  }
  const after = await stat(path)
  expect(after.sha256).not.toBe(before.sha256)
  expect(after.revision).not.toBe(before.revision)
  const result = await frame(path, {
    op: 'commit',
    id,
    bytes: data.length,
    ifMatch: before.revision,
    sha256: new Bun.CryptoHasher('sha256').update(data).digest('hex')
  })
  expect(result.status).toBe(409)
  expect(await Bun.file(target).text()).toBe('bravo')
})

test.skipIf(!Bun.which('setfacl') || !Bun.which('getfacl'))(
  'publication honors inherited default ACLs like regular creation',
  async () => {
    const dir = join(root, 'restricted')
    await mkdir(dir)
    expect(
      Bun.spawnSync(['setfacl', '-m', 'd:u::rwX,d:u:23456:r--,d:g::---,d:m::---,d:o::---', dir])
        .exitCode
    ).toBe(0)
    const control = await open(join(dir, 'control'), 'wx', 0o664)
    await control.close()
    const response = await send('restricted/upload', { method: 'PUT', body: 'private' })
    expect(response.status).toBe(200)
    const acl = (name: string) =>
      Bun.spawnSync(['getfacl', '-cn', join(dir, name)]).stdout.toString()
    expect(acl('upload')).toBe(acl('control'))
  }
)

test('legacy PUT counts actual bytes and rejects truncated streams', async () => {
  const path = 'legacy'
  await send(path, { method: 'PUT', body: 'keep' })
  const response = await send(path, {
    method: 'PUT',
    body: 'cut',
    headers: { 'content-length': '10' }
  })
  expect(response.status).toBe(400)
  let count = 0
  const block = new Uint8Array(1_000_000)
  const body = new ReadableStream({
    pull(controller) {
      if (count++ === 100) {
        controller.enqueue(Uint8Array.of(1))
        controller.close()
      } else controller.enqueue(block)
    }
  })
  expect((await send(path, { method: 'PUT', body })).status).toBe(413)
  expect(await Bun.file(join(root, path)).text()).toBe('keep')
})

test('abandoned RPC uploads expire without interrupting a fresh invocation', async () => {
  const parent = await stagingDirectory('rpc')
  const stale = join(parent, crypto.randomUUID())
  const fresh = join(parent, crypto.randomUUID())
  try {
    await mkdir(stale, { mode: 0o300 })
    await mkdir(fresh, { mode: 0o300 })
    await Bun.write(join(stale, 'partial'), 'bytes')
    await utimes(stale, 0, 0)
    await expireUploads()
    expect(await fileStat(stale).catch(() => undefined)).toBeUndefined()
    expect((await fileStat(fresh)).isDirectory()).toBe(true)
  } finally {
    await rmdir(fresh)
    await rm(stale, { force: true, recursive: true })
  }
})
