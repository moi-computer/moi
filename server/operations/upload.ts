import { constants } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { MAX_FILE_BYTES, OperationError, statWorkspaceFile, writeWorkspaceFile } from './files'
import { key, reserveUpload, stagingDirectory, withFileLock } from './staging'

const id = z.string().uuid()
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const size = z.number().int().nonnegative()
const header = z.discriminatedUnion('op', [
  z.object({ op: z.literal('image'), id, bytes: size, sha256: digest, edit: z.unknown() }).strict(),
  z.object({ op: z.literal('stat') }).strict(),
  z.object({ op: z.literal('abort'), id }).strict(),
  z.object({ op: z.literal('chunk'), id, offset: size }).strict(),
  z
    .object({
      op: z.literal('commit'),
      id,
      bytes: size,
      sha256: digest,
      ifMatch: digest.nullable()
    })
    .strict()
])

async function frame(request: Request) {
  const chunks: Uint8Array[] = []
  let length = 0
  if (!request.body) throw new OperationError('Missing upload body')
  for await (const chunk of request.body) {
    length += chunk.length
    if (length > 4_001_024) throw new OperationError('Upload chunk exceeds 4 MB', 413)
    chunks.push(chunk)
  }
  const declared = request.headers.get('content-length')
  if (declared !== null && Number(declared) !== length)
    throw new OperationError('Incomplete upload')
  const data = Buffer.concat(chunks)
  const end = data.indexOf(10)
  if (end < 0 || end >= 1024) throw new OperationError('Invalid upload header')
  const command = header.parse(JSON.parse(data.toString('utf8', 0, end)))
  const bytes = data.subarray(end + 1)
  if (bytes.length > 4_000_000) throw new OperationError('Upload chunk exceeds 4 MB', 413)
  if (command.op !== 'chunk' && bytes.length) throw new OperationError('Unexpected upload data')
  return { command, bytes }
}

type ImageConsumer = (edit: unknown, stagedPath: string) => Promise<unknown>

export async function handleUpload(root: string, path: string | ImageConsumer, request: Request) {
  const { command, bytes } = await frame(request)
  if (command.op === 'stat') {
    if (typeof path !== 'string') throw new OperationError('Invalid image upload')
    return Response.json(await statWorkspaceFile(root, path))
  }
  const scope = typeof path === 'string' ? path : '\0image'
  const directory = await stagingDirectory()
  const part = join(directory, `${key(root, scope, command.id)}.part`)
  return withFileLock(part, async () => {
    if (command.op === 'chunk') {
      if (command.offset + bytes.length > MAX_FILE_BYTES) {
        await rm(part, { force: true })
        throw new OperationError('Files can be up to 100 MB (100,000,000 bytes)', 413)
      }
      const flags = command.offset === 0 ? constants.O_CREAT | constants.O_EXCL : constants.O_APPEND
      const openPart = () =>
        open(part, flags | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600).catch(error => {
          if (error.code === 'EEXIST' || error.code === 'ENOENT')
            throw new OperationError('Upload expired or offset changed', 409)
          throw error
        })
      const file =
        command.offset === 0 ? await reserveUpload(directory, openPart) : await openPart()
      if (!file) throw new OperationError('Too many uploads in progress; try again later', 429)
      try {
        if ((await file.stat()).size !== command.offset)
          throw new OperationError('Upload offset changed', 409)
        await file.writeFile(bytes)
        return Response.json({ ok: true, bytes: command.offset + bytes.length })
      } finally {
        await file.close()
      }
    }
    try {
      if (command.op === 'abort') return Response.json({ ok: true })
      const staged = Bun.file(part)
      if (!(await staged.exists())) throw new OperationError('Upload expired', 409)
      if (command.bytes > MAX_FILE_BYTES) throw new OperationError('Files can be up to 100 MB', 413)
      if (typeof path !== 'string') {
        if (command.op !== 'image' || !command.bytes || command.bytes !== staged.size)
          throw new OperationError('Incomplete image upload')
        const hash = new Bun.CryptoHasher('sha256')
        for await (const chunk of staged.stream()) hash.update(chunk)
        if (hash.digest('hex') !== command.sha256) throw new OperationError('Image digest mismatch')
        return Response.json(await path(command.edit, part))
      }
      if (command.op !== 'commit') throw new OperationError('Invalid file upload')
      return Response.json(
        await writeWorkspaceFile(
          root,
          path,
          staged.stream(),
          undefined,
          command,
          undefined,
          request.signal
        )
      )
    } finally {
      await rm(part, { force: true })
    }
  })
}
