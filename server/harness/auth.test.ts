import { expect, mock, spyOn, test } from 'bun:test'
import { holdTimers } from '@/lib/testing/held-timers'

import type { HarnessAvailability, HarnessLogin, WorkspaceEntry } from '@/lib/types'

import { createHarnessStore } from './auth'

const ws: WorkspaceEntry = { id: 'w1', path: '/tmp/w1', addedAt: '2026-01-01T00:00:00.000Z' }

const instructions: HarnessLogin = { id: 'attempt', url: 'https://example.com/login' }

const signedOut: HarnessAvailability = {
  status: 'login-required',
  reason: 'Signed out'
}

async function until(cond: () => boolean, ms = 2_000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('condition not met in time')
    await Bun.sleep(5)
  }
}

test('serves the cached availability within the TTL and re-probes after invalidate', async () => {
  let probes = 0
  const store = createHarnessStore({
    probe: async () => {
      probes++
      return { status: 'available' }
    },
    startLogin: async () => instructions,
    publish: () => {},
    availabilityTtlMs: 60_000
  })

  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  expect(probes).toBe(1)

  store.invalidate(ws)
  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  expect(probes).toBe(2)
})

// A workspace switches harness, and a user-configured harness can change or be
// removed: no cached answer may outlive or stand in for another harness's. A
// workspace's env reaches whichever harness runs there.
test('availability is cached per harness and dropped when that harness changes', async () => {
  const probed: string[] = []
  const store = createHarnessStore({
    probe: async context => {
      probed.push(typeof context === 'string' ? context : `${context.id}:${context.harness}`)
      return { status: 'available' }
    },
    startLogin: async () => instructions,
    publish: () => {},
    availabilityTtlMs: 60_000
  })
  const onOne = { ...ws, harness: 'acp:one' as const }
  const onTwo = { ...ws, harness: 'acp:two' as const }

  await store.getAvailability(onOne)
  await store.getAvailability(onTwo)
  await store.getAvailability('acp:one')
  store.invalidateHarness('acp:one')
  await store.getAvailability(onOne)
  await store.getAvailability(onTwo)
  await store.getAvailability('acp:one')
  store.invalidate(onOne)
  await store.getAvailability(onTwo)

  expect(probed).toEqual([
    'w1:acp:one',
    'w1:acp:two',
    'acp:one',
    'w1:acp:one',
    'acp:one',
    'w1:acp:two'
  ])
})

test('a stale available answer is served at once and re-checked in the background', async () => {
  let next: HarnessAvailability = { status: 'available' }
  const publish = mock(() => {})
  const store = createHarnessStore({
    probe: async () => next,
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 0
  })

  await store.getAvailability(ws)
  next = signedOut
  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  await until(() => publish.mock.calls.length === 1)
  expect(await store.getAvailability(ws)).toEqual(signedOut)
})

test('a failed background check keeps the last known answer', async () => {
  const errorLog = spyOn(console, 'error').mockImplementation(() => {})
  let fail = false
  const publish = mock(() => {})
  const store = createHarnessStore({
    probe: async () => {
      if (fail) throw new Error('offline')
      return { status: 'available' }
    },
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 0
  })

  try {
    await store.getAvailability(ws)
    fail = true
    await store.getAvailability(ws)
    await until(() => errorLog.mock.calls.length === 1)
    expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
    expect(publish).not.toHaveBeenCalled()
  } finally {
    errorLog.mockRestore()
  }
})

test('refresh bypasses the TTL and publishes even when nothing else asked', async () => {
  const publish = mock(() => {})
  let probes = 0
  let available = true
  const store = createHarnessStore({
    probe: async () => {
      probes++
      return available ? { status: 'available' } : { status: 'unavailable', reason: 'Signed out' }
    },
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 60_000
  })

  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  expect(probes).toBe(1)

  // The provider was signed out from outside moi; the cache doesn't know yet.
  available = false
  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
  expect(probes).toBe(1)

  expect(await store.refresh(ws)).toEqual({ status: 'unavailable', reason: 'Signed out' })
  expect(probes).toBe(2)
  expect(publish).toHaveBeenCalledTimes(1)
  expect(await store.getAvailability(ws)).toEqual({
    status: 'unavailable',
    reason: 'Signed out'
  })
})

