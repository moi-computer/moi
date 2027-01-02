import type { ServerEvent } from '@/lib/events'
import type { RemoteWorkspaceTarget } from '@/lib/workspace-config'
import { existsSync } from 'node:fs'

import type { CompiledView, ViewConfig, ViewInfo, WorkspaceEntry, WorkspaceRole } from '@/lib/types'

import { syncAppletLogAfterBuild } from './log'
import {
  buildApplets,
  getAppletPaths,
  listBuilt,
  listBuiltEntries,
  scanSources,
  serveApplet
} from './'
import { serializeWorkspaceBundle } from './bundle-queue'
import { reloadModules } from './functions'
import {
  completeViewBuild,
  getPendingView,
  listPendingViews,
  PendingViewError
} from '../sessions/pending-views'
import { cloudRoutes } from '../remote/routes'
import { requestWorkspace } from '../workspaces/api'
import { harnessFor } from '../harness/registry'
import { archiveViewSessions } from '../sessions/archive'
import { updateWorkspaceState, type WorkspaceRef } from '../workspace-state'
import { isWorkspaceTabId, viewTabId } from '@/lib/workspace-tabs'
import { setViewSourceTitle } from './config'
import { deleteAppletSourceFiles, readViewSource, AppletMutationError } from './applet-source'

// The view applet kind. Sources in `.moi/views/`, compiled output + manifest in
// `.moi/.build/views/`; the shared mechanics live in `applets/index.ts`. Manifest
// shape: `{ config: { <name>: ViewConfig }, order: [<name>, …] }`. `order` is the nav
// tab order — first-seen (creation) order, persisted so it's stable across
// rebuilds (the filesystem can't recover creation order).
type ViewManifest = {
  config: Record<string, ViewConfig>
  order: string[]
}

async function readManifest(workspacePath: string): Promise<ViewManifest> {
  const { manifestPath } = getAppletPaths(workspacePath, 'view')
  try {
    const data = JSON.parse(await Bun.file(manifestPath).text())
    return { config: data.config ?? {}, order: Array.isArray(data.order) ? data.order : [] }
  } catch {
    return { config: {}, order: [] }
  }
}

async function writeManifest(workspacePath: string, manifest: ViewManifest): Promise<void> {
  const { manifestPath } = getAppletPaths(workspacePath, 'view')
  await Bun.write(manifestPath, JSON.stringify(manifest, null, 2))
}

// Keep existing order, drop deleted names, append newly-seen names in scan
// order — so a view holds its tab position once it first appears. Exported for
// testing.
export function reconcileOrder(prevOrder: string[], names: string[]): string[] {
  const present = new Set(names)
  const kept = prevOrder.filter(n => present.has(n))
  const keptSet = new Set(kept)
  const appended = names.filter(n => !keptSet.has(n))
  return [...kept, ...appended]
}

export type ViewBuildResult = {
  name: string
  status: 'built' | 'skipped' | 'failed'
  error?: string
  serverModules?: string[]
  config?: ViewConfig | null
}

export async function buildAllViews(
  workspacePath: string,
  force = false,
  target?: string
): Promise<ViewBuildResult[]> {
  const { names, results, ms } = await buildApplets<ViewConfig>(
    workspacePath,
    'view',
    force,
    target
  )

  const manifest = await readManifest(workspacePath)
  for (const r of results) {
    if (r.status === 'built') manifest.config[r.name] = r.config ?? {}
  }
  for (const key of Object.keys(manifest.config)) {
    if (!names.includes(key)) delete manifest.config[key]
  }
  manifest.order = reconcileOrder(manifest.order, names)
  // Persist only when there's a build dir to hold the manifest — see the note in
  // `widgets.ts`. Keeps an applet-less workspace a no-op on disk.
  const { buildDir } = getAppletPaths(workspacePath, 'view')
  if (existsSync(buildDir)) await writeManifest(workspacePath, manifest)

  const builtCount = results.filter(r => r.status === 'built').length
  const failed = results.filter(r => r.status === 'failed')
  console.log(
    `[bundle] ${builtCount}/${names.length} views built in ${ms}ms` +
      (failed.length ? `, ${failed.length} failed` : '') +
      (force ? ' (forced)' : '')
  )
  for (const r of failed) {
    console.error(`[bundle] ${r.name}:\n${r.error}`)
  }

  return results
}

function listBuiltViews(workspacePath: string): Promise<string[]> {
  const { buildDir } = getAppletPaths(workspacePath, 'view')
  return listBuilt(buildDir)
}

