import { pathHarnessAvailability } from './executable'
// Login is global per harness. Workspace readiness is checked independently
// using each workspace’s environment.
import { isAcpHarness } from '@/lib/harness-types'
import type { HarnessLoginState, HarnessAvailability, HarnessLogin, HarnessType } from '@/lib/types'

import { publishEvent } from '../events'
import { harnessFor } from './registry'
import type { HarnessWorkspace, HarnessLoginAttempt } from './types'

// Readiness can target a harness account or an individual workspace.
type HarnessTarget = HarnessType | HarnessWorkspace

// A workspace's answer is per harness too, so one harness's cached readiness
// never stands in for another's.
function entryKey(context: HarnessTarget): string {
  return typeof context === 'string'
    ? `default:${context}`
    : `workspace:${context.id}\0${context.harness ?? 'claude-code'}`
}

export type HarnessStoreOptions = {
  probe: (ws: HarnessTarget) => Promise<HarnessAvailability>
  startLogin: (harness: HarnessType) => Promise<HarnessLoginAttempt>
  publish: () => void
  availabilityTtlMs?: number
  loginPollMs?: number
  loginDeadlineMs?: number
}

type LoginCeremony = {
  state: HarnessLoginState
  // The in-flight provider call; joiners await it instead of starting a
  // second flow. Cleared once settled.
  starting?: Promise<HarnessLogin>
  stop: () => void
  attempt?: HarnessLoginAttempt
  completed?: boolean
}

type HarnessEntry = {
  cached?: { value: HarnessAvailability; checkedAt: number }
  // In-flight probe, shared by concurrent callers.
  probe?: Promise<HarnessAvailability>
  login?: LoginCeremony
}

function failedProbeAvailability(ws: HarnessTarget, err: unknown): HarnessAvailability {
  console.error(`[harness-auth] availability probe failed for ${harnessFor(ws).id}`, err)
  return { status: 'unavailable', reason: 'Could not check agent availability' }
}

function sameAvailability(a: HarnessAvailability, b: HarnessAvailability): boolean {
  if (a.status !== b.status) return false
  if (a.status === 'available' || b.status === 'available') return true
  return (
    a.reason === b.reason &&
    (a.status !== 'unavailable' || b.status !== 'unavailable' || a.code === b.code)
  )
}

// A problem is usually being fixed right now, so notice the fix quickly.
const UNAVAILABLE_TTL_MS = 5_000

