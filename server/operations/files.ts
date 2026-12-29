import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { key, stagingDirectory, withFileLock } from './staging'

export class OperationError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
  }
}

export const MAX_FILE_BYTES = 100_000_000
function inside(root: string, path: string) {
  const rel = relative(root, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
export async function workspaceFile(root: string, path: string, create = false): Promise<string> {
  if (
    !path ||
    isAbsolute(path) ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.split('/').some(p => p === '..' || p === '.')
  )
    throw new OperationError('Use a file path relative to the workspace')
  root = await realpath(root)
  const target = resolve(root, path)
  if (!inside(root, target)) throw new OperationError('File is outside the workspace')
  let current = root
  const parts = relative(root, target).split(sep)
  for (const [i, part] of parts.entries()) {
    current = resolve(current, part)
    try {
      const info = await lstat(current)
      // Reject symlinks even if currently pointing inside: no check/use redirect.
      if (info.isSymbolicLink()) throw new OperationError('Symbolic links are not supported')
      if (i < parts.length - 1 && !info.isDirectory())
        throw new OperationError('Parent is not a directory')
      if (i === parts.length - 1 && !info.isFile()) throw new OperationError('Path is not a file')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (!create) throw new OperationError('File not found', 404)
      if (i < parts.length - 1) {
        try {
          await mkdir(current)
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
            !(await lstat(current)).isDirectory()
          )
            throw error
        }
      }
    }
  }
  return target
}

export async function workerAccess(root: string, path: string) {
  try {
    await access(await workspaceFile(root, path), constants.R_OK)
    return { readable: true }
  } catch (error) {
    if (error instanceof OperationError && error.status === 404)
      return { readable: false, error: 'ENOENT' }
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENOENT')
      return { readable: false, error: code }
    throw error
  }
}

export async function preserveReplacementMode(target: string, temporary: string) {
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK
  const staging = await open(temporary, constants.O_WRONLY | flags)
  try {
    const original = await open(target, constants.O_RDONLY | flags).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      }
    )
    if (!original) {
      await staging.chmod(0o664 & ~process.umask())
      return
    }
    try {
      const info = await original.stat()
      if (!info.isFile()) throw new OperationError('File changed during upload', 409)
      if (process.platform === 'linux') {
        const copy = Bun.spawn(
          [
            '/usr/bin/cp',
            '--attributes-only',
            '--preserve=mode',
            '-L',
            '--',
            '/proc/self/fd/3',
            '/proc/self/fd/4'
          ],
          {
            stdio: ['ignore', 'ignore', 'ignore', original.fd, staging.fd]
          }
        )
        if (await copy.exited) throw new OperationError('Cannot preserve file permissions', 403)
      }
      await staging.chmod(info.mode & 0o777)
    } finally {
      await original.close()
    }
  } finally {
    await staging.close()
  }
}

function revision(info: BigIntStats) {
  return key(...[info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].map(String))
}

async function currentRevision(target: string) {
  try {
    return revision(await lstat(target, { bigint: true }))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

export async function statWorkspaceFile(root: string, path: string) {
  let target: string
  try {
    target = await workspaceFile(root, path)
  } catch (error) {
    if (error instanceof OperationError && error.status === 404) return { ok: true, exists: false }
    throw error
  }
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = revision(await file.stat({ bigint: true }))
    const hash = new Bun.CryptoHasher('sha256')
    let bytes = 0
    const buffer = Buffer.alloc(256 * 1024)
    while (true) {
      const { bytesRead } = await file.read(buffer)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead))
      bytes += bytesRead
    }
    if ((await currentRevision(target)) !== before)
      throw new OperationError('File changed during stat', 409)
    return { ok: true, exists: true, bytes, sha256: hash.digest('hex'), revision: before }
  } finally {
    await file.close()
  }
}

type UploadCondition = { bytes: number; sha256: string; ifMatch: string | null }