// Built views in manifest order, with `title` resolved (falls back to the id).
export async function listCompiledViews(workspacePath: string): Promise<CompiledView[]> {
  const { buildDir } = getAppletPaths(workspacePath, 'view')
  const [built, manifest] = await Promise.all([
    listBuiltEntries(buildDir),
    readManifest(workspacePath)
  ])
  const builtById = new Map(built.map(entry => [entry.id, entry]))
  // Manifest order first (filtered to what's actually built), then any built
  // view missing from order (shouldn't happen, but never drop a real bundle).
  const ordered = [
    ...manifest.order.flatMap(id => {
      const entry = builtById.get(id)
      return entry ? [entry] : []
    }),
    ...built.filter(({ id }) => !manifest.order.includes(id))
  ]
  return ordered.map(({ id, revision }) => {
    const raw = manifest.config[id] ?? {}
    const icon = typeof raw.icon === 'string' && raw.icon ? raw.icon : undefined
    const requiredEnv = Array.isArray(raw.requiredEnv) ? raw.requiredEnv : undefined
    return {
      id,
      status: 'compiled',
      revision,
      title: raw.title || id,
      ...(icon ? { icon } : {}),
      ...(requiredEnv ? { requiredEnv } : {})
    }
  })
}

export async function hasViewId(workspacePath: string, viewId: string): Promise<boolean> {
  const { sourceDir } = getAppletPaths(workspacePath, 'view')
  const [sources, built] = await Promise.all([
    scanSources(sourceDir),
    listBuiltViews(workspacePath)
  ])
  return sources.includes(viewId) || built.includes(viewId)
}

// Env keys declared via view `config.requiredEnv`, keyed to the view ids that
// asked. Merged with the widget map in the env API's "required" view.
export async function collectViewRequiredEnv(
  workspacePath: string
): Promise<Record<string, string[]>> {
  const { config } = await readManifest(workspacePath)
  const out: Record<string, string[]> = {}
  for (const [id, cfg] of Object.entries(config)) {
    if (!Array.isArray(cfg.requiredEnv)) continue
    for (const key of cfg.requiredEnv) {
      ;(out[key] ??= []).push(id)
    }
  }
  return out
}

export async function getWorkspaceViews(ws: WorkspaceRef): Promise<ViewInfo[]> {
  const compiled = await listCompiledViews(ws.path)
  const ids = new Set(compiled.map(view => view.id))
  const pending = (await listPendingViews(ws)).filter(view => !ids.has(view.id))
  return [...compiled, ...pending]
}

// The API lists compiled views only; clients read pending views from the
// workspace state, which `personal-state:changed` keeps current.
export async function listViews(workspacePath: string): Promise<Response> {
  return Response.json({ views: await listCompiledViews(workspacePath) })
}

export async function handleBundleViews(
  publish: (msg: ServerEvent) => void,
  workspaceId: string,
  workspacePath: string,
  force = false,
  target?: string
) {
  const before = await readManifest(workspacePath)
  const beforeBuilt = new Set(await listBuiltViews(workspacePath))
  const results = await buildAllViews(workspacePath, force, target)
  const after = await readManifest(workspacePath)
  const afterBuilt = new Set(await listBuiltViews(workspacePath))

  // Keep the applet error journal honest: record build failures, clear entries
  // superseded by a successful rebuild (see docs/self-correction.md).
  syncAppletLogAfterBuild(workspacePath, 'view', results)

  const orderChanged = before.order.join('\0') !== after.order.join('\0')
  const membershipChanged =
    beforeBuilt.size !== afterBuilt.size ||
    [...beforeBuilt].some(n => !afterBuilt.has(n)) ||
    [...afterBuilt].some(n => !beforeBuilt.has(n))

  const listChanged = results.some(r => r.status === 'built') || orderChanged || membershipChanged
  const views = listChanged ? await listCompiledViews(workspacePath) : []

  // Replace the worker before announcing the builds: an applet reloads on its
  // event and must reach the new server code, which also opens its stores again.
  const changedServerModules = new Set(
    results.flatMap(r => (r.status === 'built' ? (r.serverModules ?? []) : []))
  )
  if (changedServerModules.size > 0) {
    reloadModules([...changedServerModules], workspacePath)
  }

  // Each build is announced before the list that names it. A browser reloads a
  // view on its event and again when a list names a build it has not loaded, so
  // the other order would reload an open view twice.
  for (const r of results) {
    if (r.status !== 'built') continue
    const revision = views.find(view => view.id === r.name)?.revision
    publish({ type: 'view:changed', workspaceId, name: r.name, ...(revision ? { revision } : {}) })
  }
  if (listChanged) publish({ type: 'views-list:changed', workspaceId, views })

  for (const r of results) {
    if (r.status === 'built') {
      await completeViewBuild(
        { id: workspaceId, path: workspacePath },
        r.name,
        views.find(view => view.id === r.name)
      )
    }
  }

  return results
}

