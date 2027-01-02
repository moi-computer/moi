// Pre-build the client SPA into `dist/` for publishing.
//
// Why: a global install lives under `~/.bun/install/global/node_modules`, and
// Bun will not run bundler plugins (Tailwind, externalize-react) on source
// files in that tree — so the runtime Bun.serve bundler can't compile the app
// shell there. Building here, on a normal machine where plugins run, emits a
// plain compiled bundle (Tailwind already expanded) that production serves as
// static files. Dev still uses the live Bun.serve bundler (see server/web.ts).
import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { BunPlugin } from 'bun'

import externalizeReact from '../client/externalize-react'
import tailwind from 'bun-plugin-tailwind'

const root = join(import.meta.dir, '..')
const outdir = join(root, 'dist')

await rm(outdir, { recursive: true, force: true })

// Bun inlines small CSS assets. Give CSS and Scratchpad imports the same
// cacheable URL so shared fonts are downloaded only once.
async function emitFont(path: string) {
  const bytes = await Bun.file(path).bytes()
  const name = `${basename(path, '.woff2')}-${Bun.hash(bytes).toString(16)}.woff2`
  await Bun.write(join(outdir, name), bytes)
  return `/${name}`
}

const webfonts: BunPlugin = {
  name: 'webfonts',
  setup(build) {
    build.onResolve({ filter: /\.woff2$/ }, async ({ importer, resolveDir, path }) => {
      if (!importer.endsWith('.css')) return
      return { path: await emitFont(resolve(resolveDir, path)), external: true }
    })
    build.onLoad({ filter: /\.woff2$/ }, async ({ path }) => ({
      loader: 'js',
      contents: `export default ${JSON.stringify(await emitFont(path))}`
    }))
  }
}

const result = await Bun.build({
  entrypoints: [join(root, 'client', 'index.html')],
  outdir,
  // Absolute asset URLs (`/chunk-….js`) so they resolve the same under any
  // SPA route (`/`, `/workspace/:id`, …), not relative to the current path.
  publicPath: '/',
  splitting: true,
  minify: true,
  sourcemap: 'none',
  plugins: [tailwind, externalizeReact, webfonts],
  define: {
    'process.env.NODE_ENV': '"production"',
    // Inline the public tldraw license key. `define` (not `env: 'PUBLIC_*'`)
    // because it always replaces the literal — `?? ''` guarantees an unset key
    // degrades to an empty string (→ undefined client-side) instead of leaving a
    // bare `process.env.…` that throws `process is not defined` in the browser.
    'process.env.PUBLIC_TLDRAW_LICENSE_KEY': JSON.stringify(
      process.env.PUBLIC_TLDRAW_LICENSE_KEY ?? ''
    )
  }
})

if (!result.success) {
  console.error('Client build failed:')
  for (const log of result.logs) console.error('  ' + log.message)
  process.exit(1)
}

// The source HTML names the development React build (what `bun run dev`
// serves); production gets the production build under its own URL, so the two
// never share a cache entry (see server/vendor.ts).
const indexPath = join(outdir, 'index.html')
const html = await readFile(indexPath, 'utf8')
await writeFile(
  indexPath,
  html.replaceAll(/(\/vendor\/react\/[^/"]+\/)development\//g, '$1production/')
)

console.log(`Built client → dist/ (${result.outputs.length} files)`)