test('concurrent reads share one in-flight probe', async () => {
  let probes = 0
  const store = createHarnessStore({
    probe: async () => {
      probes++
      await Bun.sleep(20)
      return { status: 'available' }
    },
    startLogin: async () => instructions,
    publish: () => {}
  })

  const [a, b] = await Promise.all([store.getAvailability(ws), store.getAvailability(ws)])
  expect(a).toEqual({ status: 'available' })
  expect(b).toEqual({ status: 'available' })
  expect(probes).toBe(1)
})

test('turns a rejected probe into a cached unavailable result', async () => {
  const errorLog = spyOn(console, 'error').mockImplementation(() => {})
  let probes = 0
  const store = createHarnessStore({
    probe: async () => {
      probes++
      throw new Error('gateway down')
    },
    startLogin: async () => instructions,
    publish: () => {},
    availabilityTtlMs: 60_000
  })

  try {
    const expected: HarnessAvailability = {
      status: 'unavailable',
      reason: 'Could not check agent availability'
    }
    expect(await store.getAvailability(ws)).toEqual(expected)
    expect(await store.getAvailability(ws)).toEqual(expected)
    expect(probes).toBe(1)
    expect(errorLog).toHaveBeenCalledTimes(1)
  } finally {
    errorLog.mockRestore()
  }
})

test('a second login start joins the pending ceremony', async () => {
  let starts = 0
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => {
      starts++
      return instructions
    },
    publish: () => {},
    loginPollMs: 10_000
  })

  const [first, second] = await Promise.all([
    store.startLogin('claude-code'),
    store.startLogin('claude-code')
  ])
  const third = await store.startLogin('claude-code')
  expect(first).toEqual(instructions)
  expect(second).toEqual(instructions)
  expect(third).toEqual(instructions)
  expect(starts).toBe(1)
  expect(store.getLogin('claude-code')).toEqual({
    state: 'pending',
    ...instructions
  })
})

test('startup has no instructions until the shared provider call resolves', async () => {
  let finish!: (result: HarnessLogin) => void
  let starts = 0
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: () => {
      starts++
      return new Promise(resolve => {
        finish = resolve
      })
    },
    publish: () => {}
  })
  try {
    const first = store.startLogin('codex')
    const second = store.startLogin('codex')
    expect(store.getLogin('codex')).toEqual({ state: 'starting' })
    expect(starts).toBe(1)
    finish(instructions)
    expect(await first).toEqual(instructions)
    expect(await second).toEqual(instructions)
    expect(store.getLogin('codex')).toEqual({ state: 'pending', ...instructions })
  } finally {
    store.shutdown()
  }
})

test('publishes the completed login and clears the ceremony', async () => {
  const publish = mock(() => {})
  let loggedIn = false
  const store = createHarnessStore({
    probe: async () => (loggedIn ? { status: 'available' } : signedOut),
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 0,
    loginPollMs: 10,
    loginDeadlineMs: 60_000
  })

  await store.getAvailability(ws)
  await store.startLogin('claude-code')
  expect(store.getLogin('claude-code')).toEqual({ state: 'pending', ...instructions })

  loggedIn = true
  await until(() => !store.getLogin('claude-code'))
  expect(publish).toHaveBeenCalledTimes(2)
  expect(store.getLogin('claude-code')).toBeUndefined()
  expect(await store.getAvailability(ws)).toEqual({ status: 'available' })
})

test('publishes one unavailable transition during login and keeps watching for recovery', async () => {
  const publish = mock(() => {})
  let probes = 0
  let availability: HarnessAvailability = signedOut
  const store = createHarnessStore({
    probe: async () => {
      probes++
      return availability
    },
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 0,
    loginPollMs: 5,
    loginDeadlineMs: 60_000
  })

  await store.getAvailability(ws)
  await store.startLogin('claude-code')
  availability = { status: 'unavailable', reason: 'Codex app-server exited' }

  await until(() => probes >= 4)
  expect(publish).toHaveBeenCalledTimes(2)
  expect(store.getLogin('claude-code')).toEqual({
    state: 'pending',
    ...instructions
  })

  availability = { status: 'available' }
  await until(() => !store.getLogin('claude-code'))
  expect(publish).toHaveBeenCalledTimes(3)
  expect(store.getLogin('claude-code')).toBeUndefined()
})

