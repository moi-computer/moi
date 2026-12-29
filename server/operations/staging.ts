import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lock } from 'proper-lockfile'

export async function stagingDirectory() {
  const directory = join(tmpdir(), `moi-uploads-${process.getuid?.() ?? 'local'}`)
  await mkdir(directory, { mode: 0o700, recursive: true })
  const info = await lstat(directory)
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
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
