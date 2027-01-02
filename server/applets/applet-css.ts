// Scopes a compiled applet stylesheet to its mount container.
//
// Applet bundles share the host's preflight. Their own theme variables,
// utilities and imported styles are injected into the host document at
// runtime. Unscoped, the widget's theme layer redefines variables on
// `:root`, and its utilities (arriving later in the document than the host
// stylesheet) win cascade ties against the host's — most visibly for
// media-query variants. Scoping pins every rule to the applet's own subtree.
//
// The transform prefixes each selector with `[data-applet="<scope>"]` — the
// attribute the client puts on the applet's mount container (see
// client/features/applets/applet-container.tsx). Selectors that address the page
// root (`:root`, `:host`, `html`, `body`) are mapped onto the container
// itself, so theme variables and preflight inheritance (line-height, font)
// land there and inherit down. Rules inside `@keyframes` are left alone —
// keyframe step selectors (`0%`, `to`) aren't element selectors.
//
// The uniform `+1 attribute` specificity bump preserves the stylesheet's
// internal cascade and makes applet rules beat same-layer host rules inside
// the container — which is exactly the priority we want.
//
// Known limitation: content the applet portals outside its container
// (e.g. to document.body) escapes the scope and won't receive applet styles.
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import postcss, { type AtRule, type Container, type Document, type Root } from 'postcss'
import parser from 'postcss-selector-parser'
import { WIDGET_PROPERTY_BOUNDARY, WIDGET_UTILITY_BREAK } from '@/lib/applet-css'

// A selector's leading page-root token, if any. `(?![\w-])` keeps `body` from
// matching an unrelated tag/class prefix like `bodycopy`.
const PAGE_ROOT_RE = /^(?:html:root|html|:root|:host|body)(?![\w-])/
const BODY_AFTER_ROOT_RE = /^(?:\s+|\s*>\s*)body(?![\w-])/

export async function collectCssInputs(inputs: Set<string>, sourceDir: string): Promise<string[]> {
  for (const file of inputs) {
    if (!file.endsWith('.css')) continue
    const css = await Bun.file(file).text()
    if (!/@(?:import|reference)\b/.test(css)) continue
    postcss.parse(css).walkAtRules(/^(?:import|reference)$/, rule => {
      const specifier = /^(['"])(\.\.?\/.+?)\1/.exec(rule.params)?.[2]
      if (!specifier) return
      const base = join(dirname(file), specifier)
      if (inputs.has(base)) return
      const path = [base, `${base}.css`, join(base, 'index.css')].find(
        candidate => candidate.endsWith('.css') && existsSync(candidate)
      )
      if (path) inputs.add(realpathSync(path))
    })
  }
  return Array.from(inputs, path => relative(sourceDir, path))
}

function narrowRelationalSubjects(selector: string): string {
  if (!selector.includes(':has(') || !selector.includes('*')) return selector
  const root = parser().astSync(selector)
  root.walkPseudos(pseudo => {
    if (pseudo.value !== ':is' && pseudo.value !== ':where') return
    let subject = pseudo.prev()
    while (subject && subject.type !== 'class' && subject.type !== 'combinator') {
      subject = subject.prev()
    }
    if (subject?.type !== 'class') return
    for (const branch of pseudo.nodes) {
      const target = branch.last
      if (target?.type !== 'universal' || target.toString().trim() !== '*') continue
      if (target.prev()?.type !== 'combinator') continue
      if (!branch.nodes.some(node => node.type === 'pseudo' && node.value === ':has')) continue
      target.replaceWith(
        parser.pseudo({
          value: ':where',
          nodes: [parser.selector({ value: '', nodes: [subject.clone()] })]
        })
      )
    }
  })
  return root.toString()
}

function insideKeyframes(parent: Container | Document | undefined): boolean {
  return (
    parent?.type === 'atrule' &&
    'name' in parent &&
    typeof parent.name === 'string' &&
    /keyframes$/i.test(parent.name)
  )
}

export function scopeAppletCss(
  css: string,
  scope: string,
  bundle?: { shareUtilities: boolean }
): string {
  const container = `[data-applet=${JSON.stringify(scope)}]`
  const root = postcss.parse(css)

  function scopeSelector(selector: string) {
    const target = narrowRelationalSubjects(selector.trim())
    const pageRoot = PAGE_ROOT_RE.exec(target)?.[0]
    if (!pageRoot) return `${container} ${target}`

    const suffix = target.slice(pageRoot.length)
    if (pageRoot === 'body' || pageRoot === ':host') return container + suffix
    return container + suffix.replace(BODY_AFTER_ROOT_RE, '')
  }

  root.walkRules(rule => {
    if (insideKeyframes(rule.parent)) return
    if (rule.selector.includes(',')) rule.selectors = rule.selectors.map(scopeSelector)
    else rule.selector = scopeSelector(rule.selector)
  })

  if (bundle) {
    root.walk(node => {
      node.raws.before = ''
      if (node.type === 'rule' || node.type === 'atrule') node.raws.after = ''
    })
    if (bundle.shareUtilities) {
      const layer = root.nodes.find(
        node => node.type === 'atrule' && node.name === 'layer' && node.params === 'utilities'
      )
      if (layer?.type === 'atrule') markUtilityGroups(layer)
      markFrameworkProperties(root)
    }
  }
  return root.toString()
}

function markUtilityGroups(layer: AtRule) {
  if (!layer.nodes?.length) return
  const supported = layer.walkAtRules(rule => {
    if (!['media', 'supports', 'container', 'starting-style'].includes(rule.name)) return false
  })
  if (supported === false) return
  for (let i = 0; i < layer.nodes.length; i += 4) {
    layer.nodes[i].raws.before = WIDGET_UTILITY_BREAK
  }
  layer.raws.after = WIDGET_UTILITY_BREAK
}

function markFrameworkProperties(root: Root) {
  const start =
    root.nodes.findIndex(
      node => node.type === 'atrule' && node.name === 'layer' && node.params === 'base'
    ) + 1
  if (!start) return
  let end = start
  for (; end < root.nodes.length; end++) {
    const node = root.nodes[end]
    if (node.type !== 'atrule' || node.name !== 'property' || !node.params.startsWith('--tw-'))
      break
  }
  const reset = root.nodes[end]
  if (
    start === end ||
    reset?.type !== 'atrule' ||
    reset.name !== 'layer' ||
    reset.params !== 'properties'
  )
    return
  root.nodes[start].raws.before = WIDGET_PROPERTY_BOUNDARY
  const next = root.nodes[end + 1]
  if (next) next.raws.before = WIDGET_PROPERTY_BOUNDARY
  else root.raws.after = WIDGET_PROPERTY_BOUNDARY
}