test('a ceremony that never lands fails at the deadline', async () => {
  const publish = mock(() => {})
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => instructions,
    publish,
    availabilityTtlMs: 0,
    loginPollMs: 10,
    loginDeadlineMs: 30
  })

  await store.startLogin('claude-code')
  await until(() => store.getLogin('claude-code')?.state === 'failed')
  expect(store.getLogin('claude-code')).toEqual({
    state: 'failed',
    reason: 'Sign-in did not complete. Try again'
  })

  // A failed ceremony does not block a fresh start.
  let starts = 0
  const restarted = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => {
      starts++
      return instructions
    },
    publish: () => {},
    loginPollMs: 10,
    loginDeadlineMs: 30
  })
  await restarted.startLogin('claude-code')
  await until(() => restarted.getLogin('claude-code')?.state === 'failed')
  await restarted.startLogin('claude-code')
  expect(starts).toBe(2)
})

test('a failed provider start clears the ceremony for retry', async () => {
  let starts = 0
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => {
      starts++
      if (starts === 1) throw new Error('Codex did not return a browser login URL')
      return { id: 'retry', url: 'https://example.com/retry' }
    },
    publish: () => {},
    loginPollMs: 10_000
  })

  await expect(store.startLogin('claude-code')).rejects.toThrow(
    'Codex did not return a browser login URL'
  )
  expect(store.getLogin('claude-code')).toBeUndefined()
  expect(await store.startLogin('claude-code')).toEqual({
    id: 'retry',
    url: 'https://example.com/retry'
  })
  expect(starts).toBe(2)
})

test('workspace invalidation does not clear global harness login', async () => {
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => instructions,
    publish: () => {},
    loginPollMs: 10_000
  })
  await store.startLogin('codex')
  store.invalidate({ ...ws, harness: 'codex' })
  expect(store.getLogin('codex')?.state).toBe('pending')
  expect(store.getLogin('claude-code')).toBeUndefined()
  store.invalidate('codex')
})

test('invalidating a context during login startup prevents a stale watcher', async () => {
  let finish!: (result: HarnessLogin) => void
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: () =>
      new Promise(resolve => {
        finish = resolve
      }),
    publish: () => {
      throw new Error('Invalidated login must not publish')
    }
  })
  const context = 'codex'
  const started = store.startLogin(context)
  store.invalidate(context)
  finish(instructions)
  await started
  expect(store.getLogin(context)).toBeUndefined()
})

test('one global login updates multiple workspaces without sharing their readiness', async () => {
  const first = { ...ws, harness: 'codex' as const }
  const second = { ...first, id: 'w2', path: '/tmp/w2' }
  const publish = mock(() => {})
  let loggedIn = false
  let starts = 0
  const store = createHarnessStore({
    probe: async context => {
      if (typeof context !== 'string' && context.id === second.id) return signedOut
      return loggedIn ? { status: 'available' } : signedOut
    },
    startLogin: async () => {
      starts++
      return instructions
    },
    publish,
    loginPollMs: 5
  })
  await Promise.all([store.startLogin('codex'), store.startLogin('codex')])
  expect(starts).toBe(1)
  expect(publish).toHaveBeenCalledTimes(1)
  expect(store.getLogin('codex')?.state).toBe('pending')
  loggedIn = true
  await until(() => !store.getLogin('codex'))
  expect(await store.getAvailability(first)).toEqual({ status: 'available' })
  expect(store.getLogin('codex')).toBeUndefined()
  expect(await store.getAvailability(second)).toEqual(signedOut)
  expect(publish).toHaveBeenCalledTimes(2)
})

test('keeps device instructions, rejects stale codes, and cancels on invalidation', async () => {
  let cancelled = 0
  let submitted = ''
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => ({
      id: 'attempt-1',
      url: 'https://example.com/device',
      userCode: 'ABCD',
      codeUrl: 'https://example.com/manual',
      cancel: () => {
        cancelled++
      },
      submitCode: code => {
        submitted = code
      }
    }),
    publish: () => {}
  })
  try {
    const first = await store.startLogin('codex')
    expect(await store.startLogin('codex')).toEqual(first)
    expect(first).toEqual({
      id: 'attempt-1',
      url: 'https://example.com/device',
      userCode: 'ABCD',
      codeUrl: 'https://example.com/manual'
    })
    await expect(store.submitCode('codex', 'old-attempt', 'secret')).rejects.toThrow('ended')
    expect(cancelled).toBe(0)
    await store.submitCode('codex', 'attempt-1', 'code#state')
    expect(submitted).toBe('code#state')
    store.invalidate('codex')
    await until(() => cancelled === 1)
    expect(cancelled).toBe(1)
    expect(store.getLogin('codex')).toBeUndefined()
  } finally {
    store.shutdown()
  }
})

