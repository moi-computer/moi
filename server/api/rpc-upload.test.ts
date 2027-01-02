import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { parse, stringify } from 'devalue'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { restartWorker } from '../applets/functions'
import { rpc } from '../applets/runtime/rpc'
import { DEFAULT_REGISTRY_PATH, registerWorkspace, setRegistryPath } from '../workspaces/registry'
import { DEFAULT_WORKSPACE_STATE_ROOT, setWorkspaceStateRoot } from '../workspace-state'
import { api } from './index'
import { invokeRpc } from './rpc-upload'

let root: string
let workspace: string
let endpoint: string
let server: Bun.Server<undefined>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'moi-upload-test-'))
  workspace = join(root, 'workspace')
  await mkdir(join(workspace, '.moi'), { recursive: true })
  await writeFile(
    join(workspace, '.moi', 'example.server.ts'),
    `
    let calls = 0
    let previous
    export async function count() { return calls }
    export async function delayed(id, file) {
      previous = file
      await Bun.write(id + '.started', 'started')
      while (!(await Bun.file(id + '.release').exists())) await Bun.sleep(10)
      await Bun.write(id + '.result', await file.text())
      return true
    }
    export async function expired() {
      try { await previous.text(); return false } catch { return true }
    }
    export async function inspect(id, file, options) {
      calls++
      previous = file
      if (id === 'fail') throw new Error('Rejected by app')
      const hash = new Bun.CryptoHasher('sha256')
      for await (const chunk of file.stream()) hash.update(chunk)
      return { id, real: file instanceof File, name: file.name, size: file.size, type: file.type,
        modified: file.lastModified, hash: hash.digest('hex'), repeated: file === options?.again,
        empty: await options?.empty?.text(), flag: options?.flag }
    }
  `
  )
  setRegistryPath(join(root, 'workspaces.json'))
  setWorkspaceStateRoot(join(root, 'state'))
  const { id } = await registerWorkspace(workspace, { harness: 'codex' })
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 104_000_000,
    fetch: req => api.fetch(req)
  })
  endpoint = `${server.url}api/workspaces/${id}/rpc/example/`
})

afterAll(async () => {
  server.stop(true)
  restartWorker(workspace)
  setRegistryPath(DEFAULT_REGISTRY_PATH)
  setWorkspaceStateRoot(DEFAULT_WORKSPACE_STATE_ROOT)
  await rm(root, { recursive: true, force: true })
})

async function invoke(name: string, ...args: unknown[]) {
  const original = globalThis.fetch
  try {
    globalThis.fetch = Object.assign(
      (_url: RequestInfo | URL, init?: RequestInit) => original(endpoint + name, init),
      { preconnect: original.preconnect }
    )
    return await rpc('example', name)(...args)
  } finally {
    globalThis.fetch = original
  }
}

test('browser RPC preserves nested, repeated, empty and binary files through HTTP and the worker', async () => {
  const data = new Uint8Array(1_200_001).map((_, i) => i % 251)
  const file = new File([data], '../π"receipt.txt', { type: 'text/plain', lastModified: 123456789 })
  expect(
    await invoke('inspect', 'receipt', file, {
      again: file,
      empty: new File([], 'empty'),
      flag: true
    })
  ).toEqual({
    id: 'receipt',
    real: true,
    name: file.name,
    size: data.length,
    type: file.type,
    modified: file.lastModified,
    hash: new Bun.CryptoHasher('sha256').update(data).digest('hex'),
    repeated: true,
    empty: '',
    flag: true
  })
  expect(await invoke('expired')).toBe(true)
  const count = Number(await invoke('count'))
  await expect(invoke('inspect', 'fail', file)).rejects.toThrow('Rejected by app')
  expect(await invoke('count')).toBe(count + 1)
  expect(await invoke('expired')).toBe(true)
})

const args = '[[1,2],"id",["MoiFile",3],"0"]'
const metadata = JSON.stringify([{ name: 'input', type: '', lastModified: 0 }])