export async function updateViewTitle(
  publish: (msg: ServerEvent) => void,
  workspaceId: string,
  workspacePath: string,
  viewId: string,
  title: string
): Promise<CompiledView> {
  return serializeWorkspaceBundle(workspacePath, async () => {
    const current = (await listCompiledViews(workspacePath)).find(view => view.id === viewId)
    if (!current) throw new AppletMutationError('View not found', 404)
    if (current.title === title) return current

    const source = await readViewSource(workspacePath, viewId)
    if (!source) throw new AppletMutationError('View source not found', 409)

    let updated: string
    try {
      updated = setViewSourceTitle(source.source, title)
    } catch (error) {
      throw new AppletMutationError(
        error instanceof Error ? error.message : 'Could not update the view title',
        409
      )
    }
    if (updated === source.source) return current

    await Bun.write(source.path, updated)
    try {
      // A rename changed this entry; rebuild only it and leave pending views alone.
      const results = await handleBundleViews(publish, workspaceId, workspacePath, true, viewId)
      const result = results.find(candidate => candidate.name === viewId)
      if (result?.status !== 'built') {
        throw new AppletMutationError(result?.error ?? 'Could not rebuild the renamed view', 422)
      }

      const renamed = (await listCompiledViews(workspacePath)).find(view => view.id === viewId)
      if (!renamed) {
        throw new AppletMutationError('Renamed view was not found after rebuilding', 422)
      }
      return renamed
    } catch (error) {
      // An agent may have edited or removed the source while the build ran.
      if (
        (await Bun.file(source.path)
          .text()
          .catch(() => null)) === updated
      ) {
        await Bun.write(source.path, source.source)
      }
      throw error
    }
  })
}

async function deleteRemoteView(remote: RemoteWorkspaceTarget, viewId: string) {
  const url = cloudRoutes.deleteView.path(remote, viewId)
  try {
    await requestWorkspace(url, { method: 'DELETE' })
  } catch {
    throw new AppletMutationError(
      'Couldn’t delete the view in the shared workspace. Try again.',
      502
    )
  }
}

// A collaborator's pending views, chats and tabs live on their own Moi. Here
// they may only remove the source an unfinished build left in the shared
// folder, never a view the owner is drafting or building under the same ID.
async function deleteUnfinishedSharedSource(ws: WorkspaceEntry, viewId: string) {
  if (ws.remote || (await getPendingView(ws, viewId))) return
  const { sourceDir } = getAppletPaths(ws.path, 'view')
  if ((await scanSources(sourceDir)).includes(viewId))
    await deleteAppletSourceFiles(ws.path, 'view', viewId)
}

export function deleteView(
  publish: (msg: ServerEvent) => void,
  ws: WorkspaceEntry,
  viewId: string,
  role: WorkspaceRole = 'owner'
): Promise<void> {
  const { id: workspaceId, path } = ws
  // Check inside the bundle queue. If the build finished first, delete its output too.
  return serializeWorkspaceBundle(path, async () => {
    const tab = viewTabId(viewId)
    if (!isWorkspaceTabId(tab)) throw new AppletMutationError('Invalid view ID', 404)
    const compiled = !ws.remote && (await listBuiltViews(path)).includes(viewId)
    if (role === 'collaborator' && !compiled) return deleteUnfinishedSharedSource(ws, viewId)
    const pending = await getPendingView(ws, viewId)
    if (!ws.remote && !pending && !compiled) throw new AppletMutationError('View not found', 404)
    if (pending?.status === 'starting')
      throw new PendingViewError('A starting view can only be closed', 409)

    const stopAndArchive = async () => {
      const builder = pending?.buildSessionId
      if (builder && ws.harness) await harnessFor(ws).interrupt(ws.id, builder)
      // Keep the visitor's chats available until the owner confirms deletion.
      if (ws.remote && (!pending || pending.status === 'submitted'))
        await deleteRemoteView(ws.remote, viewId)
      await archiveViewSessions(ws, viewId, builder)
    }
    if (!ws.remote && (compiled || pending?.status === 'submitted')) {
      await deleteAppletSourceFiles(path, 'view', viewId, stopAndArchive)
    } else {
      await stopAndArchive()
    }

    await updateWorkspaceState(ws, draft => {
      delete draft.pendingViews[viewId]
      delete draft.selected[tab]
      if (draft.openTabs) draft.openTabs = draft.openTabs.filter(item => item !== tab)
    })
    if (!compiled) return

    reloadModules([`views/${viewId}`], path)
    publish({ type: 'view:deleted', workspaceId, name: viewId })
    publish({ type: 'workspace-config:changed', workspaceId })
    await handleBundleViews(publish, workspaceId, path, false, viewId)
  })
}

export function serveView(
  name: string,
  file: string,
  workspacePath: string,
  apiBase: string,
  ifNoneMatch?: string,
  revision?: string
): Promise<Response> {
  return serveApplet('view', name, file, workspacePath, apiBase, ifNoneMatch, revision)
}
