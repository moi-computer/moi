import { packagePath } from '../package-paths'
import { mkdir, stat } from 'node:fs/promises'
import { getAppConfig, remoteStoreEnabled } from '../app-config'
import { dirname, join } from 'node:path'

export const BASE_DECLARATION_SOURCE_PATH = packagePath(
  'server',
  'applets',
  'declarations',
  'base.d.ts'
)
export const COLLAB_DECLARATION_SOURCE_PATH = packagePath(
  'server',
  'applets',
  'declarations',
  'collab.d.ts'
)

export type AppletDeclarationFile = 'base.d.ts' | 'collab.d.ts' | 'store.d.ts'

export function appletDeclarationPath(workspacePath: string, file: AppletDeclarationFile): string {
  return join(workspacePath, '.moi', file)
}

async function writeDeclaration(
  workspacePath: string,
  file: AppletDeclarationFile
): Promise<boolean> {
  const sourcePath = packagePath('server', 'applets', 'declarations', file)
  const targetPath = appletDeclarationPath(workspacePath, file)
  const contents = await Bun.file(sourcePath).text()
  const target = Bun.file(targetPath)
  if ((await target.exists()) && (await target.text()) === contents) return false
  await mkdir(dirname(targetPath), { recursive: true })
  await Bun.write(targetPath, contents)
  return true
}

export async function syncAppletDeclarations(
  workspacePath: string
): Promise<AppletDeclarationFile[]> {
  const moiDir = join(workspacePath, '.moi')
  if (!(await stat(moiDir).catch(() => null))?.isDirectory()) return []

  const updated: AppletDeclarationFile[] = []
  if (await writeDeclaration(workspacePath, 'base.d.ts')) updated.push('base.d.ts')

  // Keep existing applets typecheckable when a cloud workspace is opened locally.
  if (
    getAppConfig().environment === 'cloud' ||
    (await Bun.file(appletDeclarationPath(workspacePath, 'collab.d.ts')).exists())
  ) {
    if (await writeDeclaration(workspacePath, 'collab.d.ts')) updated.push('collab.d.ts')
  }
  // Same rule for the experimental remote store.
  if (
    remoteStoreEnabled() ||
    (await Bun.file(appletDeclarationPath(workspacePath, 'store.d.ts')).exists())
  ) {
    if (await writeDeclaration(workspacePath, 'store.d.ts')) updated.push('store.d.ts')
  }
  return updated
}
