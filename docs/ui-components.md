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

The package ships `registry.json` and `ui-components/`. Keep shared implementations
in `ui-components/` and re-export them from `client/components/ui/` for the host.
Document why any host-only copy is needed.

## Adding or updating components

Generate shadcn components with `bunx --bun shadcn@4.21.0` using the repo’s
`components.json` and `client/index.css` (Base Nova, Base UI, Tabler).
Keep the generated API, markup, and styles with these adjustments.

- Use sibling imports such as `./button` and `./utils`.
- Use `@tabler/icons-react` with explicit strokes from the [icon rules](../.agents/rules/icons.md).
- Replace `secondary` and `secondary-foreground` colors with `accent` and
  `accent-foreground`, including hover states. Keep `variant="secondary"`.
- Use [`ScopedPortal` for overlays](#portals). Drawer stays inside its view.

Update `registry.json` and format the changed files. Use Moi installation
commands and Tabler examples in `ui-components/docs/`. Add a [preview](../.agents/rules/visual-tests.md)
for each new `registry:ui` component.

## Updating the snapshot

Update the pinned `shadcn` dependency, registry, and matching docs together.
Preserve the local Button and Drawer docs.

## Build integration

Widgets and views inherit Moi’s palette, including custom Tailwind shades like
`orange-500` and `neutral-350`. Run `moi bundle --force` to refresh older bundles.

Moi generates `.moi/.build/<kind>-tailwind.css` with the shared theme,
`tw-animate-css`, and `shadcn/tailwind.css`. Workspaces need no extra CSS
dependencies. Tailwind emits only utilities used by the applet and its imports.

## Portals

Most overlays still portal to `document.body` so they can escape widget
overflow and stacking. `ScopedPortal` copies the current applet scope onto the
portalled subtree, which keeps scoped CSS working. This wrapper is already
baked into the checked-in overlay sources.

Portalled content inherits the workspace palette from the host document. A
widget's `data-vivid` applies to its DOM subtree, so overlays mounted
under `document.body` use the regular workspace colors.

Drawer stays inside the applet root so it covers only the current view.
