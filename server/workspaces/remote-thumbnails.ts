import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import {
  sameRemoteWorkspace,
  workspaceAddress,
  type RemoteWorkspaceTarget
} from '@/lib/workspace-config'
import type { WorkspaceEntry, WorkspacePreview } from '@/lib/types'
import { remoteRequest } from '../remote/client'
import { cloudRoutes } from '../remote/routes'
import { HOME_THUMBNAIL_LIMIT } from './layout'
import { getWorkspace } from './registry'

type Reference = Pick<WorkspaceEntry, 'id' | 'path'> & { remote: RemoteWorkspaceTarget }

const manifest = z.union([
  z.object({ preview: z.array(z.string()).max(HOME_THUMBNAIL_LIMIT) }),
  z.object({ thumbnails: z.array(z.unknown()) })
])
const inFlight = new Map<string, Promise<WorkspacePreview>>()
const imageTypes = new Set(['image/webp', 'image/png', 'image/jpeg'])

function cachePath(ws: Reference) {
  return join(ws.path, '.moi', '.cache', 'remote-thumbnails.sqlite')
}

function addressOf(ws: Reference) {
  return workspaceAddress(ws.remote.workspace_id, ws.remote.user_id)
}

function cachedSources(ws: Reference): string[] {
  const path = cachePath(ws)
  if (!existsSync(path)) return []
  using db = new Database(path, { readonly: true })
  return db
    .query<{ source: string }, [string]>(
      'SELECT source FROM thumbnails WHERE address = ? ORDER BY position'
    )
    .all(addressOf(ws))
    .map(row => row.source)
}

function preview(ws: Reference, sources: string[]): WorkspacePreview {
  return {
    thumbnails: sources.map(
      source => `/api/workspaces/${ws.id}/remote-thumbnails/${addressOf(ws)}/${source}`
    )
  }
}

export function readRemoteThumbnails(ws: Reference): WorkspacePreview {
  // A broken derived cache must not break the workspace list.
  try {
    return preview(ws, cachedSources(ws))
  } catch {
    return { thumbnails: [] }
  }
}

export function serveRemoteThumbnail(ws: Reference, address: string, source: string) {
  const path = cachePath(ws)
  if (address !== addressOf(ws) || !existsSync(path)) return new Response(null, { status: 404 })
  using db = new Database(path, { readonly: true })
  const row = db
    .query<{ mime: string; image: Uint8Array<ArrayBuffer> }, [string, string]>(
      'SELECT mime, image FROM thumbnails WHERE address = ? AND source = ?'
    )
    .get(address, source)
  return row && imageTypes.has(row.mime)
    ? new Response(row.image, {
        headers: {
          'Content-Type': row.mime,
          'Cache-Control': 'private, max-age=604800, immutable',
          'X-Content-Type-Options': 'nosniff'
        }
      })
    : new Response(null, { status: 404 })
}

async function readBytes(response: Response, limit: number) {
  if (!response.body) throw new Error('Missing thumbnail response')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error('Thumbnail response too large')
    chunks.push(chunk)
  }
  if (!size) throw new Error('Empty thumbnail response')
  return Buffer.concat(chunks, size)
}

async function refresh(ws: Reference) {
  const opts = { signal: AbortSignal.timeout(60_000) }
  const response = await remoteRequest(cloudRoutes.homeThumbnails.path(ws.remote), opts)
  const result = manifest.parse(JSON.parse((await readBytes(response, 16 * 1024)).toString()))
  // Older owners ignore the home query and return their capture records.
  if (!('preview' in result)) return readRemoteThumbnails(ws)
  const sources = [...new Set(result.preview)]
  const previous = cachedSources(ws)
  if (sources.length === previous.length && sources.every((src, i) => src === previous[i])) {
    return preview(ws, previous)
  }

  const downloads = await Promise.all(
    sources
      .filter(src => !previous.includes(src))
      .map(async source => {
        const image = await remoteRequest(cloudRoutes.thumbnail.path(ws.remote, source), opts)
        const mime = image.headers.get('content-type') ?? ''
        if (!imageTypes.has(mime)) {
          await image.body?.cancel()
          throw new Error('Unexpected thumbnail format')
        }
        return { source, mime, bytes: await readBytes(image, 4 * 1024 * 1024) }
      })
  )

  // A refresh can outlive a leave or a retarget while the owner wakes.
  const current = await getWorkspace(ws.id)
  if (current?.path !== ws.path || !sameRemoteWorkspace(current.remote, ws.remote)) {
    throw new Error('Workspace reference changed')
  }
  const path = cachePath(ws)
  await mkdir(dirname(path)).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  using db = new Database(path, { create: true })
  db.run(
    'CREATE TABLE IF NOT EXISTS thumbnails (address TEXT, source TEXT, position INTEGER, mime TEXT, image BLOB, PRIMARY KEY(address, source))'
  )
  // Commit images and order together. A failed download leaves the last complete stack intact.
  db.transaction(() => {
    const address = addressOf(ws)
    db.run('UPDATE thumbnails SET position = -1')
    for (const { source, mime, bytes } of downloads) {
      db.run(
        'INSERT OR REPLACE INTO thumbnails(address, source, mime, image) VALUES (?, ?, ?, ?)',
        [address, source, mime, bytes]
      )
    }
    sources.forEach((src, i) =>
      db.run('UPDATE thumbnails SET position = ? WHERE address = ? AND source = ?', [
        i,
        address,
        src
      ])
    )
    db.run('DELETE FROM thumbnails WHERE position = -1')
  })()
  return preview(ws, sources)
}

export function refreshRemoteThumbnails(ws: Reference): Promise<WorkspacePreview> {
  const key = JSON.stringify([ws.path, addressOf(ws)])
  const running = inFlight.get(key)
  if (running) return running
  const promise = refresh(ws).finally(() => inFlight.delete(key))
  inFlight.set(key, promise)
  return promise
}
