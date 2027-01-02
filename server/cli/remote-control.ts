import { basename } from 'node:path'
import { MAX_ASSET_BYTES } from '@/lib/scratchpad'
import type { ScratchOp, ViewInfo } from '@/lib/types'
import { remoteRequest } from '../remote/client'
import { uploadImage } from '../remote/upload'
import { currentRemoteWorkspace } from '../remote/workspace'
import { requestWorkspace } from '../workspaces/api'
import { cloudRoutes } from '../remote/routes'
import { assembleTabRows } from '../workspaces/tabs'
import { readScratchpadImage, readScratchpadShapes } from '../scratchpad/document'
import type { WorkspaceConfig } from '../workspaces/config'

const { views, config, icon, scratchpadOps } = cloudRoutes
const routes = { views, config, icon, scratchpadOps }

type ScratchCliOp = ScratchOp | { kind: 'read' } | { kind: 'read-image'; name: string }

export async function scratchpadImageBody(op: Extract<ScratchOp, { kind: 'add-image' }>) {
  const file = Bun.file(op.path)
  if (!(await file.exists())) throw new Error('Local image file not found')
  if (file.size === 0) throw new Error('Image file is empty')
  if (file.size > MAX_ASSET_BYTES) throw new Error('Image is too large (max 100 MB)')
  const boundary = crypto.randomUUID()
  const edit = JSON.stringify({ ...op, path: basename(op.path) })
  const prefix = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="op"\r\n\r\n${edit}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="image"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n'
  )
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`)
  const body = file.stream().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start: controller => controller.enqueue(prefix),
      flush: controller => controller.enqueue(suffix)
    })
  )
  return {
    body,
    contentType: `multipart/form-data; boundary=${boundary}`,
    contentLength: String(prefix.length + file.size + suffix.length)
  }
}

// These commands keep parsing, local file IO and output on the caller. Only
// shared data crosses the owner API. Browser rendering stays on visitor control.
export async function remoteControl(
  path: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown> | undefined> {
  if (!['config', 'scratch', 'tabs'].includes(String(payload.type))) return
  const op = payload.op as ScratchCliOp | undefined
  if (payload.type === 'scratch' && op?.kind === 'view') return
  const remote = await currentRemoteWorkspace(path)
  if (!remote) return
  const workspace = { remote }
  const request = (route: keyof typeof routes, init?: RequestInit) =>
    requestWorkspace(routes[route].path(remote), init)
  if (payload.type === 'tabs') {
    const { views }: { views: ViewInfo[] } = await (await request('views')).json()
    return { tabs: assembleTabRows(views) }
  }
  if (payload.type === 'config') {
    if (typeof payload.iconPath === 'string') {
      const file = Bun.file(payload.iconPath)
      if (!(await file.exists())) throw new Error('Local icon file not found')
      return { ok: true, ...(await (await request('icon', { method: 'PUT', body: file })).json()) }
    }
    if (payload.clearIcon) {
      await request('icon', { method: 'DELETE' })
      return { ok: true, clearedIcon: true }
    }
    if (payload.name !== undefined || payload.clearName) {
      const result = await (
        await request('config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: payload.clearName ? null : payload.name })
        })
      ).json()
      return { ...result, ok: true, clearedName: payload.clearName === true }
    }
    const config: WorkspaceConfig = await (await request('config')).json()
    return { ...config, hasIcon: !!config.icon }
  }
  if (!op) throw new Error('Missing scratch operation')
  if (op.kind === 'read') return { shapes: await readScratchpadShapes(workspace) }
  if (op.kind === 'read-image') return readScratchpadImage(workspace, op.name)
  if (op.kind.startsWith('add-') && 'name' in op && !op.name)
    op.name = `s_${crypto.randomUUID().slice(0, 8)}`
  if (op.kind === 'add-image') {
    if (Bun.file(op.path).size > 4_000_000) {
      const result = await uploadImage(op.path, { ...op, path: basename(op.path) }, options =>
        remoteRequest(scratchpadOps.path(remote), { ...options, method: 'POST' })
      )
      return { ok: true, result }
    }
    const response = await remoteRequest(scratchpadOps.path(remote), {
      method: 'POST',
      ...(await scratchpadImageBody(op))
    })
    return { ok: true, result: await response.json() }
  }
  const body = new FormData()
  body.set('op', JSON.stringify(op))
  return {
    ok: true,
    result: await (await request('scratchpadOps', { method: 'POST', body })).json()
  }
}
