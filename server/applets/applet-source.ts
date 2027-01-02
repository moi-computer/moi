import type { AppletKind } from '@/lib/types'
import { realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { checkAppletImports } from './dependencies'

type ViewSource = {
  path: string
  source: string
}

export async function readViewSource(
  workspacePath: string,
  viewId: string
): Promise<ViewSource | null> {
  const directory = join(workspacePath, '.moi', 'views')
  for (const extension of ['.tsx', '.ts']) {
    const path = join(directory, `${viewId}${extension}`)
    const file = Bun.file(path)
    if (await file.exists()) return { path, source: await file.text() }
  }
  return null
}

export class AppletMutationError extends Error {
  constructor(
    message: string,
    public status: 404 | 409 | 422 | 502
  ) {
    super(message)
    this.name = 'AppletMutationError'
  }
}

export async function deleteAppletSourceFiles(
  workspacePath: string,
  kind: AppletKind,
  id: string,
  beforeDelete?: () => Promise<void>
): Promise<void> {
  const workspaceRoot = await realpath(workspacePath)
  const moiRoot = join(workspaceRoot, '.moi')
  const directory = join(moiRoot, `${kind}s`)
  if ((await realpath(directory).catch(() => directory)) !== directory) {
    throw new AppletMutationError(
      'Cannot delete source files through a linked applet directory',
      409
    )
  }
  const sources = ['tsx', 'ts'].map(extension => join(directory, `${id}.${extension}`))
  const server = join(directory, `${id}.server.ts`)
  const imports = await checkAppletImports(workspaceRoot, sources, server).catch(() => {
    throw new AppletMutationError(`Couldn’t check whether other applets import this ${kind}.`, 409)
  })
  if (imports.entryImported) {
    throw new AppletMutationError(
      `Another applet imports this ${kind}. Remove that import before deleting it.`,
      409
    )
  }
  if (imports.complete && !imports.serverImported) sources.push(server)

  await beforeDelete?.()
  await Promise.all(sources.map(path => rm(path, { force: true })))
}