test('provider failure stops the login and allows a fresh attempt', async () => {
  let cancelled = 0
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => ({
      id: 'attempt',
      url: 'https://example.com',
      completed: Promise.reject(new Error('Provider refused code')),
      cancel: () => {
        cancelled++
      }
    }),
    publish: () => {},
    loginPollMs: 5
  })
  try {
    await store.startLogin('codex')
    await until(() => store.getLogin('codex')?.state === 'failed')
    expect(cancelled).toBe(1)
  } finally {
    store.shutdown()
  }
})

test('deadline cancels the provider process', async () => {
  let cancelled = 0
  const store = createHarnessStore({
    probe: async () => signedOut,
    startLogin: async () => ({
      id: 'attempt',
      url: 'https://example.com',
      cancel: () => {
        cancelled++
      }
    }),
    publish: () => {},
    loginPollMs: 5,
    loginDeadlineMs: 10
  })
  try {
    await store.startLogin('claude-code')
    await until(() => store.getLogin('claude-code')?.state === 'failed')
    expect(cancelled).toBe(1)
  } finally {
    store.shutdown()
  }
})

test('does not confuse existing credentials with completion of a new login', async () => {
  let finish = () => {}
  const completed = new Promise<void>(resolve => {
    finish = resolve
  })
  const store = createHarnessStore({
    probe: async () => ({ status: 'available' }),
    startLogin: async () => ({ id: 'attempt', url: 'https://example.com', completed }),
    publish: () => {},
    loginPollMs: 5
  })
  try {
    await store.startLogin('codex')
    await Bun.sleep(20)
    expect(store.getLogin('codex')?.state).toBe('pending')
    finish()
    await until(() => !store.getLogin('codex'))
  } finally {
    store.shutdown()
  }
})

test('provider completion rechecks the pending login without waiting for a poll', async () => {
  const done = Promise.withResolvers<void>()
  const store = createHarnessStore({
    probe: async () => ({ status: 'available', canLogout: true }),
    startLogin: async () => ({ ...instructions, completed: done.promise }),
    publish: () => {},
    loginPollMs: 60_000
  })
  try {
    await store.startLogin('codex')
    expect(store.getLogin('codex')?.state).toBe('pending')
    done.resolve()
    await until(() => !store.getLogin('codex'))
    expect(store.current('codex')).toEqual({ status: 'available', canLogout: true })
  } finally {
    store.shutdown()
  }
})

test.each(['poll', 'status request'] as const)(
  'completion during a %s rechecks immediately after the old probe finishes',
  async source => {
    const timers = holdTimers()
    const done = Promise.withResolvers<void>()
    const old = Promise.withResolvers<HarnessAvailability>()
    let probes = 0
    const store = createHarnessStore({
      probe: async () => (++probes === 1 ? old.promise : { status: 'available' }),
      startLogin: async () => ({ ...instructions, completed: done.promise }),
      publish: () => {},
      loginPollMs: 60_000
    })
    try {
      await store.startLogin('codex')
      if (source === 'poll') await timers.advance(60_000)
      else void store.getAvailability('codex')
      await until(() => probes === 1)
      done.resolve()
      await done.promise
      old.resolve(signedOut)
      await until(() => !store.getLogin('codex'), 500)
      expect(probes).toBe(2)
      expect(store.current('codex')).toEqual({ status: 'available' })
    } finally {
      store.shutdown()
      timers.restore()
    }
  }
)

test('old account probes cannot replace the status after logout', async () => {
  const old = Promise.withResolvers<HarnessAvailability>()
  let checkingOld = true
  const store = createHarnessStore({
    probe: async () => (checkingOld ? old.promise : signedOut),
    startLogin: async () => instructions,
    publish: () => {}
  })
  const before = store.getAvailability('codex')
  await Promise.resolve()
  checkingOld = false
  store.invalidateHarness('codex')
  await store.refresh('codex')
  old.resolve({ status: 'available', canLogout: true })
  await before
  expect(store.current('codex')).toEqual(signedOut)
})
