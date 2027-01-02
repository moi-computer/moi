// Local dependency analysis shared by rebuild checks and applet cleanup.
// Each analysis reads files once, follows relative imports only, and is bounded.
// An incomplete scan triggers a rebuild and protects companion server modules during deletion.
import { readdir, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const MODULE_FILE_RE = /\.[mc]?[jt]sx?$/
const TS_ONLY_FILE_RE = /\.[mc]?ts$/
const MAX_REBUILD_SCAN_FILES = 256

type DependencyScan = {
  modules: Set<string>
  complete: boolean
}

// Source module names in a kind's directory: `*.tsx`/`*.ts` minus `.server.ts`
// and minus `_`-prefixed files (`_utils.tsx`) — those are shared modules for
// entries to import, never entry points themselves.
export async function scanSources(sourceDir: string): Promise<string[]> {
  try {
    const entries = await readdir(sourceDir)
    return entries
      .filter(f => /\.(tsx|ts)$/.test(f) && !f.startsWith('_') && !f.endsWith('.server.ts'))
      .map(f => f.replace(/\.tsx?$/, ''))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}

export async function resolveSource(sourceDir: string, name: string): Promise<string | null> {
  for (const ext of ['.tsx', '.ts']) {
    const path = join(sourceDir, `${name}${ext}`)
    if (await Bun.file(path).exists()) return path
  }
  return null
}

// Bun lexes static, re-export, side-effect, and literal dynamic imports.
// Type-only imports are erased; bare package specifiers are outside this local scan.
const IMPORT_SCANNERS = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' })
}
export function scanRelativeImports(source: string, loader: 'ts' | 'tsx' = 'tsx'): string[] | null {
  let imports: { path: string }[]
  try {
    imports = IMPORT_SCANNERS[loader].scanImports(source)
  } catch {
    return null
  }
  return imports.map(i => i.path).filter(p => /^\.\.?\//.test(p))
}

// Stop as soon as a changed file is found when checking an existing bundle.
// Only rebuild checks can bail out early. Deletion needs all reachable imports.
export async function analyzeDependencies(
  entrypoints: Iterable<string>,
  modifiedSince?: number
): Promise<DependencyScan> {
  const scan: DependencyScan = { modules: new Set(), complete: true }
  const queue = [...entrypoints].map(path => resolve(path))
  while (queue.length > 0) {
    const path = queue.pop()!
    if (scan.modules.has(path)) continue
    if (modifiedSince !== undefined && scan.modules.size >= MAX_REBUILD_SCAN_FILES) {
      scan.complete = false
      break
    }
    scan.modules.add(path)
    try {
      const file = Bun.file(path)
      if (!(await file.exists())) {
        scan.complete = false
        continue
      }
      if (modifiedSince !== undefined && file.lastModified >= modifiedSince) {
        scan.complete = false
        break
      }
      if (!MODULE_FILE_RE.test(path)) continue
      const specifiers = scanRelativeImports(
        await file.text(),
        TS_ONLY_FILE_RE.test(path) ? 'ts' : 'tsx'
      )
      if (!specifiers) {
        scan.complete = false
        continue
      }
      for (const specifier of specifiers) {
        const dependency = await resolveModuleImport(dirname(path), specifier)
        if (!dependency) {
          scan.complete = false
          continue
        }
        queue.push(dependency)
      }
    } catch {
      scan.complete = false
    }
  }
  return scan
}

// Include unfinished applets and each applet's companion server module: a
// companion can serve RPC calls without an import in the client source.
export async function analyzeAppletDependencies(
  workspacePath: string,
  exclude: string[] = []
): Promise<DependencyScan> {
  const entrypoints: string[] = []
  for (const kind of ['views', 'widgets']) {
    const directory = join(workspacePath, '.moi', kind)
    for (const name of await scanSources(directory)) {
      for (const extension of ['.tsx', '.ts', '.server.ts']) {
        const path = join(directory, name + extension)
        if (!exclude.includes(path) && (await Bun.file(path).exists())) entrypoints.push(path)
      }
    }
  }
  return analyzeDependencies(entrypoints)
}

// Start from other applets so the applet's own imports don't count against it.
export async function checkAppletImports(workspacePath: string, sources: string[], server: string) {
  const scan = await analyzeAppletDependencies(workspacePath, [...sources, server])
  // A symlink can expose the same file under another name.
  const resolved = await Promise.all(
    [...scan.modules].map(path => realpath(path).catch(() => null))
  )
  const imported = (path: string) => scan.modules.has(path) || resolved.includes(path)
  return {
    entryImported: sources.some(imported),
    serverImported: imported(server),
    complete: scan.complete && !resolved.includes(null)
  }
}

// Extensions Bun appends to an extensionless import, in its own preference
// order (`./data` finds `data.tsx` before `data.ts` before … `data.json`).
// Doubles as the directory-index set: `./helpers` → `helpers/index.jsx`.
const RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json', '.mts', '.cts']

// TypeScript's output-extension rewrite: an import written against the emitted
// file name resolves to the source that produces it. (`.cjs` → `.cts` is
// deliberately absent — Bun doesn't do that one.)
const TS_EXTENSION_REWRITES: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts']
}

// Resolve a relative import to the file the bundler will actually read. This
// mirrors Bun's resolution rather than delegating to `Bun.resolveSync`, which
// memoizes results for the life of the process: in the long-running server it
// keeps handing back the path of a dependency that has since been deleted or
// renamed, which is exactly the case this check has to catch. Every candidate
// is probed against the filesystem, in Bun's order — literal path, TS
// extension rewrite, appended extension, then directory (`package.json` main,
// else `index.*`). Returns null when nothing on disk answers the specifier.
async function resolveModuleImport(dir: string, specifier: string): Promise<string | null> {
  const base = join(dir, specifier)
  const candidates = [base]

  // Extension of the final segment only — a dot in a directory name (`./v1.2/x`)
  // is not one.
  const ext = /\.[^./\\]+$/.exec(base)?.[0] ?? ''
  for (const rewrite of TS_EXTENSION_REWRITES[ext] ?? []) {
    candidates.push(base.slice(0, base.length - ext.length) + rewrite)
  }
  for (const e of RESOLVE_EXTENSIONS) candidates.push(base + e)

  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate
  }

  // Directory import. `package.json` main wins over `index.*`, matching Bun;
  // an unreadable or `main`-less manifest just falls through to the indexes.
  const pkg: unknown = await Bun.file(join(base, 'package.json'))
    .json()
    .catch(() => null)
  const main =
    typeof pkg === 'object' && pkg !== null && 'main' in pkg && typeof pkg.main === 'string'
      ? pkg.main
      : null
  if (main) {
    const mainPath = join(base, main)
    if (await Bun.file(mainPath).exists()) return mainPath
  }
  for (const e of RESOLVE_EXTENSIONS) {
    const index = join(base, `index${e}`)
    if (await Bun.file(index).exists()) return index
  }
  return null
}
