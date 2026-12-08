import { spyOn } from 'bun:test'

type HeldTimer = { due: number; run: () => void }

// Holds every setTimeout of at least `minDelay` ms and fires it only when the
// test advances the clock, so code with multi-second timers is tested without
// waiting. Shorter timers, intervals, and Bun.sleep keep running in real time.
export function holdTimers(minDelay = 500) {
  const held = new Map<unknown, HeldTimer>()
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  let now = 0
  const setSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((
    handler: (...args: unknown[]) => void,
    delay = 0,
    ...args: unknown[]
  ) => {
    if (delay < minDelay) return originalSet(handler, delay, ...args)
    const id = originalSet(() => {}, 0)
    held.set(id, { due: now + delay, run: () => handler(...args) })
    return id
  }) as typeof setTimeout)
  const clearSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(((id: unknown) => {
    held.delete(id)
    originalClear(id as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout)

  return {
    // Lets pending work reach its setTimeout, then fires what falls due.
    async advance(elapsed: number) {
      await new Promise(resolve => originalSet(resolve, 0))
      now += elapsed
      const due = [...held].filter(([, timer]) => timer.due <= now)
      for (const [id, timer] of due.sort((a, b) => a[1].due - b[1].due)) {
        if (held.delete(id)) timer.run()
      }
    },
    restore() {
      setSpy.mockRestore()
      clearSpy.mockRestore()
      held.clear()
    }
  }
}
