import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { chmod, chown, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import * as config from '../app-config'
import { createOperationsHandler, stopOperations } from './server'
import { key } from './staging'

const split =
  process.platform === 'linux' && process.getuid?.() === 0 && process.env.MOI_TEST_SPLIT === '1'
const uid = split ? 65534 : process.getuid?.()
const base = await mkdtemp(join(tmpdir(), 'moi-cancel-'))
const root = join(base, 'workspace')
const target = join(root, 'file')
const staging = join(root, `moi-uploads-${uid}`)
const handle = createOperationsHandler(async id => ({ id, path: root, addedAt: '' }))
const original = config.getAppConfig()
const settings = spyOn(config, 'getAppConfig')
const request = (init: RequestInit) =>
  handle(new Request('http://local/workspaces/one/files/file', init))

beforeAll(async () => {
  await chmod(base, 0o711)
  await mkdir(root)
  if (split) await chown(root, 65534, 65534)
  const launcher = join(base, 'agent-run')
  await Bun.write(
    launcher,
    `#!/bin/sh\nexport TMPDIR="${root}"\nexec ${split ? 'setpriv --reuid=65534 --regid=65534 --clear-groups' : ''} "$@"\n`
  )
  await chmod(launcher, 0o755)
  settings.mockReturnValue({ ...original, agentLauncher: launcher })
})

afterAll(async () => {
  stopOperations()
  settings.mockRestore()
  await rm(base, { recursive: true, force: true })
})

async function waitForWrite() {
  for (let i = 0; i < 200; i++) {
    const name = (await readdir(root)).find(name => name.startsWith('.moi-write-'))
    if (name) {
      expect((await stat(join(root, name))).uid).toBe(uid!)
      return
    }
    await Bun.sleep(10)
  }
  throw new Error('Worker did not start writing')
}

async function checkCleanup(response: Promise<Response>) {
  expect((await response).status).toBe(400)
  expect(await Bun.file(target).text()).toBe('original')
  expect((await readdir(root)).filter(name => name.startsWith('.moi-write-'))).toEqual([])
  expect(await readdir(staging)).toEqual([])
}

for (const reason of ['abort', 'forward error', 'shutdown']) {
  test.skipIf(process.platform !== 'linux')(`managed PUT cleans up on ${reason}`, async () => {
    expect((await request({ method: 'PUT', body: 'original' })).ok).toBe(true)
    const controller = new AbortController()
    let source!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        source = stream
        stream.enqueue(new Uint8Array(128 * 1024))
      }
    })
    const response = request({ method: 'PUT', body, signal: controller.signal })
    await waitForWrite()
    if (reason === 'abort') controller.abort()
    else if (reason === 'shutdown') stopOperations()
    else source.error(new Error('Connection lost'))
    await checkCleanup(response)
  })
}

test.skipIf(process.platform !== 'linux')(
  'a disconnected chunked PUT never installs a prefix',
  async () => {
    expect((await request({ method: 'PUT', body: 'original' })).ok).toBe(true)
    const finished = Promise.withResolvers<Response>()
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const response = handle(request)
        finished.resolve(response)
        return response
      }
    })
    const socket = connect(server.port!, '127.0.0.1')
    try {
      socket.write(
        'PUT /workspaces/one/files/file HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nnew\r\n'
      )
      await waitForWrite()
      socket.destroy()
      await checkCleanup(finished.promise)
    } finally {
      socket.destroy()
      server.stop(true)
    }
  }
)

test.skipIf(process.platform !== 'linux')(
  'aborting a commit waiting to install releases staging',
  async () => {
    const id = crypto.randomUUID()
    const frame = (data: object, payload = '', signal?: AbortSignal) =>
      request({
        method: 'PATCH',
        headers: { 'content-type': 'application/vnd.moi.upload' },
        body: JSON.stringify({ id, ...data }) + '\n' + payload,
        signal
      })
    const receipt = await request({ method: 'PUT', body: 'original' })
    const { revision } = await receipt.json()
    expect((await frame({ op: 'chunk', offset: 0 }, 'new')).ok).toBe(true)
    const lock = join(staging, `${key(target)}.lock`)
    await mkdir(lock)
    const controller = new AbortController()
    const response = frame(
      {
        op: 'commit',
        bytes: 3,
        sha256: new Bun.CryptoHasher('sha256').update('new').digest('hex'),
        ifMatch: revision
      },
      '',
      controller.signal
    )
    await waitForWrite()
    controller.abort()
    await Bun.sleep(50)
    await rm(lock, { recursive: true })
    await checkCleanup(response)
  }
)
