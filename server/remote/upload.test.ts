import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { importJWK, jwtVerify } from 'jose'
import { createAgentKeys } from './agent'
import { createRemoteBroker } from './broker'
import { createControlBroker } from './broker-client'
import { createRemoteClient, RemoteOperationError, type RemoteRequestOptions } from './client'
import { uploadFile } from './upload'

let dir: string, path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'moi-upload-'))
  path = join(dir, 'source')
  await Bun.write(path, 'hello')
})
afterEach(async () => rm(dir, { recursive: true, force: true }))

const missing = { ok: true, exists: false } as const

test('an unavailable owner workspace is not treated as an old upload protocol', async () => {
  await expect(
    uploadFile(path, async () => {
      throw new RemoteOperationError(404)
    })
  ).rejects.toThrow('Remote workspace unavailable')
})

const existing = (text: string) => ({
  ok: true,
  exists: true as const,
  bytes: text.length,
  sha256: createHash('sha256').update(text).digest('hex'),
  revision: createHash('sha256').update(`revision:${text}`).digest('hex')
})
function decode(body: Uint8Array) {
  const end = body.indexOf(10)
  const header = JSON.parse(new TextDecoder().decode(body.subarray(0, end))) as {
    op: string
    id: string
    offset: number
    ifMatch: string | null
    bytes: number
    sha256: string
  }
  return { header, data: body.subarray(end + 1) }
}

function disconnect(before: object, after: object | undefined, onLoss?: () => Promise<unknown>) {
  const ops: string[] = []
  const commits: (string | null)[] = []
  async function request({ body }: RemoteRequestOptions) {
    if (!(body instanceof Uint8Array)) throw new Error('Missing frame')
    const { header, data } = decode(body)
    ops.push(header.op)
    switch (header.op) {
      case 'stat':
        if (ops.length === 1) return Response.json(before)
        if (!after) throw new RemoteOperationError(503)
        return Response.json(after)
      case 'chunk':
        return Response.json({ ok: true, bytes: header.offset + data.length })
      case 'commit':
        commits.push(header.ifMatch)
        if (commits.length === 1) {
          await onLoss?.()
          throw new Error('ECONNRESET')
        }
        return Response.json(existing('hello'))
      default:
        return Response.json({ ok: true })
    }
  }
  return { ops, commits, request }
}

test('identical bytes from a competing writer cannot confirm a failed create-only stage', async () => {
  const ops: string[] = []
  await expect(
    uploadFile(
      path,
      async ({ body }) => {
        if (!(body instanceof Uint8Array)) throw new Error('Missing frame')
        const { header } = decode(body)
        ops.push(header.op)
        if (header.op === 'chunk') throw new RemoteOperationError(502)
        return Response.json(ops.length === 1 ? missing : existing('hello'))
      },
      null
    )
  ).rejects.toThrow('conflict')
  expect(ops).toEqual(['stat', 'chunk', 'stat', 'abort'])
})

test('a lost commit reply is confirmed by full content without sending the file again', async () => {
  const { request, ops } = disconnect(missing, existing('hello'))
  expect(await uploadFile(path, request)).toMatchObject({
    bytes: 5,
    revision: existing('hello').revision
  })
  expect(ops.filter(op => op !== 'abort')).toEqual(['stat', 'chunk', 'commit', 'stat'])
})

test('retry uses the original absence or revision, never just the matching length', async () => {
  for (const before of [missing, existing('other')]) {
    const { request, commits, ops } = disconnect(before, before)
    await uploadFile(path, request)
    const expected = before.exists ? before.revision : null
    expect(commits).toEqual([expected, expected])
    expect(ops.filter(op => op !== 'abort')).toEqual([
      'stat',
      'chunk',
      'commit',
      'stat',
      'chunk',
      'commit'
    ])
  }
})

test('changed, deleted or newly created destinations block retry', async () => {
  for (const [a, b] of [
    [existing('other'), existing('third')],
    [existing('other'), missing],
    [missing, existing('third')]
  ] as const) {
    const { request, commits } = disconnect(a, b)
    await expect(uploadFile(path, request)).rejects.toThrow('conflict')
    expect(commits).toHaveLength(1)
  }
})

