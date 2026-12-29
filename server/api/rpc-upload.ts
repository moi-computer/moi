import busboy from 'busboy'
import { chmodSync, createWriteStream, mkdirSync, rmSync } from 'node:fs'
import { chmod, chown, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'

import { getAppConfig } from '../app-config'
import { callFunction, type RpcFile } from '../applets/functions'
import { stagingDirectory } from '../operations/staging'

const ARG_BYTES = 1_000_000
const FILE_BYTES = 100_000_000
const FRAMING_BYTES = 1_000_000
const BODY_BYTES = FILE_BYTES + 2 * ARG_BYTES + FRAMING_BYTES
const MAX_FILES = 128
const MAX_UPLOADS = 16
const metadataSchema = z
  .array(
    z.strictObject({
      name: z.string(),
      type: z.string().regex(/^[\x20-\x7e]*$/),
      lastModified: z.number().int()
    })
  )
  .min(1)
  .max(MAX_FILES)

export class RpcRequestError extends Error {
  constructor(
    message = 'Invalid or incomplete RPC upload',
    readonly status = 400
  ) {
    super(message)
  }
}

async function* chunks(req: Request, limit: number, signal: AbortSignal) {
  let bytes = 0
  const reader = req.body?.getReader()
  if (!reader) throw new RpcRequestError()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) return
      bytes += value.byteLength
      if (bytes > limit) throw new RpcRequestError('RPC request body too large', 413)
      yield value
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

async function multipart(req: Request, dir: string, signal: AbortSignal) {
  let parser: busboy.Busboy
  try {
    parser = busboy({
      headers: { 'content-type': req.headers.get('content-type')! },
      limits: { fieldSize: ARG_BYTES + 1, parts: MAX_FILES + 3 }
    })
  } catch {
    throw new RpcRequestError()
  }
  let args: string | undefined
  let metadata: string | undefined
  let total = 0
  let bytes = 0
  const paths = new Map<string, string>()
  const writes: Promise<void>[] = []
  let failure: RpcRequestError | undefined
  function fail(error = new RpcRequestError()) {
    failure ??= error
    parser.destroy(error)
  }
  parser.on('partsLimit', () => fail(new RpcRequestError('Too many RPC upload parts', 413)))
  parser.on('field', (key, value, info) => {
    if (info.valueTruncated || Buffer.byteLength(value) > ARG_BYTES)
      return fail(new RpcRequestError('RPC arguments and metadata must each fit in 1 MB', 413))
    if (key === 'args' && args === undefined) args = value
    else if (key === 'metadata' && metadata === undefined) metadata = value
    else fail()
  })
  parser.on('file', (key, stream) => {
    if (!/^file-(0|[1-9]\d*)$/.test(key) || paths.has(key) || paths.size >= MAX_FILES) {
      stream.on('error', () => {})
      return fail()
    }
    const path = join(dir, crypto.randomUUID())
    paths.set(key, path)
    writes.push(
      pipeline(
        stream,
        async function* (source) {
          for await (const chunk of source) {
            bytes += chunk.length
            if (bytes > FILE_BYTES) throw new RpcRequestError('Files exceed 100 MB per call', 413)
            yield chunk
          }
        },
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        { signal }
      ).catch(err => {
        fail(
          err instanceof RpcRequestError ? err : new RpcRequestError('Could not store RPC upload')
        )
      })
    )
  })
  async function* body() {
    for await (const chunk of chunks(req, BODY_BYTES, signal)) {
      total += chunk.byteLength
      yield chunk
    }
  }
  try {
    await pipeline(body(), parser, { signal })
  } catch (err) {
    throw failure ?? (err instanceof RpcRequestError ? err : new RpcRequestError())
  } finally {
    await Promise.all(writes)
  }
  if (failure) throw failure
  if (args === undefined || metadata === undefined) throw new RpcRequestError()
  if (total - bytes - Buffer.byteLength(args) - Buffer.byteLength(metadata) > FRAMING_BYTES)
    throw new RpcRequestError('RPC upload framing too large', 413)
  let files: RpcFile[]
  try {
    const entries = metadataSchema.parse(JSON.parse(metadata))
    if (entries.length !== paths.size) throw new RpcRequestError()
    files = entries.map((entry, i) => {
      const path = paths.get(`file-${i}`)
      if (!path) throw new RpcRequestError()
      return { ...entry, path }
    })
  } catch {
    throw new RpcRequestError()
  }
  return { args, files }
}

async function shareWithWorker(workspacePath: string, dir: string, files: RpcFile[]) {
  if (!getAppConfig().agentLauncher) return
  const { gid } = await stat(workspacePath)
  for (const { path } of files) {
    await chown(path, -1, gid)
    await chmod(path, 0o440)
  }
  await chown(dir, -1, gid)
  await chmod(dir, 0o310)
  await chmod(dirname(dir), 0o711)
}

const activeUploads = new Set<string>()
process.on('exit', () => {
  for (const dir of activeUploads) {
    try {
      chmodSync(dir, 0o700)
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
})

export async function invokeRpc(req: Request, module: string, name: string, workspacePath: string) {
  const upload = /^multipart\/form-data(?:;|$)/i.test(req.headers.get('content-type') ?? '')
  if (Number(req.headers.get('content-length')) > (upload ? BODY_BYTES : ARG_BYTES))
    throw new RpcRequestError('RPC request body too large', 413)
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10 * 60_000)])
  if (!upload) {
    const parts: Uint8Array[] = []
    for await (const chunk of chunks(req, ARG_BYTES, signal)) parts.push(chunk)
    return callFunction(
      module,
      name,
      Buffer.concat(parts).toString(),
      workspacePath,
      undefined,
      signal
    )
  }
  const root = await stagingDirectory('rpc')
  if (activeUploads.size >= MAX_UPLOADS)
    throw new RpcRequestError('Too many active file uploads; try again later', 429)
  const dir = join(root, crypto.randomUUID())
  mkdirSync(dir, { mode: 0o300 })
  activeUploads.add(dir)
  try {
    const { args, files } = await multipart(req, dir, signal)
    await shareWithWorker(workspacePath, dir, files)
    signal.throwIfAborted()
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new RpcRequestError('RPC upload cancelled')), {
        once: true
      })
    })
    return await Promise.race([
      callFunction(module, name, args, workspacePath, files, signal),
      aborted
    ])
  } finally {
    activeUploads.delete(dir)
    await chmod(dir, 0o700)
    await rm(dir, { recursive: true, force: true })
  }
}
