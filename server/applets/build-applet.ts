import { appletRuntime, isBundled, packagePath } from '../package-paths'
import type { BunPlugin } from 'bun'
import tailwind from 'bun-plugin-tailwind'
import { realpathSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'path'

import { storeName } from '@/lib/store'
import { WIDGET_PROPERTY_BOUNDARY, WIDGET_UTILITY_BREAK } from '@/lib/applet-css'
import type { AppletKind, ViewConfig, WidgetConfig } from '@/lib/types'

import { collectCssInputs, scopeAppletCss } from './applet-css'
import { extractViewConfig, extractWidgetConfig } from './config'
import { scanRelativeImports } from './dependencies'
import { parseServerExports } from './server-exports'

// An **applet** is any custom UI unit embedded in a workspace; `widget` and
// `view` are its kinds (more may follow). All compile through this pipeline —
// `kind` only diverges at the edges: which `config` schema is parsed, the
// CSS scope and registry namespace. The type is
// canonical in lib/types; re-exported here for this pipeline's consumers.
export type { AppletKind }

// Extensions an applet may `import` as a bundled asset. Each is emitted as a
// content-hashed sibling of `index.js` and the import resolves to its URL via
// `import.meta.url`. Deliberately images + fonts only: large media (video/audio)
// belongs in the workspace and should stream via `resolveUrl()`, not bloat the
// bundle dir.
const ASSET_EXTENSION = /\.(png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf)/
const ASSET_FILE = new RegExp(`${ASSET_EXTENSION.source}$`, 'i')
const CSS_ASSET_URL = new RegExp(`${ASSET_EXTENSION.source}(?:[?#].*)?$`, 'i')
const CSS_ASSET_BASE = 'moi-applet-asset:/'

const EXTERNAL_MODULES = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client'
]

const RPC_MODULE_PATH = appletRuntime('rpc')
const MOI_MODULE_PATH = appletRuntime('moi')
const COLLAB_MODULE_PATH = appletRuntime('collab')
const STORE_MODULE_PATH = appletRuntime('store')

type ServerModule = {
  name: string
  exports: string[]
}

// One emitted file in an applet's served directory. `code` files (entry +
// chunks) are sentinel-swapped and served as JS; `asset` files (images/fonts)
// stream raw.
export type AppletFile = {
  name: string
  data: string | Uint8Array
  kind: 'code' | 'asset'
}

export type AppletArtifact = {
  // The entry (`index.js`) source, post CSS-injection — a convenience alias for
  // the `code` file named `index.js` in `files`.
  js: string
  // Everything to write into `.build/<kind>/<name>/`: the entry, any code
  // chunks, and bundled assets.
  files: AppletFile[]
  cssInputs: string[]
  serverModules: ServerModule[]
  config: WidgetConfig | ViewConfig | null
}

