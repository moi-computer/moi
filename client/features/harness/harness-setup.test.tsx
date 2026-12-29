import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { renderToStaticMarkup } from 'react-dom/server'
import * as config from '@/client/api/app-config'
import type { LoginHarnessType } from '@/lib/harnesses'
import type { AppEnvironment, HarnessStatus } from '@/lib/types'
import { HarnessSetup } from './harness-setup'

let cfg: ReturnType<typeof spyOn<typeof config, 'useAppConfig'>>
beforeEach(() => {
  cfg = spyOn(config, 'useAppConfig')
})
afterEach(() => cfg.mockRestore())

function render(harness: LoginHarnessType, environment: AppEnvironment, data: HarnessStatus) {
  cfg.mockReturnValue({
    environment,
    demo: false,
    demoInstallUrl: ''
  })
  const client = new QueryClient()
  client.setQueryData(['harness-status'], { [harness]: data })
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <HarnessSetup preselectedHarness={harness} onComplete={() => {}} onSkip={() => {}} />
    </QueryClientProvider>
  )
  client.clear()
  return html
}
const signedOut = { status: 'login-required', reason: 'Sign in' } as const

test('cloud Codex links to device code settings and shows the code and sign-in link', () => {
  const html = render('codex', 'cloud', {
    availability: signedOut,
    login: {
      state: 'pending',
      id: 'test',
      url: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-1234'
    }
  })
  expect(html).toContain(
    'href="https://chatgpt.com/settings/security#security-device-code-sign-in"'
  )
  expect(html).toContain('href="https://auth.openai.com/codex/device"')
  expect(html).toContain('ABCD-1234')
})

test('local Codex uses a browser link without code instructions', () => {
  const html = render('codex', 'local', {
    availability: signedOut,
    login: {
      state: 'pending',
      id: 'test',
      url: 'https://auth.openai.com/authorize'
    }
  })
  expect(html).toContain('href="https://auth.openai.com/authorize"')
  expect(html).not.toContain('Copy code')
  expect(html).not.toContain('Authorization code')
})

test('setup shows a retry when the agent status check fails', () => {
  const failed = render('codex', 'cloud', {
    availability: { status: 'unavailable', reason: 'Network failed' }
  })
  expect(failed).toContain('Couldn’t check whether you’re logged in')
  expect(failed).toContain('Try again')
})

test('setup skips the picker and waits for login without showing a stale error or a second login button', () => {
  for (const login of [
    undefined,
    { state: 'starting' },
    { state: 'failed', reason: 'Sign-in expired' }
  ] as const) {
    const html = render('codex', 'cloud', { availability: signedOut, login })
    expect(html).toContain('aria-label="Loading"')
    expect(html).toContain('Skip for now')
    expect(html).not.toContain('Choose your agent')
    expect(html).not.toContain('Sign-in expired')
    expect(html).not.toContain('Log in')
  }
})

test('local Claude switches to manual code entry only through the trouble action', async () => {
  cfg.mockReturnValue({
    environment: 'local',
    demo: false,
    demoInstallUrl: ''
  })
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const globals = {
    window,
    document,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true
  }
  const descriptors = new Map(
    Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const client = new QueryClient()
  const auth: HarnessStatus = {
    availability: signedOut,
    login: {
      state: 'pending',
      id: 'test',
      url: 'https://example.com/local',
      codeUrl: 'https://example.com/manual'
    }
  }
  client.setQueryData(['harness-status'], { 'claude-code': auth })
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json({ 'claude-code': auth }), {
      preconnect: fetch.preconnect
    })
  )
  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HarnessSetup preselectedHarness="claude-code" onComplete={() => {}} onSkip={() => {}} />
        </QueryClientProvider>
      )
    )
    const link = document.querySelector('a')!
    expect(link.getAttribute('href')).toBe('https://example.com/local')
    await act(async () => {
      link.click()
    })
    expect(document.querySelector('textarea')).toBeNull()
    const trouble = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Having trouble logging in?'
    )!
    await act(async () => {
      trouble.click()
    })
    expect(document.querySelector('a')?.getAttribute('href')).toBe('https://example.com/manual')
    expect(document.querySelector('textarea')?.getAttribute('aria-label')).toBe(
      'Authorization code'
    )
    expect(document.querySelector('button[type="submit"]')?.hasAttribute('disabled')).toBe(true)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    fetchSpy.mockRestore()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('missing local agents offer installation before login; cloud agents do not', () => {
  const missing = {
    availability: { status: 'unavailable', code: 'not-installed', reason: 'Missing' }
  } as const
  const local = render('codex', 'local', missing)
  expect(local).toContain('isn’t installed on your computer yet')
  expect(render('codex', 'cloud', missing)).not.toContain('isn’t installed on your computer yet')
  expect(render('codex', 'local', { availability: signedOut })).not.toContain(
    'isn’t installed on your computer yet'
  )
})