export function createHarnessStore(options: HarnessStoreOptions) {
  const ttlMs = options.availabilityTtlMs ?? 60_000
  const unavailableTtlMs = Math.min(ttlMs, UNAVAILABLE_TTL_MS)
  const pollMs = options.loginPollMs ?? 2_000
  const deadlineMs = options.loginDeadlineMs ?? 10 * 60_000
  const entries = new Map<string, HarnessEntry>()

  function entryFor(context: HarnessTarget): HarnessEntry {
    const key = entryKey(context)
    let entry = entries.get(key)
    if (!entry) {
      entry = {}
      entries.set(key, entry)
    }
    return entry
  }

  // Run the probe, shared by concurrent callers, and cache what it returns.
  function probe(ws: HarnessTarget): Promise<HarnessAvailability> {
    const entry = entryFor(ws)
    entry.probe ??= Promise.resolve()
      .then(() => options.probe(ws))
      .then(value => {
        entry.cached = { value, checkedAt: Date.now() }
        return value
      })
      .finally(() => {
        entry.probe = undefined
      })
    return entry.probe
  }

  async function probeFresh(ws: HarnessTarget): Promise<HarnessAvailability> {
    try {
      return await probe(ws)
    } catch (err) {
      const value = failedProbeAvailability(ws, err)
      entryFor(ws).cached = { value, checkedAt: Date.now() }
      return value
    }
  }

  // Re-check a stale "available" without making anyone wait. Clients hear
  // about it only when the answer changed; a probe that could not run keeps
  // the last known answer.
  async function revalidate(ws: HarnessTarget, previous: HarnessAvailability) {
    try {
      const value = await probe(ws)
      if (!sameAvailability(value, previous)) options.publish()
    } catch (err) {
      console.error(`[harness-auth] background probe failed for ${harnessFor(ws).id}`, err)
    }
  }

  // A working agent always answers from memory, however old the snapshot,
  // and is re-checked in the background once it is stale. Anything else
  // waits for a probe: the user is already on a recovery screen, and a
  // wrong "signed out" is worse than a short wait.
  async function getAvailability(ws: HarnessTarget, fresh = false): Promise<HarnessAvailability> {
    const cached = entryFor(ws).cached
    if (fresh || !cached) return probeFresh(ws)
    const available = cached.value.status === 'available'
    const age = Date.now() - cached.checkedAt
    if (age < (available ? ttlMs : unavailableTtlMs)) return cached.value
    if (!available) return probeFresh(ws)
    void revalidate(ws, cached.value)
    return cached.value
  }

  // The latest known answer, without probing.
  function current(ws: HarnessTarget): HarnessAvailability | undefined {
    return entries.get(entryKey(ws))?.cached?.value
  }

  // Bypass the TTL and push the result even if it's unchanged. For callers
  // that suspect the cached snapshot is stale for a reason other than an env
  // change (e.g. a send just failed, which can mean the provider was signed
  // out from outside moi — a `codex logout` in a terminal, say).
  async function refresh(ws: HarnessTarget): Promise<HarnessAvailability> {
    const value = await probeFresh(ws)
    options.publish()
    return value
  }

  function getLogin(context: HarnessType): HarnessLoginState | undefined {
    return entries.get(entryKey(context))?.login?.state
  }

  // Re-probe until the login lands or the deadline passes. One loop per
  // ceremony; a replaced or completed ceremony stops its loop.
  function watch(
    harness: HarnessType,
    login: LoginCeremony,
    initialAvailability: HarnessAvailability
  ) {
    const deadline = Date.now() + deadlineMs
    let stopped = false
    let publishedAvailability = initialAvailability
    let timer: ReturnType<typeof setTimeout>
    login.stop = () => {
      stopped = true
      clearTimeout(timer)
    }
    const tick = async () => {
      const value = await probeFresh(harness)
      if (stopped) return
      const entry = entryFor(harness)
      if (value.status === 'available' && (!login.attempt?.completed || login.completed)) {
        entry.login = undefined
        options.publish()
        return
      }
      if (Date.now() >= deadline) {
        // Keep the failed state so the connection panel can show it; the next
        // startLogin replaces it.
        stopLogin(login)
        login.state = { state: 'failed', reason: 'Sign-in did not complete. Try again' }
        options.publish()
        return
      }
      if (!sameAvailability(value, publishedAvailability)) {
        publishedAvailability = value
        options.publish()
      }
      timer = setTimeout(tick, pollMs)
      timer.unref?.()
    }
    // Unref'd so a pending ceremony never keeps the process alive on its own.
    timer = setTimeout(tick, pollMs)
    timer.unref?.()
  }

  async function startLogin(harness: HarnessType): Promise<HarnessLogin> {
    const entry = entryFor(harness)
    // Concurrent starts share the provider call; active attempts reuse their instructions.
    const current = entry.login
    if (current?.starting) return current.starting
    if (current?.state.state === 'pending') {
      const { state: _state, ...instructions } = current.state
      return instructions
    }

    if (current) stopLogin(current)
    const starting = options.startLogin(harness).then(attempt => {
      const { completed, cancel: _cancel, submitCode: _submitCode, ...instructions } = attempt
      login.attempt = attempt
      if (entry.login !== login) {
        stopLogin(login)
      }
      void completed?.then(
        () => {
          login.completed = true
        },
        () => {
          if (entry.login !== login) return
          stopLogin(login)
          login.state = { state: 'failed', reason: 'Sign-in failed or expired. Try again' }
          void refresh(harness)
        }
      )
      return instructions
    })
    const login: LoginCeremony = { state: { state: 'starting' }, starting, stop: () => {} }
    entry.login = login
    try {
      const result = await starting
      if (entry.login !== login) return result
      login.starting = undefined
      if (login.state.state === 'starting') login.state = { state: 'pending', ...result }
      const availability = entry.cached?.value ?? {
        status: 'login-required',
        reason: 'Waiting for sign-in'
      }
      options.publish()
      if (login.state.state === 'pending') watch(harness, login, availability)
      return result
    } catch (err) {
      if (entry.login === login) entry.login = undefined
      throw err
    }
  }

  // Drop the cached snapshot so the next read re-probes (e.g. after an env
  // change swaps credentials). For a workspace, every harness's answer goes:
  // its env reaches whichever harness runs there later too.
  function invalidate(context: HarnessTarget) {
    if (typeof context === 'string') {
      const entry = entries.get(entryKey(context))
      if (entry) clearEntry(entry)
      return
    }
    const prefix = `workspace:${context.id}\0`
    for (const [key, entry] of entries) if (key.startsWith(prefix)) clearEntry(entry)
  }

  // Every cached answer for a harness whose setup changed (a user-configured
  // harness reinstalled, edited or removed).
  function invalidateHarness(harness: HarnessType) {
    for (const [key, entry] of entries) {
      if (key === entryKey(harness) || key.endsWith(`\0${harness}`)) clearEntry(entry)
    }
  }

  function clearEntry(entry: HarnessEntry) {
    entry.cached = undefined
    if (entry.login) stopLogin(entry.login)
    entry.login = undefined
  }

  function stopLogin(login: LoginCeremony) {
    login.stop()
    void Promise.resolve()
      .then(() => login.attempt?.cancel?.())
      .catch(() => {})
  }

  function activeLogin(harness: HarnessType, id: string) {
    const login = entryFor(harness).login
    if (!login || login.state.state !== 'pending' || login.state.id !== id) {
      throw new Error('This sign-in attempt has ended. Start again')
    }
    return login
  }

  async function submitCode(harness: HarnessType, id: string, code: string) {
    const login = activeLogin(harness, id)
    if (!login.attempt?.submitCode) throw new Error('This sign-in does not accept a code')
    await login.attempt.submitCode(code)
  }

  function shutdown() {
    for (const entry of entries.values()) {
      if (entry.login) stopLogin(entry.login)
      entry.login = undefined
    }
  }

  return {
    getAvailability,
    current,
    refresh,
    getLogin,
    startLogin,
    submitCode,
    invalidate,
    invalidateHarness,
    shutdown
  }
}

export type HarnessStore = ReturnType<typeof createHarnessStore>

export const harnessStore = createHarnessStore({
  probe: async context => {
    const harness = harnessFor(context)
    if (typeof context !== 'string') {
      return (await harness.availability?.(context)) ?? { status: 'available' }
    }
    if (!harness.authStatus) {
      // The agent's own check, else (OpenClaw) its executable on PATH. Every
      // ACP harness has its own check.
      if (harness.availability) return harness.availability()
      return isAcpHarness(harness.id)
        ? { status: 'available' }
        : pathHarnessAvailability(harness.id)
    }
    const runtime = await harness.availability?.()
    if (runtime && runtime.status !== 'available') return runtime
    return harness.authStatus()
  },
  startLogin: harness => {
    const start = harnessFor(harness).startLogin
    if (!start) throw new Error('This agent requires terminal sign-in')
    return start()
  },
  publish: () => publishEvent({ type: 'harness:changed' })
})
