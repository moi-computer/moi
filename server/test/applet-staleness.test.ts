import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'path'

import { buildApplets, scanSources } from '../applets'
import { scanRelativeImports } from '../applets/dependencies'
import { buildApplet, writeSyntheticTailwindCss } from '../applets/build-applet'

// Entry-point and staleness rules for the applet build loop: `_`-prefixed
// files are shared modules (never entries), and a bundle goes stale when
// anything in its local import graph changes — not just the entry source.
// The dependency tests run real Bun.build compiles against a temp workspace.

const FIXTURES = join(import.meta.dir, '__fixtures__')

// Same first-Bun.build-under-`bun test` quirk as build-applet.test.ts — swallow
// one throwaway build so every real test starts from the working state.
beforeAll(async () => {
  await buildApplet(join(FIXTURES, 'hello.tsx')).catch(() => {})
})

let WS: string
beforeEach(() => {
  WS = mkdtempSync(join(import.meta.dir, 'moi-stale-'))
})
afterEach(() => {
  rmSync(WS, { recursive: true, force: true })
})

function seed(rel: string, contents: string): string {
  const path = join(WS, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  return path
}

async function build() {
  const { results } = await buildApplets(WS, 'widget', false)
  return results
}

describe('underscore-prefixed shared modules', () => {
  test('scanSources skips _-prefixed files', async () => {
    seed('.moi/widgets/clock.tsx', 'export default function Clock() { return null }')
    seed('.moi/widgets/_utils.ts', 'export const x = 1')
    seed('.moi/widgets/_shared.tsx', 'export const y = 2')
    seed('.moi/widgets/clock.server.ts', 'export async function f() {}')
    expect(await scanSources(join(WS, '.moi', 'widgets'))).toEqual(['clock'])
  })

  test('a previously built _-named applet is pruned, not rebuilt', async () => {
    // Before the underscore convention, `_shared.tsx` would have compiled as
    // its own widget. Now it's a shared module: it is not an entry, and its
    // leftover build dir is swept as an orphan.
    seed('.moi/widgets/_shared.tsx', 'export default function S() { return null }')
    const orphan = join(WS, '.moi', '.build', 'widgets', '_shared')
    mkdirSync(orphan, { recursive: true })
    writeFileSync(join(orphan, 'index.js'), '//')

    const { names, results } = await buildApplets(WS, 'widget', false)
    expect(names).toEqual([])
    expect(results).toEqual([])
    expect(existsSync(orphan)).toBe(false)
  })
})

describe('scanRelativeImports', () => {
  test('catches static, re-export, side-effect, and dynamic relative imports', () => {
    const src = [
      `import { a } from './_utils'`,
      `export * from '../lib/shared'`,
      `export { b } from './re-export'`,
      `import './side-effect'`,
      `const lazy = await import('./panels/heavy')`
    ].join('\n')
    expect(scanRelativeImports(src)).toEqual([
      './_utils',
      '../lib/shared',
      './re-export',
      './side-effect',
      './panels/heavy'
    ])
  })

  test('reports every kind of relative import, skipping only bare specifiers', () => {
    // Assets, `.server` stubs, and JSON are dependencies like any other — the
    // staleness walk resolves each and treats non-modules as leaves, so they
    // need no scanner of their own.
    const src = [
      `import React from 'react'`,
      `import { getData } from './data.server'`,
      `import logo from './logo.png'`,
      `import rows from './rows.json'`,
      `import './styles.css'`,
      `import { helper } from './helper'`
    ].join('\n')
    expect(scanRelativeImports(src)).toEqual([
      './data.server',
      './logo.png',
      './rows.json',
      './styles.css',
      './helper'
    ])
  })

  test('lexes real syntax — comments, strings, and type-only imports never count', () => {
    const src = [
      `// import { ghost } from './commented-out'`,
      `const s = "import { x } from './in-a-string'"`,
      `import type { T } from './types-only'`,
      `import { real } from './real'`
    ].join('\n')
    expect(scanRelativeImports(src)).toEqual(['./real'])
  })

  test('a file that fails to lex reports unknown imports', () => {
    expect(scanRelativeImports(`import { from`)).toBeNull()
  })

  test('the ts loader handles angle-bracket casts tsx cannot', () => {
    const src = [`const v = <string>window.name`, `import { q } from './cast-file'`].join('\n')
    expect(scanRelativeImports(src, 'ts')).toEqual(['./cast-file'])
  })
})

describe('dependency staleness', () => {
  const WIDGET = [
    `import { label } from './_utils'`,
    `export default function Clock() { return <div>{label}</div> }`
  ].join('\n')
  const UTILS = [`import { deep } from '../lib/deep'`, `export const label = 'clock ' + deep`].join(
    '\n'
  )
  const DEEP = `export const deep = 'deep-value'`

  function seedGraph() {
    seed('.moi/widgets/clock.tsx', WIDGET)
    seed('.moi/widgets/_utils.ts', UTILS)
    seed('.moi/lib/deep.ts', DEEP)
  }

  test('compiles legacy group and peer utilities without universal subjects', async () => {
    const group = 'group-has-data-[size=lg]/avatar-group'
    const peer = 'peer-has-checked'
    const src = seed(
      '.moi/widgets/avatars.tsx',
      `export default () => <div className="${group}:size-10 ${peer}:hidden" />`
    )
    const { js } = await buildApplet(src, join(WS, '.moi'))
    expect(js).toMatch(/:has\(\[data-size=[^)]*\]\) :where\(\.group-has-data-/)
    expect(js).toContain(':has(:checked) ~ :where(.peer-has-checked')
    expect(js).not.toMatch(/:has\([^)]*\) (?:~ )?\*\)/)
  })

  test('only opts ordinary widgets into shared rules, not scope copies or authored scope literals', async () => {
    const widget = async (name: string, source: string) => {
      const entry = seed(`.moi/widgets/${name}.tsx`, source)
      return (await buildApplet(entry, join(WS, '.moi'))).js
    }
    const basic = await widget('basic', `export default () => <div className="gap-2 shadow-md"/>`)
    expect(basic).toContain('export const __moiWidgetScope = "basic"')
    expect(basic).toContain('widgets/basic')
    expect(basic).not.toContain('@property --shimmer-angle')
    seed(
      '.moi/ui/portal.tsx',
      `export default () => <div data-applet="widgets/menu" className="contents"/>`
    )
    const menu = await widget(
      'menu',
      `export default () => <button onClick={() => import('../ui/portal')}/>`
    )
    expect(menu).not.toContain('__moiWidgetScope')
    expect(menu).toContain('widgets/menu')
    const copy = await widget(
      'copy',
      `export default () => <div>{document.body.dataset.applet}</div>`
    )
    expect(copy).not.toContain('__moiWidgetScope')
    seed(
      '.moi/widgets/caption.css',
      `.label::before { content: '[data-applet="widgets/caption"]' }`
    )
    const caption = await widget(
      'caption',
      `import './caption.css'; export default () => <span className="label"/>`
    )
    expect(caption).not.toContain('__moiWidgetScope')
  })

  test('parallel batches can read the same Tailwind entry through a symlinked root', async () => {
    const root = join(WS, '.moi')
    const alias = join(WS, 'alias')
    mkdirSync(root)
    symlinkSync(root, alias, 'dir')
    const expected = join(realpathSync(root), '.build', 'tailwind', 'entry.css')
    for (let round = 0; round < 8; round++) {
      await Promise.all(
        Array.from({ length: 32 }, async (_, i) => {
          const entry = await writeSyntheticTailwindCss(i % 2 ? alias : root)
          expect(entry).toBe(expected)
          expect(await Bun.file(entry).text()).toContain('tailwindcss/utilities.css')
        })
      )
    }
  })

  test('concurrent sibling entries only emit utilities from their own module graphs', async () => {
    seed(
      '.moi/widgets/first.tsx',
      `import { width } from '../ui/label'
       export default () => <div className={width} onClick={() => import('./_later')} />`
    )
    seed('.moi/ui/label.ts', `export const width = 'w-[701px]'`)
    seed('.moi/widgets/_later.tsx', `export default () => <div className="w-[702px]" />`)
    seed('.moi/widgets/second.tsx', `export default () => <div className="w-[703px]" />`)
    seed('.moi/.build/views/cached/index.js', `const stale = "w-[704px]"`)

    const results = await build()
    expect(results.map(result => result.status)).toEqual(['built', 'built'])
    const bundle = (name: string) =>
      Bun.file(join(WS, '.moi', '.build', 'widgets', name, 'index.js')).text()
    const first = await bundle('first')
    const second = await bundle('second')
    expect(first).toContain('width: 701px;')
    expect(first).toContain('width: 702px;')
    expect(first).not.toContain('width: 703px;')
    expect(second).toContain('width: 703px;')
    expect(second).not.toContain('width: 702px;')
    expect(second).not.toContain('width: 701px;')
    expect(first + second).not.toContain('width: 704px;')
  })

  test('changes and deletions in nested stylesheet imports invalidate only their consumers', async () => {
    seed('.moi/widgets/label.tsx', `import './label.css'; export default () => <div />`)
    seed('.moi/widgets/label.css', `@import '../ui/theme.css';`)
    seed('.moi/ui/theme.css', `@import url('./colors.css') layer(theme);`)
    const colors = seed('.moi/ui/colors.css', `.label { color: red }`)
    seed('.moi/widgets/other.tsx', 'export default () => <div />')
    const statuses = async () =>
      Object.fromEntries((await build()).map(result => [result.name, result.status]))

    expect(await statuses()).toEqual({ label: 'built', other: 'built' })
    expect(await statuses()).toEqual({ label: 'skipped', other: 'skipped' })
    writeFileSync(colors, `.label { color: blue }`)
    expect(await statuses()).toEqual({ label: 'built', other: 'skipped' })
    rmSync(colors)
    expect(await statuses()).toEqual({ label: 'failed', other: 'skipped' })
  })

  test('tracks local stylesheets inlined by Tailwind before Bun sees the imports', async () => {
    seed('.moi/widgets/label.tsx', `import './label.css'; export default () => <div />`)
    seed(
      '.moi/widgets/label.css',
      `@reference '../ui/theme.css'; @import '../ui/text.css'; .label { @apply flex; }`
    )
    seed('.moi/ui/theme.css', `@theme { --color-label: red; }`)
    seed('.moi/ui/text.css', `@import './colors.css' layer(components);`)
    const colors = seed('.moi/ui/colors.css', `.label { color: red }`)
    expect((await build())[0].status).toBe('built')
    expect((await build())[0].status).toBe('skipped')
    writeFileSync(colors, `.label { color: blue }`)
    expect((await build())[0].status).toBe('built')
    seed('.moi/ui/theme.css', `@theme { --color-label: blue; }`)
    expect((await build())[0].status).toBe('built')
  })

  test('CSS images and fonts share hashed assets with JS and trigger rebuilds', async () => {
    seed(
      '.moi/widgets/badge.tsx',
      `import '../ui/badge.css'
       import logo from '../ui/brand logo.svg'
       export default () => <img className="badge" src={logo} />`
    )
    seed(
      '.moi/ui/badge.css',
      `@font-face { font-family: Brand; src: url(font.woff2) format("woff2") }
       .badge { mask-image: url("./brand logo.svg?v=2#mark"); background: url("/static/img.png") }
       .external { background: url("https://example.org/img.png") }`
    )
    seed('.moi/ui/brand logo.svg', '<svg />')
    const font = seed('.moi/ui/font.woff2', 'first-font')
    const out = join(WS, '.moi', '.build', 'widgets', 'badge')

    expect((await build())[0]).toMatchObject({ status: 'built' })
    const code = await Bun.file(join(out, 'index.js')).text()
    const imageName = code.match(/brand-logo-[0-9a-f]+\.svg/)?.[0]
    const fontName = code.match(/font-[0-9a-f]+\.woff2/)?.[0]
    expect(imageName).toBeDefined()
    expect(fontName).toBeDefined()
    expect(code).toContain(`${imageName}?v=2#mark`)
    expect(code).toContain('/static/img.png')
    expect(code).toContain('https://example.org/img.png')
    expect(await Bun.file(join(out, imageName!)).text()).toBe('<svg />')
    expect(await Bun.file(join(out, fontName!)).text()).toBe('first-font')
    expect((await build())[0]).toMatchObject({ status: 'skipped' })
    writeFileSync(font, 'second-font')
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect(await Bun.file(join(out, 'index.js')).text()).not.toContain(fontName!)
  })

  test('resolves Tailwind background URLs from the applet, not the generated CSS directory', async () => {
    const image = '../assets/pattern.svg'
    seed('.moi/widgets/banner.tsx', `export default () => <div className="bg-[url(${image})]" />`)
    const path = seed('.moi/assets/pattern.svg', '<svg />')
    const out = join(WS, '.moi', '.build', 'widgets', 'banner')
    expect((await build())[0].status).toBe('built')
    const code = await Bun.file(join(out, 'index.js')).text()
    const asset = code.match(/pattern-[0-9a-f]+\.svg/)?.[0]
    expect(asset).toBeDefined()
    expect(await Bun.file(join(out, asset!)).text()).toBe('<svg />')
    expect((await build())[0].status).toBe('skipped')
    writeFileSync(path, '<svg><circle /></svg>')
    expect((await build())[0].status).toBe('built')
    expect(await Bun.file(join(out, 'index.js')).text()).not.toContain(asset!)
  })

  test('editing a shared sibling module marks the applet stale', async () => {
    seedGraph()

    expect((await build())[0]).toMatchObject({ name: 'clock', status: 'built' })
    // The shared module's code really lands in the bundle.
    const entry = join(WS, '.moi', '.build', 'widgets', 'clock', 'index.js')
    expect(await Bun.file(entry).text()).toContain('deep-value')
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    seed('.moi/widgets/_utils.ts', UTILS + '\n// edited')
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })
  })

  test('editing a transitive dependency outside the source dir marks the applet stale', async () => {
    seedGraph()

    expect((await build())[0]).toMatchObject({ name: 'clock', status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    // `deep.ts` is only reachable through `_utils.ts`, and lives in `.moi/lib/`
    // rather than the widgets dir — the walk must still find it.
    seed('.moi/lib/deep.ts', DEEP + '\n// edited')
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })
  })

  test('a dependency deleted since the last build marks the applet stale', async () => {
    seedGraph()

    expect((await build())[0]).toMatchObject({ name: 'clock', status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    // `clock.tsx` itself is untouched and still older than the built entry, so
    // the only signal that `./_utils` is gone is the unresolved import. Skipping
    // here would keep serving the last good bundle and hide the broken import.
    rmSync(join(WS, '.moi', 'widgets', '_utils.ts'))
    expect((await build())[0]).toMatchObject({ name: 'clock', status: 'failed' })
  })

  test('extensionless, directory, and non-TS dependencies resolve the way Bun resolves them', async () => {
    // Every import here misses a naive `.tsx`/`.ts`/`index.tsx` candidate list:
    // it takes Bun's own resolver to land on the file the build reads.
    seed(
      '.moi/widgets/chart.tsx',
      [
        `import data from './_data'`, // → _data.json
        `import { helper } from '../lib/helpers'`, // → helpers/index.js
        `import { scale } from '../lib/scale'`, // → scale.mjs → ratio.mjs
        `import { fmt } from './_fmt.js'`, // → _fmt.ts (TS .js rewrite)
        `import { tint } from '../lib/paint'`, // → paint/main.js via package.json
        `export default function Chart() { return <div>{fmt(data.n * scale + helper) + tint}</div> }`
      ].join('\n')
    )
    seed('.moi/widgets/_data.json', '{ "n": 2 }')
    seed('.moi/widgets/_fmt.ts', `export const fmt = (n: number) => String(n)`)
    seed('.moi/lib/helpers/index.js', `export const helper = 3`)
    // A non-TS module is walked like any other, so its own imports count too.
    seed(
      '.moi/lib/scale.mjs',
      [`import { ratio } from './ratio.mjs'`, `export const scale = ratio`].join('\n')
    )
    seed('.moi/lib/ratio.mjs', `export const ratio = 4`)
    seed('.moi/lib/paint/package.json', `{ "main": "main.js" }`)
    seed('.moi/lib/paint/main.js', `export const tint = 'red'`)

    expect((await build())[0]).toMatchObject({ name: 'chart', status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    // Each one, edited on its own, must mark the applet stale.
    for (const [rel, contents] of [
      ['.moi/widgets/_data.json', '{ "n": 5 }'],
      ['.moi/lib/helpers/index.js', `export const helper = 6`],
      ['.moi/lib/ratio.mjs', `export const ratio = 7`],
      ['.moi/lib/paint/main.js', `export const tint = 'blue'`],
      ['.moi/widgets/_fmt.ts', `export const fmt = (n: number) => \`\${n}\``]
    ] as const) {
      seed(rel, contents)
      expect((await build())[0]).toMatchObject({ status: 'built' })
      expect((await build())[0]).toMatchObject({ status: 'skipped' })
    }
  })

  test('imported assets and .server modules ride the same walk', async () => {
    // Neither has a scanner of its own any more: both are just relative
    // imports that resolve to a file like everything else.
    seed(
      '.moi/widgets/photo.tsx',
      [
        `import logo from './logo.png'`,
        `import { rows } from './data.server'`,
        `export default function Photo() { return <img src={logo} alt={String(rows)} /> }`
      ].join('\n')
    )
    seed('.moi/widgets/logo.png', 'not-really-a-png-but-bytes-are-bytes')
    seed(
      '.moi/widgets/data.server.ts',
      [`import { table } from './_schema'`, `export async function rows() { return [table] }`].join(
        '\n'
      )
    )
    seed('.moi/widgets/_schema.ts', `export const table = 'rows'`)

    expect((await build())[0]).toMatchObject({ name: 'photo', status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    seed('.moi/widgets/logo.png', 'different-bytes')
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    // The server module's own mtime counts — its export list is inlined.
    seed(
      '.moi/widgets/data.server.ts',
      [
        `import { table } from './_schema'`,
        `export async function rows() { return [table, 1] }`
      ].join('\n')
    )
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })

    // And so does what the server module imports — even though none of it
    // reaches the bundle. 'built' is the signal that recycles the functions
    // worker (see needsRebuild), and without it a live worker would keep
    // serving the old `_schema.ts` with nothing to dislodge it. The rebuilt
    // bytes are identical; the reload is the point.
    seed('.moi/widgets/_schema.ts', `export const table = 'renamed'`)
    expect((await build())[0]).toMatchObject({ status: 'built' })
    expect((await build())[0]).toMatchObject({ status: 'skipped' })
  })

  test('a graph larger than the file cap always rebuilds (fails toward stale)', async () => {
    // A chain longer than MAX_GRAPH_FILES: the walk aborts and reports stale,
    // so the applet rebuilds every bundle instead of risking a stale skip.
    // Degenerate by design — no sane applet wires this many local files.
    seed(
      '.moi/widgets/big.tsx',
      [
        `import { label } from './_head'`,
        `export default function Big() { return <div>{label}</div> }`
      ].join('\n')
    )
    seed('.moi/widgets/_head.ts', [`import '../lib/c0'`, `export const label = 'big'`].join('\n'))
    const LAST = 260
    for (let i = 0; i <= LAST; i++) {
      const next = i < LAST ? `import './c${i + 1}'\n` : ''
      seed(`.moi/lib/c${i}.ts`, `${next}export const v${i} = ${i}`)
    }

    expect((await build())[0]).toMatchObject({ name: 'big', status: 'built' })
    // Would be 'skipped' under the cap — the oversized graph forces a rebuild.
    expect((await build())[0]).toMatchObject({ status: 'built' })
  })
})
