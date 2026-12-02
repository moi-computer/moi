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
import { remoteWorkspaceCache } from './remote-workspace-cache'

type Reference = Pick<WorkspaceEntry, 'id' | 'path'> & { remote: RemoteWorkspaceTarget }

const manifest = z.object({ preview: z.array(z.string()).max(HOME_THUMBNAIL_LIMIT) })
const inFlight = new Map<string, Promise<WorkspacePreview>>()
const imageTypes = new Set(['image/webp', 'image/png', 'image/jpeg'])

function addressOf(ws: Reference) {
  return workspaceAddress(ws.remote.workspace_id, ws.remote.user_id)
}

function preview(ws: Reference, sources: string[]): WorkspacePreview {
  return {
    thumbnails: sources.map(
      source => `/api/workspaces/${ws.id}/remote-thumbnails/${addressOf(ws)}/${source}`
    )
  }
}

export async function readRemoteThumbnails(ws: Reference): Promise<WorkspacePreview> {
  return preview(ws, await remoteWorkspaceCache(ws.path, ws.remote).thumbnailSources())
}

export async function serveRemoteThumbnail(ws: Reference, address: string, source: string) {
  if (address !== addressOf(ws)) return new Response(null, { status: 404 })
  const image = await remoteWorkspaceCache(ws.path, ws.remote).readThumbnail(source)
  return image && imageTypes.has(image.mime)
    ? new Response(image.bytes, {
        headers: {
          'Content-Type': image.mime,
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
  const sources = [...new Set(result.preview)]
  const cache = remoteWorkspaceCache(ws.path, ws.remote)
  const previous = await cache.thumbnailSources()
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
        return [source, { mime, bytes: await readBytes(image, 4 * 1024 * 1024) }] as const
      })
  )

  // A refresh can outlive a leave or a retarget while the owner wakes.
  const current = await getWorkspace(ws.id)
  if (current?.path !== ws.path || !sameRemoteWorkspace(current.remote, ws.remote)) {
    throw new Error('Workspace reference changed')
  }
  await cache.saveThumbnails(sources, new Map(downloads))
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
