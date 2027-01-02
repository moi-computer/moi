import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { analyzeAppletDependencies, analyzeDependencies } from '../applets/dependencies'
import { deleteAppletSourceFiles } from '../applets/applet-source'

let workspace: string

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'moi-dependencies-'))
})

afterEach(() => rm(workspace, { recursive: true, force: true }))

async function seed(path: string, source = 'export const value = 1'): Promise<string> {
  const absolute = join(workspace, '.moi', path)
  await Bun.write(absolute, source)
  return absolute
}

async function exists(path: string): Promise<boolean> {
  return Bun.file(join(workspace, '.moi', path)).exists()
}

test('analyzes one module or all applets, including cycles, assets and companion server modules', async () => {
  const entry = await seed('views/cards.tsx', "export * from '../lib/a'")
  const a = await seed('lib/a.ts', "export * from './b'; import './rows.json'")
  const b = await seed('lib/b.ts', "export * from './a'")
  const rows = await seed('lib/rows.json', '[]')
  const server = await seed('views/cards.server.ts')
  const widget = await seed('widgets/clock.tsx', "export * from '../lib/a'")
  const orphan = await seed('views/_orphan.ts')

  const single = await analyzeDependencies([entry])
  expect(single.complete).toBe(true)
  expect(single.modules).toEqual(new Set([entry, a, b, rows]))

  const all = await analyzeAppletDependencies(workspace)
  expect(all.complete).toBe(true)
  expect(all.modules).toEqual(new Set([entry, server, widget, a, b, rows]))
  expect(all.modules.has(orphan)).toBe(false)
})

test('a changed entry stops the rebuild check before reading its dependencies', async () => {
  const entry = await seed('views/cards.tsx', "export * from '../lib/a'")
  await seed('lib/a.ts')
  await utimes(entry, 10, 10)
  const scan = await analyzeDependencies([entry], 9_000)
  expect(scan.complete).toBe(false)
  expect(scan.modules.size).toBe(1)
})

test.each(['view', 'widget'] as const)('deleting a %s keeps all imported helpers', async kind => {
  const dir = `${kind}s`
  await seed(`${dir}/cards.tsx`, "export * from './_private'")
  await seed(`${dir}/_private.ts`, "export * from '../lib/utils'")
  await seed('lib/utils.ts')
  await seed(`${dir}/cards.server.ts`, "export * from '../lib/db'")
  await seed('lib/db.ts')

  await deleteAppletSourceFiles(workspace, kind, 'cards')

  expect(await exists(`${dir}/cards.tsx`)).toBe(false)
  expect(await exists(`${dir}/cards.server.ts`)).toBe(false)
  expect(await exists(`${dir}/_private.ts`)).toBe(true)
  expect(await exists('lib/utils.ts')).toBe(true)
  expect(await exists('lib/db.ts')).toBe(true)
})

test('keeps a companion imported by another applet’s server module', async () => {
  await seed('views/cards.tsx')
  await seed('views/cards.server.ts')
  await seed('widgets/other.tsx')
  await seed('widgets/other.server.ts', "export * from '../views/cards.server'")

  await deleteAppletSourceFiles(workspace, 'view', 'cards')

  expect(await exists('views/cards.tsx')).toBe(false)
  expect(await exists('views/cards.server.ts')).toBe(true)
})

test('keeps a companion imported through a symlink', async () => {
  await seed('views/cards.tsx')
  const server = await seed('views/cards.server.ts')
  await symlink(server, join(workspace, '.moi', 'views', '_alias.ts'))
  await seed('views/other.tsx', "export * from './_alias'")

  await deleteAppletSourceFiles(workspace, 'view', 'cards')

  expect(await exists('views/cards.server.ts')).toBe(true)
})

for (const source of ["export * from './missing'", 'import { from']) {
  test(`keeps the companion when another applet cannot be analyzed: ${source}`, async () => {
    await seed('views/cards.tsx')
    await seed('views/cards.server.ts')
    await seed('widgets/unfinished.tsx', source)

    expect((await analyzeAppletDependencies(workspace)).complete).toBe(false)
    await deleteAppletSourceFiles(workspace, 'view', 'cards')

    expect(await exists('views/cards.tsx')).toBe(false)
    expect(await exists('views/cards.server.ts')).toBe(true)
  })
}

test('only rebuild checks stop at the scan limit, deletion still sees deep imports', async () => {
  await seed('views/cards.tsx')
  const widget = await seed('widgets/other.tsx', "export * from '../lib/helper0'")
  await Promise.all(
    Array.from({ length: 260 }, (_, i) =>
      seed(
        `lib/helper${i}.ts`,
        i < 259 ? `export * from './helper${i + 1}'` : "export * from '../views/cards'"
      )
    )
  )

  const scan = await analyzeDependencies([widget], Number.MAX_SAFE_INTEGER)
  expect(scan.complete).toBe(false)
  expect(scan.modules.size).toBe(256)
  await expect(deleteAppletSourceFiles(workspace, 'view', 'cards')).rejects.toThrow(
    'Another applet imports'
  )
  expect(await exists('views/cards.tsx')).toBe(true)
})
