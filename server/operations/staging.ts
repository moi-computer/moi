import { chmod, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lock } from 'proper-lockfile'

export async function stagingDirectory(kind: 'uploads' | 'rpc' = 'uploads') {
  const directory = join(tmpdir(), `moi-${kind}-${process.getuid?.() ?? 'local'}`)
  const mode = kind === 'rpc' ? 0o711 : 0o700
  await mkdir(directory, { mode, recursive: true })
  const info = await lstat(directory)
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & (0o777 ^ mode)))
  )
    throw new Error('Unsafe upload staging directory')
  return directory
}

export function key(...parts: string[]) {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(parts)).digest('hex')
}

export async function withFileLock<T>(name: string, run: () => Promise<T>) {
  const release = await lock(name, {
    realpath: false,
    retries: { retries: 50, minTimeout: 10, maxTimeout: 100 },
    stale: 30_000
  })
  try {
    return await run()
  } finally {
    await release()
  }
}

const partName = /^[a-f0-9]{64}\.part$/

export async function reserveUpload<T>(directory: string, create: () => Promise<T>) {
  return withFileLock(join(directory, 'reserve'), async () => {
    const entries = await readdir(directory)
    if (entries.filter(name => partName.test(name)).length >= 16) return
    return create()
  })
}

export async function expireUploads(now = Date.now()) {
  const rpc = await stagingDirectory('rpc')
  for (const entry of await readdir(rpc)) {
    if (!/^[a-f0-9-]{36}$/.test(entry)) continue
    const dir = join(rpc, entry)
    try {
      const info = await lstat(dir)
      if (!info.isDirectory() || now - info.mtimeMs < 15 * 60_000) continue
      await chmod(dir, 0o700)
      await rm(dir, { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const directory = await stagingDirectory()
  for (const entry of await readdir(directory)) {
    if (!partName.test(entry)) continue
    const file = join(directory, entry)
    const stale = async () => now - (await lstat(file)).mtimeMs > 10 * 60_000
    try {
      if (await stale())
        await withFileLock(file, async () => {
          if (await stale()) await rm(file)
        })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