// Server modules are keyed by their path relative to the Moi root
// (`.moi/widgets/hello.server.ts` → `"widgets/hello"`), posix-normalized so
// keys are stable across platforms. Throws when the file escapes the root.
// Both sides are canonicalized first: Bun's resolver returns realpaths
// (e.g. `/tmp` → `/private/tmp` on macOS), and a symlinked root must not
// look like an escape.
function realpathOr(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function serverModuleKey(serverPath: string, moiRoot: string): string {
  const key = relative(realpathOr(moiRoot), realpathOr(serverPath))
    .replace(/\.server\.ts$/, '')
    .split(sep)
    .join('/')
  if (key === '..' || key.startsWith('../')) {
    throw new Error(`Server file "${serverPath}" escapes the Moi root "${moiRoot}"`)
  }
  return key
}

// The applet runtime plugin wires the three I/O transports into the bundle:
//   • `.server` imports → RPC stubs (via the `mei:rpc` runtime module)
//   • `moi` import      → the applet-facing runtime module
//   • asset imports     → content-hashed sibling files, referenced by URL
// It returns the collected server modules (for hot-reload + env aggregation)
// and the asset files the caller must emit next to `index.js`.
function appletRuntimePlugin(
  sourceDir: string,
  moiRoot: string,
  syntheticCssPath: string
): {
  plugin: BunPlugin
  serverModules: ServerModule[]
  assets: AppletFile[]
  cssInputs: Set<string>
} {
  const serverModules: ServerModule[] = []
  const assets: AppletFile[] = []
  const cssInputs = new Set<string>()

  async function emitAsset(path: string) {
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer())
    const hash = Bun.hash(bytes).toString(16).slice(0, 8)
    const dot = path.lastIndexOf('.')
    const ext = path.slice(dot + 1).toLowerCase()
    const stem = basename(path.slice(0, dot)).replace(/[^a-zA-Z0-9_-]/g, '-')
    const name = `${stem}-${hash}.${ext}`
    if (!assets.some(a => a.name === name)) assets.push({ name, data: bytes, kind: 'asset' })
    return name
  }

  const plugin: BunPlugin = {
    name: 'applet-runtime',
    setup(build) {
      build.onResolve({ filter: /^mei:rpc$/ }, () => ({ path: RPC_MODULE_PATH }))

      // `devalue` is moi's OWN dependency, injected into every applet bundle via
      // the mei:rpc runtime above. Pin it to moi's package so applet builds stay
      // independent of the server cwd and workspace dependencies.
      build.onResolve({ filter: /^devalue$/ }, () => ({
        path: Bun.resolveSync('devalue', import.meta.dir)
      }))

      // Collaboration forwards to the same host bridge as the applet runtime.
      build.onResolve({ filter: /^moi\/collab$/ }, () => ({
        path: COLLAB_MODULE_PATH
      }))
      build.onResolve({ filter: /^moi\/store$/ }, () => ({ path: STORE_MODULE_PATH }))
      // The applet-facing runtime. A bare specifier, so match it exactly.
      build.onResolve({ filter: /^moi$/ }, () => ({ path: MOI_MODULE_PATH }))

      // Asset imports (images/fonts): emit a content-hashed sibling and resolve
      // the import to its module-relative URL. Self-locating via import.meta.url,
      // so it needs no API base — the asset sits next to the served entry.
      build.onLoad({ filter: ASSET_FILE }, async args => {
        const name = await emitAsset(args.path)
        return {
          contents: `export default new URL(${JSON.stringify('./' + name)}, import.meta.url).href`,
          loader: 'js'
        }
      })

      build.onLoad({ filter: /\.css$/ }, ({ path }) => {
        if (path !== syntheticCssPath) cssInputs.add(path)
        return undefined
      })

      build.onResolve({ filter: CSS_ASSET_URL }, async args => {
        if (!args.importer.endsWith('.css') || args.kind === 'import-rule') return
        if (/^(?:[a-z][\w+.-]*:|[/\\#?])/i.test(args.path)) {
          return { path: args.path, external: true }
        }
        const [url] = args.path.split(/[?#]/, 1)
        if (!url || !ASSET_FILE.test(url)) return
        const file = decodeURIComponent(url.replace(/%(?![\da-f]{2})/gi, '%25'))
        const base = args.importer === syntheticCssPath ? sourceDir : args.resolveDir
        const path = realpathSync(join(base, file))
        if (!ASSET_FILE.test(path)) throw new Error(`Unsupported CSS asset: ${url}`)
        cssInputs.add(path)
        const name = await emitAsset(path)
        return { path: CSS_ASSET_BASE + name + args.path.slice(url.length), external: true }
      })

      // Intercept .server imports (relative only). Resolved against the
      // importing file's directory — server files may live anywhere under
      // the Moi root, e.g. `../lib/db.server`.
      build.onResolve({ filter: /\.server(\.ts)?$/ }, args => {
        if (!args.path.startsWith('.')) return
        const baseDir =
          args.importer && args.importer.includes(sep) ? dirname(args.importer) : sourceDir
        return {
          path: join(baseDir, args.path.replace(/\.server(\.ts)?$/, '.server.ts')),
          namespace: 'server-proxy'
        }
      })

      // Generate proxy stubs using mei:rpc
      build.onLoad({ filter: /.*/, namespace: 'server-proxy' }, async args => {
        const { functions, stores } = parseServerExports(
          await Bun.file(args.path).text(),
          args.path
        )
        const moduleName = serverModuleKey(args.path, moiRoot)

        serverModules.push({ name: moduleName, exports: functions })

        // Local names are ours, so an export may have any name: `rpc`, `default`.
        const lines: string[] = []
        if (functions.length > 0) lines.push(`import { rpc } from "mei:rpc";`)
        functions.forEach((name, index) => {
          const args = `${JSON.stringify(moduleName)}, ${JSON.stringify(name)}`
          lines.push(`const function${index} = rpc(${args});`)
          lines.push(`export { function${index} as ${name} };`)
        })
        // Of a store the browser gets only the name; `moi/store` talks to it
        // over the workspace socket.
        if (stores.length > 0) lines.push(`import { __store } from "moi/store";`)
        stores.forEach((name, index) => {
          lines.push(
            `const store${index} = __store(${JSON.stringify(storeName(moduleName, name))});`
          )
          lines.push(`export { store${index} as ${name} };`)
        })

        return { contents: lines.join('\n'), loader: 'js' }
      })
    }
  }

  return { plugin, serverModules, assets, cssInputs }
}

// Shared Tailwind input for applet bundles. It maps semantic tokens and
// provides the same texture utilities available to host components.
const HOST_THEME_PATH = packagePath('client', 'theme.css')

// The applet entry references Moi's own shadcn vocabulary. Tailwind emits
// the utilities, variants and keyframes used by installed UI components
// without repeating the host's unconditional property registrations.
// (`tw-animate-css` exposes its css only under the `style` export condition,
// which Bun.resolveSync doesn't match — locate it via its package.json.)
const SHADCN_VOCABULARY_PATHS = isBundled
  ? [
      packagePath('runtime', 'assets', 'tw-animate.css'),
      packagePath('runtime', 'assets', 'shadcn.css')
    ]
  : [
      join(
        dirname(Bun.resolveSync('tw-animate-css/package.json', import.meta.dir)),
        'dist',
        'tw-animate.css'
      ),
      Bun.resolveSync('shadcn/tailwind.css', import.meta.dir)
    ]

const appletTailwind: BunPlugin = {
  name: 'applet-tailwind',
  setup(build) {
    return tailwind.setup({
      ...build,
      onBeforeParse(options, callback) {
        const skipDictionary = /^(?!.*[/\\]node_modules[/\\]tailwind-merge[/\\]).*?/
        const filter = new RegExp(
          `${skipDictionary.source}(?:${options.filter.source})`,
          options.filter.flags
        )
        return build.onBeforeParse({ ...options, filter }, callback)
      }
    })
  }
}

async function writeCssEntry(dir: string, name: string, contents: string) {
  const temp = join(dir, `${crypto.randomUUID()}.css`)
  await Bun.write(temp, contents)
  await rename(temp, join(dir, name))
}

export async function writeSyntheticTailwindCss(moiRoot: string): Promise<string> {
  const dir = join(moiRoot, '.build', 'tailwind')
  const vocabulary = await Promise.all(SHADCN_VOCABULARY_PATHS.map(path => Bun.file(path).text()))
  const contents = [
    `@layer theme, base, components, utilities;`,
    `@import 'tailwindcss/theme.css' layer(theme);`,
    `@import 'tailwindcss/utilities.css' layer(utilities);`,
    await Bun.file(HOST_THEME_PATH).text(),
    `@reference './vocabulary.css';`,
    `@layer base {
      :root {
        --default-font-family: var(--sans);
        --default-mono-font-family: var(--mono);
        font-family: var(--default-font-family);
        line-height: 1.5;
      }
      * { @apply border-border outline-ring/50; }
    }`
  ].join('\n')
  await Promise.all([
    writeCssEntry(dir, 'vocabulary.css', vocabulary.join('\n')),
    writeCssEntry(dir, 'entry.css', contents)
  ])
  return realpathSync(join(dir, 'entry.css'))
}

function widgetEntryPlugin(widgetPath: string, syntheticCssPath: string): BunPlugin {
  return {
    name: 'widget-entry',
    setup(build) {
      build.onResolve({ filter: /^__widget-entry$/ }, () => ({
        path: '__widget-entry',
        namespace: 'widget-entry'
      }))

      build.onLoad({ filter: /.*/, namespace: 'widget-entry' }, () => ({
        contents: [
          `import ${JSON.stringify(syntheticCssPath)};`,
          `export { default } from ${JSON.stringify(widgetPath)};`,
          // Surface the bridge wiring on every bundle's `index.js` so the host
          // can attach after dynamic import. Bun dedupes the `moi` virtual
          // module within a bundle, so this re-export and the applet's own
          // `import { navigate } from 'moi'` share one module instance — the
          // attached bridge is the one navigate reads.
          `export { __attachBridge, __getBridge } from "moi";`
        ].join('\n'),
        loader: 'js'
      }))
    }
  }
}

// Export the scoped CSS with the module. For older hosts, also register
// the text under a stable key — the path of
// the bundle dir, derived from import.meta.url so it self-locates per workspace
// (`/api/workspaces/<id>/<segment>/<name>`), matching `appletStyleKey` on the
// client. The host mounts a <style> for that key only while the applet is on
// screen and removes it on unmount (client/features/applets/applet-styles.ts) —
// the old direct-append left every applet's rules in <head> forever, because a
// cached ES module is never re-evaluated, let alone disposed.
function injectCss(js: string, css: string, widgetScope?: string): string {
  if (!css.trim()) return js

  const injection = [
    ...(widgetScope ? [`export const __moiWidgetScope = ${JSON.stringify(widgetScope)};`] : []),
    `export const __moiAppletCss =`,
    `(css => {`,
    `  const key = new URL(".", import.meta.url).pathname.replace(/\\/$/, "");`,
    ...(css.includes(CSS_ASSET_BASE)
      ? [`  css = css.replaceAll(${JSON.stringify(CSS_ASSET_BASE)}, key + "/");`]
      : []),
    `  (window.__moiAppletCss ||= new Map()).set(key, css);`,
    `  return css;`,
    `})(${JSON.stringify(css)});`
  ].join('\n')

  return injection + '\n' + js
}

function formatBuildLog(log: BuildMessage | ResolveMessage): string {
  const prefix = log.level === 'error' ? 'error' : log.level
  const loc = log.position
    ? `${log.position.file}:${log.position.line}:${log.position.column}: `
    : ''
  const lineText = log.position?.lineText ? `\n    ${log.position.lineText.trim()}` : ''
  return `${loc}${prefix}: ${log.message}${lineText}`
}

// Reports a bad server file on its own, without Bun's plugin error around it.
async function prevalidateServerFiles(entrypoint: string): Promise<void> {
  const sourceDir = dirname(entrypoint)
  const source = await Bun.file(entrypoint).text()

  // A source that does not parse is reported by the build itself.
  const imports = scanRelativeImports(source, entrypoint.endsWith('.ts') ? 'ts' : 'tsx') ?? []
  for (const specifier of imports) {
    if (!/\.server(\.ts)?$/.test(specifier)) continue
    const serverPath = join(sourceDir, specifier.replace(/\.ts$/, '') + '.ts')
    const serverFile = Bun.file(serverPath)
    if (await serverFile.exists()) parseServerExports(await serverFile.text(), serverPath)
  }
}

// `moiRoot` is the directory server-module keys are relative to (the
// workspace's `.moi/`). Defaults to the entrypoint's own directory, which keeps
// basename keys for callers that build a file directly (tests, fixtures).
// `kind` selects the config schema and CSS scope
// namespace; it defaults to 'widget' so existing callers are unaffected.
export async function buildApplet(
  entrypoint: string,
  moiRoot = dirname(entrypoint),
  kind: AppletKind = 'widget',
  sharedCssPath?: string
): Promise<AppletArtifact> {
  const sourceDir = dirname(entrypoint)
  const widgetName = basename(entrypoint).replace(/\.tsx?$/, '')

  await prevalidateServerFiles(entrypoint)

  const syntheticCssPath = sharedCssPath ?? (await writeSyntheticTailwindCss(moiRoot))
  const {
    plugin: runtime,
    serverModules,
    assets,
    cssInputs
  } = appletRuntimePlugin(sourceDir, moiRoot, syntheticCssPath)

  let result: Awaited<ReturnType<typeof Bun.build>>
  try {
    result = await Bun.build({
      entrypoints: ['__widget-entry'],
      format: 'esm',
      target: 'browser',
      sourcemap: 'inline',
      external: EXTERNAL_MODULES,
      // Always compile to the PRODUCTION automatic JSX runtime (`jsx`/`jsxs`
      // from react/jsx-runtime), making the on-disk bundle mode-agnostic: it
      // runs under both the development and production servers without a rebuild.
      // Both vendored React builds export working `jsx`/`jsxs` — only `jsxDEV`
      // is production-undefined, so the dev transform (Bun's default here, since
      // the widget `root` has no tsconfig) crashes against the production React a
      // prebuilt/global install serves ("jsxDEV is not a function"). This matters
      // because widgets built in one mode (e.g. `bun run dev`) are served as-is
      // in the other (`moi start`) — no source change, so no rebuild is triggered.
      // Dev still gets React's runtime warnings: the vendor route serves the
      // development React, whose `jsx()` validates; only jsxDEV's extra
      // source-location detail is forgone.
      define: {
        'process.env.NODE_ENV': JSON.stringify('production')
      },
      // The bundle is a directory: a fixed `index.js` entry (the client
      // dynamic-imports it) plus content-hashed `chunk-*.js` for any dynamic
      // imports. Assets are emitted by the runtime plugin, not here. `[ext]` is
      // required — bun emits the entry's CSS sibling as an "entry" output too, so
      // a literal `index.js` would collide with the `.css`; we inject that CSS
      // into the JS and drop the file, keeping a clean `index.js`.
      naming: { entry: 'index.[ext]', chunk: 'chunk-[hash].[ext]' },
      root: dirname(syntheticCssPath),
      plugins: [widgetEntryPlugin(entrypoint, syntheticCssPath), runtime, appletTailwind]
    })
  } catch (err) {
    // Bun.build throws AggregateError on failure (default throw: true).
    // The message is a generic "Bundle failed"; the real diagnostics live on `.errors`.
    const logs = (err as { errors?: (BuildMessage | ResolveMessage)[] }).errors ?? []
    const formatted = logs.length
      ? logs.map(formatBuildLog).join('\n')
      : err instanceof Error
        ? err.message
        : String(err)
    throw new Error(`Build failed for "${widgetName}":\n${formatted}`)
  }

  if (!result.success) {
    const errors = result.logs.map(formatBuildLog).join('\n')
    throw new Error(`Build failed for "${widgetName}":\n${errors}`)
  }

  const entryOutput = result.outputs.find(o => o.kind === 'entry-point')
  const chunkOutputs = result.outputs.filter(o => o.kind === 'chunk')
  const cssOutput = result.outputs.find(o => o.kind === 'asset' && o.path.endsWith('.css'))

  if (!entryOutput) {
    throw new Error(`Build produced no JS output for "${widgetName}"`)
  }

  const chunks = await Promise.all(
    chunkOutputs.map(async chunk => ({
      name: basename(chunk.path),
      data: await chunk.text(),
      kind: 'code' as const
    }))
  )
  let js = await entryOutput.text()

  if (cssOutput) {
    // Scope every rule to the applet's mount container (`[data-applet=
    // "<widgets|views>/<name>"]`, see applet-css.ts) so the bundle's Tailwind never
    // leaks into the host page. Kind-namespaced so a widget and a view sharing
    // a name scope independently.
    const segment = kind === 'widget' ? 'widgets' : 'views'
    const source = await cssOutput.text()
    const copiesScope = /data-applet|\bdataset\b|createPortal/i
    const widgetScope =
      kind === 'widget' &&
      /^[a-zA-Z0-9_-]+$/.test(widgetName) &&
      !source.includes('data-applet') &&
      !source.includes(WIDGET_UTILITY_BREAK) &&
      !source.includes(WIDGET_PROPERTY_BOUNDARY) &&
      !copiesScope.test(js) &&
      !chunks.some(chunk => copiesScope.test(chunk.data))
        ? widgetName
        : undefined
    const css = scopeAppletCss(source, `${segment}/${widgetName}`, {
      shareUtilities: !!widgetScope
    })
    js = injectCss(js, css, widgetScope)
  }

  const files: AppletFile[] = [{ name: 'index.js', data: js, kind: 'code' }, ...chunks, ...assets]

  const config =
    kind === 'view' ? await extractViewConfig(entrypoint) : await extractWidgetConfig(entrypoint)
  return {
    js,
    files,
    serverModules,
    config,
    cssInputs: await collectCssInputs(cssInputs, sourceDir)
  }
}