for (const cause of ['disconnect', 'timeout']) {
  test(`a dispatched upload remains readable after ${cause} until the worker replies`, async () => {
    const form = new FormData()
    const id = join(workspace, cause)
    form.append('args', args.replace('"id"', JSON.stringify(id)))
    form.append('metadata', metadata)
    form.append('file-0', new File(['attachment'], 'input'))
    const controller = new AbortController()
    const request = new Request(endpoint + 'delayed', {
      method: 'POST',
      body: form,
      signal: controller.signal
    })
    const timers = spyOn(globalThis, 'setTimeout')
    const response = invokeRpc(request, 'example', 'delayed', workspace).catch(error => error)
    try {
      for (let i = 0; i < 200 && !(await Bun.file(id + '.started').exists()); i++)
        await Bun.sleep(10)
      expect(await Bun.file(id + '.started').exists()).toBe(true)
      if (cause === 'disconnect') controller.abort()
      else {
        const timeout = timers.mock.calls.find(([, ms]) => ms === 30_000)
        expect(timeout).toBeDefined()
        timeout![0]()
        expect(await response).toMatchObject({
          message: 'Function call timed out: example/delayed'
        })
      }
    } finally {
      timers.mockRestore()
      await Bun.write(id + '.release', 'release')
    }
    if (cause === 'disconnect') expect(parse(await response)).toBe(true)
    for (let i = 0; i < 200 && !(await invoke('expired')); i++) await Bun.sleep(10)
    expect(await invoke('expired')).toBe(true)
    expect(await Bun.file(id + '.result').text()).toBe('attachment')
  })
}

test('invalid references, duplicate parts, missing bytes and oversized arguments never invoke the function', async () => {
  const before = await invoke('count')
  for (const [reference, parts, status, info] of [
    ['0', 0, 400],
    ['0', 2, 400],
    ['../path', 1, 400],
    ['1', 1, 400],
    ['00', 1, 400],
    [
      '0',
      1,
      400,
      JSON.stringify([{ name: 'input', type: '', lastModified: 0, path: '/not-an-upload' }])
    ],
    ['0'.repeat(1_000_001), 1, 413]
  ] as const) {
    const form = new FormData()
    form.append('args', args.replace('"0"', JSON.stringify(reference)))
    form.append('metadata', info ?? metadata)
    for (let i = 0; i < parts; i++) form.append('file-0', new File(['abc'], 'input'))
    const response = await fetch(endpoint + 'inspect', { method: 'POST', body: form })
    expect(response.status).toBe(status)
  }
  for (const [body, status] of [
    [args, 400],
    [stringify(['x'.repeat(1_000_001)]), 413]
  ] as const) {
    const response = await api.request(endpoint + 'inspect', { method: 'POST', body })
    expect(response.status).toBe(status)
  }
  expect(await invoke('count')).toBe(before)
})

test('aborting an unfinished upload cancels the request stream before dispatch', async () => {
  const before = await invoke('count')
  const abort = new AbortController()
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          '--boundary\r\nContent-Disposition: form-data; name="file-0"; filename="input"\r\n\r\nabc'
        )
      )
    },
    pull() {
      setTimeout(() => abort.abort(), 10)
    },
    cancel() {
      cancelled = true
    }
  })
  const response = await api.request(endpoint + 'inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=boundary' },
    body,
    signal: abort.signal
  })
  expect(response.status).toBe(400)
  expect(cancelled).toBe(true)
  expect(await invoke('count')).toBe(before)
})

function largeBody(bytes: number, complete: boolean) {
  const hash = new Bun.CryptoHasher('sha256')
  const split = bytes === 100_000_001
  async function* parts() {
    const encoded = split ? '[[1,2,4],"id",["MoiFile",3],"0",["MoiFile",5],"1"]' : args
    const info = split
      ? JSON.stringify([...JSON.parse(metadata), ...JSON.parse(metadata)])
      : metadata
    yield `--boundary\r\nContent-Disposition: form-data; name="args"\r\n\r\n${encoded}\r\n`
    yield `--boundary\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n${info}\r\n`
    if (split) {
      yield '--boundary\r\nContent-Disposition: form-data; name="file-1"; filename="other"\r\n\r\nx\r\n'
      bytes--
    }
    yield '--boundary\r\nContent-Disposition: form-data; name="file-0"; filename="input"\r\n\r\n'
    while (bytes > 0) {
      const chunk = new Uint8Array(Math.min(256_000, bytes)).fill(bytes % 251)
      hash.update(chunk)
      bytes -= chunk.length
      yield chunk
    }
    if (complete) yield '\r\n--boundary--\r\n'
  }
  const source = parts()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await source.next()
      if (done) controller.close()
      else controller.enqueue(typeof value === 'string' ? new TextEncoder().encode(value) : value)
    }
  })
  return { hash, body }
}

test('accepts exactly 100 MB, rejects an extra byte or an interrupted transfer', async () => {
  const before = Number(await invoke('count'))
  for (const [size, complete, status] of [
    [100_000_000, true, 200],
    [100_000_001, true, 413],
    [500_000, false, 400]
  ] as const) {
    const { hash, body } = largeBody(size, complete)
    const response = await fetch(endpoint + 'inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=boundary' },
      body
    })
    expect(response.status).toBe(status)
    if (response.ok)
      expect(parse(await response.text())).toMatchObject({ size, hash: hash.digest('hex') })
  }
  expect(await invoke('count')).toBe(before + 1)
}, 30_000)
