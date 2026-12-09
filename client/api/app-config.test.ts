import { afterEach, expect, test } from 'bun:test'
import type { StartupResponse } from '@/lib/types'

import { homePath, loadStartup } from './app-config'

const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch')

afterEach(() => {
  if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch)
  else Reflect.deleteProperty(globalThis, 'fetch')
})

test('startup fetches config and Access identity together and keeps config on failure', async () => {
  const startup: StartupResponse = {
    config: { environment: 'local', demo: true, demoInstallUrl: 'https://moi.computer' },
    cloudflareAccessIdentity: null
  }
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async (url: string) => {
      expect(url).toBe('/api/startup')
      return Response.json(startup)
    }
  })
  expect(await loadStartup()).toEqual(startup)
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async () => Response.json({}, { status: 503 })
  })
  expect(await loadStartup()).toBeUndefined()
  expect(homePath()).toBe('/demo')
})

test('home lives at /demo only when the server runs the demo', async () => {
  const serve = (demo: boolean) =>
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async () =>
        Response.json({
          config: { environment: 'cloud', demo, demoInstallUrl: 'https://moi.computer' }
        } satisfies StartupResponse)
    })
  serve(true)
  await loadStartup()
  expect(homePath()).toBe('/demo')
  serve(false)
  await loadStartup()
  expect(homePath()).toBe('/')
})
