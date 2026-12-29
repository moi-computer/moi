import { constants, type BigIntStats } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  type FileHandle
} from 'node:fs/promises'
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

async function copyLinuxAcl(source: number, destination: number) {
  let library
  try {
    const { dlopen } = await import('bun:ffi')
    library = dlopen('libacl.so.1', {
      acl_get_fd: { args: ['int'], returns: 'ptr' },
      acl_set_fd: { args: ['int', 'ptr'], returns: 'int' },
      acl_free: { args: ['ptr'], returns: 'int' }
    })
  } catch {
    return false
  }
  try {
    const acl = library.symbols.acl_get_fd(source)
    if (!acl) return false
    try {
      return library.symbols.acl_set_fd(destination, acl) === 0
    } finally {
      library.symbols.acl_free(acl)
    }
  } finally {
    library.close()
  }
}

async function preserveReplacementMode(target: string, staging: FileHandle) {
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK
  const original = await open(target, constants.O_RDONLY | flags)
  try {
    const info = await original.stat()
    if (!info.isFile()) throw new OperationError('File changed during upload', 409)
    if (process.platform !== 'win32' && info.gid !== (await staging.stat()).gid)
      await staging.chown(-1, info.gid)
    if (process.platform === 'linux' && !(await copyLinuxAcl(original.fd, staging.fd))) {
      const cp = Bun.which('cp', { PATH: '/usr/bin:/bin' }) ?? Bun.which('cp')
      if (!cp)
        throw new OperationError('Install libacl or GNU cp to preserve Linux file permissions', 503)
      const copy = Bun.spawn(
        [
          cp,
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
}

function fileIdentity(info: BigIntStats) {
  return key(...[info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].map(String))
}

async function currentIdentity(target: string) {
  try {
    return fileIdentity(await lstat(target, { bigint: true }))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

async function digestFile(file: FileHandle, signal?: AbortSignal) {
  const hash = new Bun.CryptoHasher('sha256')
  let bytes = 0
  const buffer = Buffer.alloc(256 * 1024)
  while (true) {
    signal?.throwIfAborted()
    const { bytesRead } = await file.read(buffer, 0, buffer.length, bytes)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    bytes += bytesRead
  }
  return { bytes, sha256: hash.digest('hex') }
}

async function fingerprint(target: string, signal?: AbortSignal) {
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fileIdentity(await file.stat({ bigint: true }))
    const { bytes, sha256 } = await digestFile(file, signal)
    if ((await currentIdentity(target)) !== before)
      throw new OperationError('File changed during stat', 409)
    return { bytes, sha256, revision: key(before, sha256) }
  } finally {
    await file.close()
  }
}

export async function statWorkspaceFile(root: string, path: string) {
  try {
    const target = await workspaceFile(root, path)
    return { ok: true, exists: true, ...(await fingerprint(target)) }
  } catch (error) {
    if (error instanceof OperationError && error.status === 404) return { ok: true, exists: false }
    if (error instanceof OperationError && error.status === 400)
      throw new OperationError(error.message, 422)
    throw error
  }
}

type UploadCondition = { bytes: number; sha256: string; ifMatch: string | null }

export async function writeWorkspaceFile(
  root: string,
  path: string,
  body: ReadableStream<Uint8Array>,
  patch?: (source: string) => string,
  condition?: UploadCondition,
  length?: number,
  signal?: AbortSignal
) {
  const target = await workspaceFile(root, path, !patch)
  const directory = await mkdtemp(resolve(dirname(target), '.moi-write-'))
  const temporary = resolve(directory, 'content')
  let staging: FileHandle | undefined
  try {
    const file = await open(temporary, 'wx+', 0o664)
    staging = file
    const hash = new Bun.CryptoHasher('sha256')
    let bytes = 0
    const write = async (chunk: Uint8Array) => {
      signal?.throwIfAborted()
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
      const before = await currentIdentity(target)
      if (condition && (condition.ifMatch === null) !== (before === null))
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
      if (before !== null) await preserveReplacementMode(target, file)
      const staged = await file.stat({ bigint: true })
      const verified = await digestFile(file, signal)
      if (verified.bytes !== bytes || verified.sha256 !== sha256)
        throw new OperationError('Staged file changed during upload', 409)
      await file.close()
      if (
        condition &&
        before !== null &&
        (await fingerprint(target, signal)).revision !== condition.ifMatch
      )
        throw new OperationError('Destination changed during upload', 409)
      if (
        (await workspaceFile(root, path, true)) !== target ||
        (await currentIdentity(target)) !== before ||
        (await currentIdentity(temporary)) !== fileIdentity(staged)
      )
        throw new OperationError('File changed during upload', 409)
      signal?.throwIfAborted()
      await rename(temporary, target)
      const installed = await lstat(target, { bigint: true })
      if (
        installed.ino !== staged.ino ||
        installed.size !== staged.size ||
        installed.mtimeNs !== staged.mtimeNs
      )
        throw new OperationError('File changed after upload', 409)
      return { ok: true, bytes, sha256, revision: key(fileIdentity(installed), sha256) }
    })
  } finally {
    await staging?.close().catch(() => {})
    await rm(directory, { recursive: true, force: true })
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
