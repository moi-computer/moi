import { isLoginHarness, type HarnessType } from '@/lib/harnesses'
import { Hono } from 'hono'

import type { HarnessStatus } from '@/lib/types'

import { loginShellPath } from '../harness/shell-path'
import { installHarness } from '../harness/install'
import { logoutHarness } from '../harness/logout'
import { getAppConfig } from '../app-config'
import { ensureDefaultHarness } from '../harness/default'
import { harnessStore } from '../harness/auth'
import { allHarnesses, harnessFor, isRegisteredHarness } from '../harness/registry'

export const harnesses = new Hono<{ Variables: { harnessType: HarnessType } }>()

harnesses.get('/status', async c => {
  c.header('Cache-Control', 'no-store')
  const fresh = c.req.query('refresh') === 'true'
  if (fresh) await loginShellPath({ refresh: true })
  const entries = allHarnesses()
  const checked = await Promise.all(
    entries.map(({ id }) => harnessStore.getAvailability(id, fresh))
  )
  // Read the answers together once every agent has one: a background re-check
  // may have replaced an answer while a slower agent was still being probed.
  const statuses: Partial<Record<HarnessType, HarnessStatus>> = {}
  for (const [i, { id, name, iconUrl }] of entries.entries()) {
    const availability = harnessStore.current(id) ?? checked[i]!
    statuses[id] = { name, iconUrl, availability, login: harnessStore.getLogin(id) }
  }
  await ensureDefaultHarness({ checkedIds: Object.keys(statuses) })
  return c.json(statuses)
})

harnesses.use('/:type/*', async (c, next) => {
  const type = c.req.param('type')
  if (!isRegisteredHarness(type)) return c.text('Unknown agent', 404)
  const harness = harnessFor(type)
  if (!harness.startLogin || !harness.authStatus) {
    return c.text('This agent requires terminal sign-in', 409)
  }
  c.set('harnessType', type)
  c.header('Cache-Control', 'no-store')
  await next()
})

harnesses.post('/:type/auth/install', async c => {
  const origin = c.req.header('Origin')
  if (origin && origin !== new URL(c.req.url).origin) return c.text('Invalid origin', 403)
  try {
    const harness = c.get('harnessType')
    await installHarness(harness)
    await harnessStore.refresh(harness)
    return c.json({ ok: true })
  } catch (error) {
    return c.text(error instanceof Error ? error.message : 'Could not install agent', 400)
  }
})

harnesses.post('/:type/auth/logout', async c => {
  const id = c.get('harnessType')
  if (getAppConfig().demo || !isLoginHarness(id)) return c.text('Logout is unavailable', 403)
  // The cloud proxy changes the request host. Require a same-origin browser
  // request and a non-simple content type instead of comparing proxy URLs.
  const site = c.req.header('Sec-Fetch-Site')
  if ((site && site !== 'same-origin') || c.req.header('Content-Type') !== 'application/json')
    return c.text('Invalid logout request', 403)
  try {
    await logoutHarness(id)
    return c.json({ ok: true })
  } catch {
    return c.text('Couldn’t log out. Try again', 409)
  }
})

harnesses.post('/:type/auth/login', async c => {
  try {
    return c.json(await harnessStore.startLogin(c.get('harnessType')))
  } catch (error) {
    return c.text(error instanceof Error ? error.message : 'Could not start sign-in', 500)
  }
})

harnesses.post('/:type/auth/login/:id/code', async c => {
  try {
    const body: unknown = await c.req.json()
    if (
      !body ||
      typeof body !== 'object' ||
      !('code' in body) ||
      typeof body.code !== 'string' ||
      body.code.length > 4096 ||
      !body.code.trim()
    ) {
      return c.text('Enter the authorization code', 400)
    }
    await harnessStore.submitCode(c.get('harnessType'), c.req.param('id'), body.code)
    return c.json({ ok: true })
  } catch (error) {
    return c.text(error instanceof Error ? error.message : 'Could not submit code', 400)
  }
})
