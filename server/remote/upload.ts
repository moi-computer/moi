import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { RemoteOperationError, type RemoteRequestOptions } from './client'

export const maxFileUploadBytes = 100_000_000
const fileChunkBytes = 4_000_000
const imageChunkBytes = 1_000_000
const hex = z.string().regex(/^[a-f0-9]{64}$/)
const receipt = z.object({
  ok: z.literal(true),
  bytes: z.number().int().nonnegative(),
  sha256: hex,
  revision: hex
})
const metadata = z.discriminatedUnion('exists', [
  z.object({ ok: z.literal(true), exists: z.literal(false) }),
  receipt.extend({ exists: z.literal(true) })
])
const progress = receipt.pick({ ok: true, bytes: true })
const conflict = () => new Error('Upload conflict — check the remote file and reconcile changes')
const unknownOutcome = () =>
  new Error('Upload outcome unknown — check moi remote stat <destination> --json before retrying')
const changed = () => new Error('Local source changed during upload — check the file and try again')
const oversized = () =>
  new Error('File exceeds 100 MB (100,000,000 bytes) — split or compress it before uploading')

type RequestFile = (options: RemoteRequestOptions) => Promise<Response>

async function send(request: RequestFile, header: object, data?: Uint8Array) {
  const line = new TextEncoder().encode(JSON.stringify(header) + '\n')
  const body = new Uint8Array(line.length + (data?.length ?? 0))
  body.set(line)
  if (data) body.set(data, line.length)
  const response = await request({
    method: 'PATCH',
    contentType: 'application/vnd.moi.upload',
    body,
    signal: AbortSignal.timeout(data ? 90_000 : 30_000)
  })
  return response.json()
}

export async function remoteFileStat(request: RequestFile) {
  try {
    const result = metadata.safeParse(await send(request, { op: 'stat' }))
    if (result.success) return result.data
  } catch (error) {
    if (error instanceof RemoteOperationError && error.status === 422)
      throw new Error(
        'Invalid remote file path — choose a file inside the workspace, not a directory or symbolic link'
      )
    if (error instanceof RemoteOperationError && error.status === 404)
      throw new Error('Remote workspace unavailable — check the link and your access')
    if (!(error instanceof RemoteOperationError && [400, 405, 415].includes(error.status)))
      throw error
  }
  throw new Error(
    'Cannot verify remote file metadata — update Moi on the workspace owner’s machine'
  )
}

async function sourceVersion(path: string) {
  if (path === '-') return
  const file = await stat(path, { bigint: true })
  if (!file.isFile()) throw new Error('Supply a regular file or use - to pipe bytes on stdin')
  if (file.size > maxFileUploadBytes) throw oversized()
  return {
    size: Number(file.size),
    id: `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`
  }
}

async function* chunks(path: string, chunkBytes: number) {
  const stream = path === '-' ? Bun.stdin.stream() : Bun.file(path).stream()
  const buffer = new Uint8Array(chunkBytes)
  let used = 0,
    total = 0
  for await (const bytes of stream) {
    total += bytes.length
    if (total > maxFileUploadBytes) throw oversized()
    for (let start = 0; start < bytes.length; ) {
      const length = Math.min(bytes.length - start, chunkBytes - used)
      buffer.set(bytes.subarray(start, start + length), used)
      used += length
      start += length
      if (used === chunkBytes) {
        yield buffer
        used = 0
      }
    }
  }
  if (used || !total) yield buffer.subarray(0, used)
}

function checkFailure(error: unknown) {
  if (!(error instanceof RemoteOperationError)) return
  if (error.status === 409 || error.status === 412) throw conflict()
  if (error.status === 413) throw oversized()
  if (error.status < 500 && error.status !== 408) throw error
}

async function stage(path: string, request: RequestFile, id: string, chunkBytes: number) {
  const hash = new Bun.CryptoHasher('sha256')
  let bytes = 0
  let pending: Promise<boolean> = Promise.resolve(true)
  let failure: unknown
  try {
    for await (const data of chunks(path, chunkBytes)) {
      hash.update(data)
      if (await pending) {
        const end = bytes + data.length
        pending = send(request, { op: 'chunk', id, offset: bytes }, data)
          .then(reply => {
            const result = progress.safeParse(reply)
            return result.success && result.data.bytes === end
          })
          .catch(error => {
            failure = error
            return false
          })
      } else checkFailure(failure)
      bytes += data.length
    }
    const ready = await pending
    if (!ready) checkFailure(failure)
    return { bytes, sha256: hash.digest('hex'), ready }
  } finally {
    await pending
  }
}

export async function uploadImage(path: string, edit: object, request: RequestFile) {
  const version = await sourceVersion(path)
  if (!version?.size) throw new Error('Image file is empty')
  const id = crypto.randomUUID()
  try {
    const { bytes, sha256, ready } = await stage(path, request, id, imageChunkBytes)
    if (!ready) throw new Error('Image transfer interrupted')
    if (bytes !== version.size || (await sourceVersion(path))?.id !== version.id) throw changed()
    return await send(request, { op: 'image', id, bytes, sha256, edit })
  } catch (error) {
    await send(request, { op: 'abort', id }).catch(() => {})
    throw error
  }
}

export async function uploadFile(path: string, request: RequestFile, condition?: string | null) {
  const version = await sourceVersion(path)
  const original = await remoteFileStat(request)
  const ifMatch = original.exists ? original.revision : null
  if (condition !== undefined && condition !== ifMatch) throw conflict()
  let expected: string | undefined
  let commitAttempted = false
  for (let attempt = 0; ; attempt++) {
    const id = crypto.randomUUID()
    let committed = false
    try {
      const { bytes, sha256, ready } = await stage(path, request, id, fileChunkBytes)
      if (
        (version && (bytes !== version.size || (await sourceVersion(path))?.id !== version.id)) ||
        (expected && expected !== sha256)
      )
        throw changed()
      expected = sha256
      if (ready) {
        commitAttempted = true
        try {
          const reply = receipt.safeParse(
            await send(request, { op: 'commit', id, bytes, sha256, ifMatch })
          )
          if (reply.success && reply.data.bytes === bytes && reply.data.sha256 === sha256) {
            committed = true
            return reply.data
          }
        } catch (error) {
          checkFailure(error)
        }
      }
      const current = await remoteFileStat(request).catch(() => {
        throw unknownOutcome()
      })
      if (commitAttempted && current.exists && current.bytes === bytes && current.sha256 === sha256)
        return receipt.parse(current)
      if ((current.exists ? current.revision : null) !== ifMatch) throw conflict()
      if (attempt || !version) throw unknownOutcome()
    } finally {
      if (!committed) await send(request, { op: 'abort', id }).catch(() => {})
    }
    if ((await sourceVersion(path))?.id !== version.id) throw changed()
  }
}
