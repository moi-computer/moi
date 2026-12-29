import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, stat, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { scratchpadImageBody } from '../cli/remote-control'
import { AssetTooLarge, getScratchpadAssetsDir } from './assets'
import { readScratchpadShapes } from './document'
import { uploadImageFrame, uploadScratchpadAsset, uploadScratchpadEdit } from './upload'
import { uploadImage } from '../remote/upload'

let workspace: string
let dir: string
beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'scratch-upload-'))
  dir = getScratchpadAssetsDir(workspace)
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function request(body: BodyInit, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new Request('http://localhost', { method: 'POST', body, headers, signal })
}

function zeros(size: number) {
  const chunk = new Uint8Array(250_000)
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!size) return controller.close()
      controller.enqueue(chunk.subarray(0, size))
      size -= Math.min(size, chunk.length)
    }
  })
}

test('streams exactly 100 MB without a length and hashes the installed bytes', async () => {
  const { src } = await uploadScratchpadAsset(workspace, request(zeros(100_000_000)))
  const file = Bun.file(join(dir, src.slice(6)))
  expect(file.size).toBe(100_000_000)
  const hash = new Bun.CryptoHasher('sha256')
  for await (const chunk of file.stream()) hash.update(chunk)
  expect(src).toBe(`asset:asset-${hash.digest('hex')}.bin`)
  expect(await readdir(dir)).toEqual([src.slice(6)])
})

test('rejects excess actual bytes despite a low length, and refuses truncated bodies', async () => {
  await expect(
    uploadScratchpadAsset(workspace, request(zeros(100_000_001), { 'content-length': '100000000' }))
  ).rejects.toBeInstanceOf(AssetTooLarge)
  await expect(
    uploadScratchpadAsset(workspace, request(zeros(10), { 'content-length': '11' }))
  ).rejects.toThrow('Incomplete upload')
  expect(await readdir(dir)).toEqual([])
})

test('stages private bytes before EOF and cleans up on cancellation', async () => {
  const abort = new AbortController()
  let pulls = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (++pulls <= 2) return controller.enqueue(new Uint8Array(1024))
      const [name] = await readdir(dir)
      expect(name).toStartWith('.tmp-')
      const staged = await stat(join(dir, name))
      expect(staged.mode & 0o077).toBe(0)
      expect((await stat(join(dir, name, 'asset'))).size).toBeGreaterThan(0)
      abort.abort()
    }
  })
  await expect(uploadScratchpadAsset(workspace, request(body, {}, abort.signal))).rejects.toThrow(
    'abort'
  )
  expect(await readdir(dir)).toEqual([])
})

test('streams a 100 MB CLI image through multipart and Sharp, excluding the framing', async () => {
  const path = join(workspace, 'test.png')
  await sharp({ create: { width: 4, height: 3, channels: 3, background: 'blue' } })
    .png()
    .toFile(path)
  await truncate(path, 100_000_000)
  const op = { kind: 'add-image', name: 'photo', x: 1, y: 2, path } as const
  const { body, contentLength, contentType } = await scratchpadImageBody(op)
  expect(Number(contentLength)).toBeGreaterThan(100_000_000)
  await uploadScratchpadEdit(
    workspace,
    'ws',
    request(body, { 'content-type': contentType, 'content-length': contentLength })
  )
  expect(await readScratchpadShapes(workspace)).toMatchObject([{ id: 'photo', w: 4, h: 3 }])
  expect(await readdir(dir)).toEqual([expect.stringMatching(/^asset-.*\.webp$/)])
  await truncate(path, 100_000_001)
  await expect(scratchpadImageBody(op)).rejects.toThrow('100 MB')
})

test('large signed image edits verify all chunks before running Sharp once', async () => {
  const path = join(workspace, 'framed.png')
  await sharp({ create: { width: 4, height: 3, channels: 3, background: 'red' } })
    .png()
    .toFile(path)
  await truncate(path, 100_000_000)
  const edit = { kind: 'add-image', name: 'framed', x: 0, y: 0, path: 'framed.png' }
  let count = 0
  await uploadImage(path, edit, async options => {
    count++
    expect(options.body instanceof Uint8Array && options.body.length).toBeLessThan(1_001_024)
    return uploadImageFrame(
      workspace,
      'ws',
      new Request('http://local', { method: 'POST', body: options.body })
    )
  })
  expect(count).toBe(101)
  expect(await readScratchpadShapes(workspace)).toMatchObject([{ id: 'framed', w: 4, h: 3 }])
})

test('invalid images and incomplete multipart bodies do not publish assets or edit the canvas', async () => {
  const data = new FormData()
  data.set('op', JSON.stringify({ kind: 'add-image', name: 'bad', path: 'bad.png', x: 1, y: 1 }))
  data.set('image', new Blob(['not an image']), 'bad.png')
  const form = request(data)
  const headers = { 'content-type': form.headers.get('content-type')! }
  const bytes = await form.bytes()
  for (const payload of [bytes, bytes.subarray(0, -10)]) {
    await expect(uploadScratchpadEdit(workspace, 'ws', request(payload, headers))).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
    expect(await readScratchpadShapes(workspace)).toEqual([])
  }
})

test('accepts multipart split between the two closing dashes', async () => {
  const form = new FormData()
  form.set('op', JSON.stringify({ kind: 'add-text', name: 'note', x: 1, y: 2, text: 'Hi' }))
  const full = request(form)
  const headers = { 'content-type': full.headers.get('content-type')! }
  const bytes = await full.bytes()
  const split = bytes.lastIndexOf(45)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, split))
      controller.enqueue(bytes.subarray(split))
      controller.close()
    }
  })
  await uploadScratchpadEdit(workspace, 'ws', request(body, headers))
  expect(await readScratchpadShapes(workspace)).toMatchObject([{ id: 'note' }])
})

test('rejects an unknown-length multipart image one byte over the limit', async () => {
  const body = zeros(100_000_001).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(controller) {
        controller.enqueue(
          Buffer.from(
            '--test\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\n\r\n'
          )
        )
      },
      flush(controller) {
        controller.enqueue(Buffer.from('\r\n--test--\r\n'))
      }
    })
  )
  await expect(
    uploadScratchpadEdit(
      workspace,
      'ws',
      request(body, { 'content-type': 'multipart/form-data; boundary=test' })
    )
  ).rejects.toBeInstanceOf(AssetTooLarge)
  expect(await readdir(dir)).toEqual([])
})
