import { seedWorkspaceInfo } from '@/client/features/workspace/workspace-test-utils'
import { afterEach } from 'bun:test'
import { queryClient } from '@/client/api/query-client'
import { describe, expect, test } from 'bun:test'

import {
  appletKey,
  appletUrl,
  appletVersion,
  getCachedApplet,
  invalidateApplet,
  invalidateAppletSegment,
  isAppletOutdated,
  setCachedApplet
} from './applet-cache'

// These cover the mount-independent invalidation that fixes the "edited a view
// in a background tab → stale on switch" bug: a rebuild must bump the applet's
// version (so its import URL changes) and drop any cached module, even though no
// component for it is mounted to receive the event.

describe('appletKey', () => {
  test('namespaces by segment + workspace + name', () => {
    expect(appletKey('views', 'ws1', 'board')).toBe('views/ws1/board')
    // A widget and a view sharing a name must not collide.
    expect(appletKey('widgets', 'ws1', 'board')).not.toBe(appletKey('views', 'ws1', 'board'))
  })
})

describe('appletUrl + version', () => {
  test('starts at v=0 and bumps on each invalidate', () => {
    const seg = 'views'
    const ws = `wsv-${crypto.randomUUID()}`
    seedWorkspaceInfo(ws)
    expect(appletVersion(seg, ws, 'a')).toBe(0)
    expect(appletUrl(seg, ws, 'a')).toBe(`/api/workspaces/${ws}/views/a/module?v=0`)

    invalidateApplet(seg, ws, 'a')
    expect(appletVersion(seg, ws, 'a')).toBe(1)
    expect(appletUrl(seg, ws, 'a')).toBe(`/api/workspaces/${ws}/views/a/module?v=1`)

    invalidateApplet(seg, ws, 'a')
    expect(appletUrl(seg, ws, 'a')).toBe(`/api/workspaces/${ws}/views/a/module?v=2`)
  })

  test('a known revision rides along, so the url names one build', () => {
    const ws = `wsv-${crypto.randomUUID()}`
    seedWorkspaceInfo(ws)
    // Stable across page loads (`v` restarts at 0), which is what lets the
    // browser reuse the immutable response instead of asking again.
    expect(appletUrl('views', ws, 'a', '12-34-fmt')).toBe(
      `/api/workspaces/${ws}/views/a/module?v=0&r=12-34-fmt`
    )
    invalidateApplet('views', ws, 'a')
    expect(appletUrl('views', ws, 'a', '12-35-fmt')).toBe(
      `/api/workspaces/${ws}/views/a/module?v=1&r=12-35-fmt`
    )
  })

  test('the entry url carries no file extension', () => {
    // Load-bearing, not cosmetic: proxies (Cloudflare) decide cacheability from
    // the url extension, and a `.js` entry gets its `no-cache` overwritten by the
    // zone's Browser Cache TTL — which pins a stale bundle in the browser.
    const ws = `wsv-${crypto.randomUUID()}`
    seedWorkspaceInfo(ws)
    const path = new URL(appletUrl('widgets', ws, 'clock'), 'http://h').pathname
    expect(path).toBe(`/api/workspaces/${ws}/widgets/clock/module`)
    expect(path).not.toMatch(/\.\w+$/)
  })

  test('versions are independent per applet', () => {
    const ws = `wsv-${crypto.randomUUID()}`
    seedWorkspaceInfo(ws)
    invalidateApplet('views', ws, 'a')
    expect(appletVersion('views', ws, 'a')).toBe(1)
    expect(appletVersion('views', ws, 'b')).toBe(0)
    expect(appletVersion('widgets', ws, 'a')).toBe(0)
  })
})

describe('invalidateApplet drops the cached module', () => {
  test('a previously-cached module is evicted so the next load re-fetches', () => {
    const ws = `wsc-${crypto.randomUUID()}`
    seedWorkspaceInfo(ws)
    const key = appletKey('views', ws, 'board')
    const mod = Promise.resolve({ default: () => null })
    setCachedApplet(key, mod)
    expect(getCachedApplet(key)).toBe(mod)

    // Simulate a background-tab rebuild: invalidate without anything mounted.
    invalidateApplet('views', ws, 'board')
    expect(getCachedApplet(key)).toBeUndefined()
    // And the URL the next load uses is now a fresh version.
    expect(appletUrl('views', ws, 'board')).toBe(`/api/workspaces/${ws}/views/board/module?v=1`)
  })
})

test('a cached module is outdated once the list names another build', () => {
  const key = appletKey('views', crypto.randomUUID(), 'board')
  // Nothing cached: the next load fetches whatever is current.
  expect(isAppletOutdated(key, 'b')).toBe(false)
  setCachedApplet(key, Promise.resolve({ default: () => null }), 'a')
  expect(isAppletOutdated(key, 'a')).toBe(false)
  expect(isAppletOutdated(key, 'b')).toBe(true)
  // A list without revisions says nothing about the build.
  expect(isAppletOutdated(key, undefined)).toBe(false)
  // A module loaded without a revision cannot be shown to be current.
  setCachedApplet(key, Promise.resolve({ default: () => null }))
  expect(isAppletOutdated(key, 'a')).toBe(true)
})

test('invalidating forgets the build a module was loaded as', () => {
  const ws = crypto.randomUUID()
  const key = appletKey('views', ws, 'board')
  setCachedApplet(key, Promise.resolve({ default: () => null }), 'a')
  invalidateApplet('views', ws, 'board')
  expect(isAppletOutdated(key, 'b')).toBe(false)
  setCachedApplet(key, Promise.resolve({ default: () => null }), 'a')
  invalidateAppletSegment('views', ws)
  expect(isAppletOutdated(key, 'b')).toBe(false)
})

test('scoped refresh preserves other workspaces; global refresh clears all cached workspaces', () => {
  const first = crypto.randomUUID()
  const second = crypto.randomUUID()
  const keys = [first, second].map(id => appletKey('widgets', id, 'counter'))
  for (const key of keys) setCachedApplet(key, Promise.resolve({ default: () => null }))
  invalidateAppletSegment('widgets', first)
  expect(getCachedApplet(keys[0]!)).toBeUndefined()
  expect(getCachedApplet(keys[1]!)).toBeDefined()
  expect(appletVersion('widgets', first, 'counter')).toBe(1)
  expect(appletVersion('widgets', second, 'counter')).toBe(0)
  invalidateAppletSegment('widgets')
  expect(getCachedApplet(keys[1]!)).toBeUndefined()
  expect(appletVersion('widgets', first, 'counter')).toBe(2)
  expect(appletVersion('widgets', second, 'counter')).toBe(1)
  expect(appletVersion('views', second, 'counter')).toBe(0)
})

afterEach(() => queryClient.clear())
