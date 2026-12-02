import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Readers see the old file or the complete replacement. The caller owns the directory.
export async function writeCacheFile(dir: string, name: string, data: string | Uint8Array) {
  const temporary = join(dir, `.tmp-${crypto.randomUUID()}`)
  try {
    await writeFile(temporary, data)
    await rename(temporary, join(dir, name))
  } finally {
    await rm(temporary, { force: true })
  }
}