export async function writeWorkspaceFile(
  root: string,
  path: string,
  body: ReadableStream<Uint8Array>,
  patch?: (source: string) => string,
  condition?: UploadCondition,
  length?: number
) {
  const target = await workspaceFile(root, path, !patch)
  const temporary = resolve(dirname(target), `.moi-write-${crypto.randomUUID()}`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    const hash = new Bun.CryptoHasher('sha256')
    let bytes = 0
    const write = async (chunk: Uint8Array) => {
      bytes += chunk.byteLength
      if (bytes > MAX_FILE_BYTES)
        throw new OperationError('Files can be up to 100 MB (100,000,000 bytes)', 413)
      hash.update(chunk)
      await file.writeFile(chunk)
    }
    if (!patch) {
      for await (const chunk of body) await write(chunk)
      if (length !== undefined && bytes !== length) throw new OperationError('Incomplete upload')
    }
    return await withFileLock(resolve(await stagingDirectory(), key(target)), async () => {
      if ((await workspaceFile(root, path, !patch)) !== target)
        throw new OperationError('File changed during upload', 409)
      const before = await currentRevision(target)
      if (condition && condition.ifMatch !== before)
        throw new OperationError('Destination changed during upload', 409)
      if (patch) {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(
          await Bun.file(target).arrayBuffer()
        )
        await write(Buffer.from(patch(source)))
      }
      const sha256 = hash.digest('hex')
      if (condition && (condition.bytes !== bytes || condition.sha256 !== sha256))
        throw new OperationError('Upload size or digest mismatch', 422)
      await preserveReplacementMode(target, temporary)
      const staged = await file.stat({ bigint: true })
      await file.close()
      if (
        (await workspaceFile(root, path, true)) !== target ||
        (await currentRevision(target)) !== before ||
        (await currentRevision(temporary)) !== revision(staged)
      )
        throw new OperationError('File changed during upload', 409)
      await rename(temporary, target)
      const installed = await lstat(target, { bigint: true })
      if (
        installed.ino !== staged.ino ||
        installed.size !== staged.size ||
        installed.mtimeNs !== staged.mtimeNs
      )
        throw new OperationError('File changed after upload', 409)
      return { ok: true, bytes, sha256, revision: revision(installed) }
    })
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}

/** Apply an exact unified diff to this file. No fuzzy matching or shell execution. */
export function applyUnifiedPatch(source: string, patch: string): string {
  const original = source ? source.split('\n') : []
  if (source.endsWith('\n')) original.pop()
  const output: string[] = []
  const lines = patch.split('\n')
  let cursor = 0,
    hunks = 0,
    newline = source.endsWith('\n')
  for (let i = 0; i < lines.length; i++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(lines[i]!)
    if (!header) {
      if (lines[i] === '' || lines[i]?.startsWith('--- ') || lines[i]?.startsWith('+++ ')) continue
      throw new OperationError('Expected a unified diff', 422)
    }
    hunks++
    const oldCount = Number(header[2] ?? 1),
      newCount = Number(header[4] ?? 1)
    const start = Number(header[1]) - (oldCount ? 1 : 0)
    if (start < cursor || start > original.length)
      throw new OperationError('Patch does not match the file', 409)
    output.push(...original.slice(cursor, start))
    cursor = start
    if (Number(header[3]) - (newCount ? 1 : 0) !== output.length)
      throw new OperationError('Invalid patch position', 422)
    let removed = 0,
      added = 0
    while (removed < oldCount || added < newCount) {
      const line = lines[++i]
      if (line === undefined) throw new OperationError('Incomplete patch', 422)
      const prefix = line[0],
        value = line.slice(1)
      if (prefix === ' ' || prefix === '-') {
        if (original[cursor++] !== value)
          throw new OperationError('Patch does not match the file', 409)
        removed++
      }
      if (prefix === ' ' || prefix === '+') {
        output.push(value)
        added++
        newline = true
      }
      if (![' ', '+', '-'].includes(prefix ?? '') || removed > oldCount || added > newCount)
        throw new OperationError('Invalid patch hunk', 422)
      if (lines[i + 1] === '\\ No newline at end of file') {
        if (prefix !== '-') newline = false
        i++
      }
    }
  }
  if (!hunks) throw new OperationError('Patch has no hunks', 422)
  if (cursor < original.length) newline = source.endsWith('\n')
  output.push(...original.slice(cursor))
  return output.join('\n') + (output.length && newline ? '\n' : '')
}
