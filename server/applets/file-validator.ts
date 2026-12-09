import type { BigIntStats } from 'node:fs'

const RACY_MTIME_WINDOW_NS = 2_000_000_000n

async function hashFile(file: ReturnType<typeof Bun.file>): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha1')
  for await (const chunk of file.stream()) hasher.update(chunk)
  return hasher.digest('hex')
}

// A file rewritten within its timestamp's real resolution keeps the same
// size+mtime, so that pair alone can answer a false 304. While the file is too
// fresh to trust its mtime the ETag also carries a content hash (git's rule for
// racy index entries); older files skip it so large media isn't re-read per request.
export async function fileValidator(
  file: ReturnType<typeof Bun.file>,
  stat: BigIntStats
): Promise<string> {
  const fresh = BigInt(Date.now()) * 1_000_000n - stat.mtimeNs < RACY_MTIME_WINDOW_NS
  return fresh
    ? `"${stat.size}-${stat.mtimeNs}-${await hashFile(file)}"`
    : `"${stat.size}-${stat.mtimeNs}"`
}
