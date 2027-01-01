# Moi ui-components

`moi ui-components` copies ready-to-use component source into `.moi/ui/`.
Workspaces do not need `components.json` or path aliases.

## Catalog

The public catalog is every `registry:ui` and `registry:block` item in
`registry.json`. Some entries are recipes that install the components needed for
composition and include docs explaining how to put them together. `utils` and
`scoped-portal` are internal support items.

## Commands

- `moi ui-components` lists the catalog and installed state.
- `moi ui-components add <name…> [--force] [--install]` copies requested items
  and their dependencies into `.moi/ui/`.
- `moi ui-components docs <name…>` prints the bundled markdown docs.

Requested files are skipped when they already exist unless `--force` is used.
Existing support files are always protected. `--install` installs additional
npm dependencies in `.moi/`. Rebuilding remains a separate `moi bundle` step.

## Registry

`registry.json` is the source of truth. `server/applets/ui-components.ts` uses the
pinned shadcn registry loader to read it, then recursively collects local
dependencies and deduplicates files and npm packages. The CLI accepts only
names from the bundled catalog, so installs work offline.

Files under `ui-components/` are already install-ready:

- imports use sibling paths such as `./button` and `./utils`;
- icons come from `@tabler/icons-react` with explicit strokes from the [icon rules](../.agents/rules/icons.md);
- portalled overlays use `ScopedPortal` so applet-scoped styles still match;
- Drawer portals into its view container instead of the page.

Docs live in `ui-components/docs/`. The standard docs are the matching 4.21
snapshot with Tabler icons and Moi installation commands. Button and Drawer
have concise local docs.

Components shared with the host are re-exported from `client/components/ui/`.
Keep their implementations in `ui-components/`; the re-export coverage test is
the source of truth for the shared set. A host-only compatibility copy should
explain why it cannot use the registry source yet.

## Updating the snapshot

Generate components with `bunx --bun shadcn@4.21.0` using Base Nova, Base UI,
and Tabler. Keep generated APIs, markup, and styles. Only rewrite imports to
sibling paths, apply applet portal scoping and project icon strokes, and run repository formatting.
Then update `registry.json`, docs, and the pinned `shadcn` dependency together.
Convert doc examples to Tabler too, including imports, icon names, and icon types.

Compare CLI output using the repository's `components.json` and `client/index.css`.
Generated output depends on project settings and theme tokens.

The package whitelist includes `registry.json` and `ui-components/`, which makes
the same files available from packed or published installs.

## Build integration

Moi generates a shared entry and a vocabulary file in `.moi/.build/tailwind/`
for each build batch. The host applies Tailwind preflight once. The entry
imports the theme and utilities in their original layers, adds Moi's theme
and scoped base defaults, and uses `@reference` for `tw-animate-css` and
`shadcn/tailwind.css`. Applets get the variants, utilities and keyframes they
use without repeating the host's unconditional animation registrations.

`bun-plugin-tailwind` scans both the configured root and the bundle's module
graph. The root contains only these CSS inputs, not sibling applets or previous
bundles. The graph supplies the classes, including imports from `.moi/ui/` and
lazy modules. `source(none)` would disable that graph scan too. Moi excludes
`tailwind-merge` itself from the scanner: its dictionary lists utilities to
resolve conflicts, not styles to emit. Calls to `twMerge` and `cn` are still
scanned, and the workspace's own library is bundled unchanged.

Imported CSS is scoped to the applet. For relational variants, the scoper
narrows `.item:is(.group:has(input) *)` to
`.item:is(.group:has(input) :where(.item))`. This lets the browser skip
unrelated elements without changing specificity or ancestor order.
Local images and fonts referenced by `url()` use the same hashed files as JS
imports. Relative URLs in stylesheets resolve from that stylesheet. URLs in
Tailwind utilities resolve from the applet entry's directory, not `.build/`.
Each bundle records its stylesheet and asset inputs in a private
`.css-inputs.json` so changes to nested imports trigger a rebuild. This
includes local `@import` and `@reference` files that Tailwind inlines before
Bun processes the CSS.

The entry exports its CSS with the component. The host accepts styles from
the current import only, so a late response from an older build cannot change
the colors on the next mount. The legacy CSS registry still supports older
hosts and bundles. Run `moi bundle` to rebuild applets that predate the
stylesheet input manifest.

### Sharing widget styles

Overview can mount many widgets at once. A single union of their utilities
would make a class from one widget work in another and could change which
rule wins. Instead, [the compiler](../server/applets/applet-css.ts) marks
groups of four top-level rules in the generated utilities layer. A form feed
is valid CSS whitespace, so the full sheet still works on older hosts. Groups
never split a media query. Layers containing keyframes or other unsupported
at-rules stay local.

[The host](../client/features/applets/widget-utilities.ts) shares groups only
when their CSS is identical apart from the mount selector **and** they occupy
the same position in the layer. Each position has an ordered stylesheet.
Only participating roots get the group's class. `:where()` keeps the scope's
specificity unchanged. Replacing a cached build releases its group references;
the last mounted copy removes the live rules. Themes, base styles and authored
overrides stay with the widget. Global names such as `@keyframes` still belong
to the document.

The host skips a marked Tailwind `@property` block only if its registrations
match the loaded host CSS and its fallback resets are inactive. If the browser
can't verify that, the block stays in place. Views, older bundles and browsers
without CSS layer support use ordinary scoped sheets. Widgets that reference
`data-applet`, `dataset` or `createPortal` in the entry or a lazy chunk also
keep their attribute selectors: copied portal roots may lack the extra classes.

Offscreen widget contents can skip rendering without losing React state.
Home only needs the first three available custom widgets in grid order, so
Overview captures those previews, waiting for a pause in input before each.

## Portals

Most overlays still portal to `document.body` so they can escape widget
overflow and stacking. `ScopedPortal` copies the current applet scope onto the
portalled subtree, which keeps scoped CSS working. This wrapper is already
baked into the checked-in overlay sources.

Portalled content inherits the workspace palette from the host document. A
widget's `data-vivid` applies to its DOM subtree, so overlays mounted
under `document.body` use the regular workspace colors.

Drawer stays inside the applet root so it covers only the current view.