test('no blind retry with unavailable stat, changed source, or older owners', async () => {
  const down = disconnect(missing, undefined)
  await expect(uploadFile(path, down.request)).rejects.toThrow('outcome unknown')
  expect(down.commits).toHaveLength(1)
  const changed = disconnect(missing, missing, () => Bun.write(path, 'world'))
  await expect(uploadFile(path, changed.request)).rejects.toThrow('source changed')
  expect(changed.commits).toHaveLength(1)
  const legacy = disconnect({ ok: true, bytes: 5 }, missing)
  await expect(uploadFile(path, legacy.request)).rejects.toThrow('update Moi')
  expect(legacy.ops).toEqual(['stat'])
})

test('rejects oversized files before contacting the owner', async () => {
  await truncate(path, 100_000_001)
  const { request, ops } = disconnect(missing, missing)
  await expect(uploadFile(path, request)).rejects.toThrow('100,000,000 bytes')
  expect(ops).toEqual([])
})

test('an interrupted prefix never confirms a full upload and retry is bounded', async () => {
  const prefix = 'a'.repeat(4_000_000)
  await Bun.write(path, prefix + 'b')
  const ids = new Set<string>()
  const ops: string[] = []
  const current = existing(prefix)
  await expect(
    uploadFile(path, async ({ body }) => {
      if (!(body instanceof Uint8Array)) throw new Error('Missing frame')
      const { header } = decode(body)
      ops.push(header.op)
      if (header.op === 'chunk') {
        ids.add(header.id)
        throw new RemoteOperationError(502)
      }
      return Response.json(current)
    })
  ).rejects.toThrow('outcome unknown')
  expect(ids.size).toBe(2)
  expect(ops).toEqual(['stat', 'chunk', 'stat', 'abort', 'chunk', 'stat', 'abort'])
})

test('explicit stale conditions fail before staging', async () => {
  for (const condition of [null, existing('other').revision]) {
    const { request, ops } = disconnect(existing('hello'), missing)
    await expect(uploadFile(path, request, condition)).rejects.toThrow('conflict')
    expect(ops).toEqual(['stat'])
  }
})

test('agent broker signs bounded frames up to the exact file limit', async () => {
  const workspace = { user_id: 'owner', workspace_id: 'test' }
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const bytes = new Uint8Array(await request.arrayBuffer())
      const { payload } = await jwtVerify(request.headers.get('authorization')!.slice(7), publicKey)
      const digest = (value: string | Uint8Array) =>
        createHash('sha256').update(value).digest('base64url')
      expect(payload.requestHash).toBe(digest(`PATCH\n${request.url}\n${digest(bytes)}`))
      expect(request.headers.get('content-type')).toBe('application/vnd.moi.upload')
      const { header, data } = decode(bytes)
      if (header.op === 'stat') return Response.json(missing)
      if (header.op === 'chunk') {
        expect(data.length).toBe(4_000_000)
        expect(header.offset).toBe(count)
        hash.update(data)
        count += data.length
        return Response.json({ ok: true, bytes: count })
      }
      expect(header.op).toBe('commit')
      expect(header.ifMatch).toBeNull()
      expect(header.sha256).toBe(hash.digest('hex'))
      return Response.json({
        ok: true,
        bytes: count,
        sha256: header.sha256,
        revision: 'e'.repeat(64)
      })
    }
  })
  const config = { url: `${server.url.origin}/cloud`, clientId: 'moi-cli' }
  const keys = await createAgentKeys(config)
  const { kty, crv, x } = keys.agentKey
  const publicKey = await importJWK({ kty, crv, x }, 'EdDSA')
  const hash = createHash('sha256')
  let count = 0
  const handle = createRemoteBroker(createRemoteClient(dir), async () => [
    { id: 'test', path: dir, addedAt: '', remote: workspace }
  ])
  const broker = Bun.serve({
    port: 0,
    async fetch(request) {
      return (await handle(request)) ?? new Response('', { status: 404 })
    }
  })
  try {
    await Bun.write(join(dir, 'config.json'), JSON.stringify({ remote: config }))
    await Bun.write(join(dir, 'remote-auth.json'), JSON.stringify(keys))
    await truncate(path, 100_000_000)
    const client = createRemoteClient(join(dir, 'caller'), createControlBroker(broker.url.origin))
    const receipt = await uploadFile(path, options =>
      client.remoteRequest('api/workspaces/owner:test/ops/files/bin', options)
    )
    expect(receipt.bytes).toBe(100_000_000)
    expect(receipt.sha256).toBe('9b9726d65adb269b0d20914b070b0252e93419cb11db69add33f00a984f55b6f')
  } finally {
    broker.stop(true)
    server.stop(true)
  }
}, 30_000)
