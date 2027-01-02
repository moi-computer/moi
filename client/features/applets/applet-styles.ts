import { useInsertionEffect } from 'react'
import { forgetWidgetUtilities, mountWidgetUtilities, prepareWidgetStyle } from './widget-utilities'

// Older bundles deposit their CSS here during module evaluation. The host
// keeps the accepted build's styles separate from this inbox: an obsolete
// import can still finish after the current build has mounted.
declare global {
  interface Window {
    __moiAppletCss?: Map<string, string>
  }
}

type ActiveStyle = {
  el: HTMLStyleElement
  refs: number
}

const active = new Map<string, ActiveStyle>()
const registered = new Map<string, ReturnType<typeof prepareWidgetStyle>>()

export function registerAppletStyle(key: string, css: unknown, widgetScope?: string): void {
  const text = typeof css === 'string' ? css : (window.__moiAppletCss?.get(key) ?? '')
  const previous = registered.get(key)
  const style =
    widgetScope && typeof CSSLayerBlockRule !== 'undefined'
      ? prepareWidgetStyle(text, widgetScope)
      : { css: text, classes: '', groups: [] }
  if (previous) forgetWidgetUtilities(previous.groups)
  registered.set(key, style)
}

// Mount the applet's registered CSS (refcounted); returns the release fn.
// Exported for tests — components should use `useAppletStyle`.
export function acquireAppletStyle(key: string, style = registered.get(key)): () => void {
  const css = style?.css ?? ''
  const unmount = mountWidgetUtilities(style?.groups ?? [])

  let entry = active.get(key)
  if (!entry) {
    const el = document.createElement('style')
    el.dataset.appletStyle = key
    document.head.appendChild(el)
    entry = { el, refs: 0 }
    active.set(key, entry)
  }
  // Always sync the text: after a rebuild the registry holds fresh CSS under
  // the same key while an older instance may still be mounted (exit animation).
  if (entry.el.textContent !== css) entry.el.textContent = css

  entry.refs++
  const acquired = entry
  let released = false
  return () => {
    if (released) return
    released = true
    unmount()
    acquired.refs--
    if (acquired.refs <= 0) {
      acquired.el.remove()
      active.delete(key)
    }
  }
}

// Move an applet's <style> to the end of <head>. Everything in an applet sheet
// is scoped to its `[data-applet]` container and so can't collide — except the
// names of global at-rules (`@keyframes`, `@property`, `@font-face`), which the
// scoper leaves alone because they aren't selectors (server/applets/applet-css.ts).
// Two applets defining `@keyframes pulse` differently therefore share one
// document-global name, and the last definition wins for both. Raising the
// applet the user is looking at makes the winner the one on screen.
export function raiseAppletStyle(key: string): void {
  const entry = active.get(key)
  if (!entry || entry.el === document.head.lastElementChild) return
  document.head.appendChild(entry.el)
}

// Keep the applet's <style> mounted for the lifetime of the calling component.
// `version` re-runs the effect after a rebuild so the tag picks up the fresh
// registry text. useInsertionEffect runs before layout effects and paint, so
// the styles are in place before the applet's first frame.
//
// `onTop` marks the applet as the visible one — see `raiseAppletStyle`. Only
// ever set it on one mounted applet at a time; with several claiming it the
// winner is whichever effect React happens to run last.
export function useAppletStyle(key: string, version: number, onTop = false) {
  const style = registered.get(key)
  useInsertionEffect(() => acquireAppletStyle(key, style), [key, style, version])
  useInsertionEffect(() => {
    if (onTop) raiseAppletStyle(key)
  }, [key, onTop, version])
  return style?.classes
}
