import { afterEach, expect, test } from 'bun:test'
import { act } from 'react'
import { Route } from 'wouter'
import type { HarnessStatus } from '@/lib/types'
import { getCurrentProfile } from '../collab/host-state'
import { setIdentity } from '../identity/store'
import {
  cleanupAccount,
  mountAccount,
  type AccountFixtureOptions
} from '../account/account-test-utils'
import { useWorkspaceMembership } from '../collab/members/hooks'
import { useAccount } from '../account/account-provider'
import { SettingsPage } from './settings-page'
afterEach(cleanupAccount)
test('settings retain profile and general settings without organization user controls', async () => {
  const ui = await mountAccount({ children: <SettingsPage /> })
  await ui.settle()
  expect([...ui.document.querySelectorAll('h2')].map(element => element.textContent)).toEqual([
    'Profile',
    'Agents',
    'General'
  ])
  expect(ui.document.querySelector<HTMLInputElement>('#profile-email')?.value).toBe(
    'alex@example.com'
  )
  expect(ui.document.querySelector('#invite-email')).toBeNull()
  expect(ui.calls.some(call => call.path.includes('organization'))).toBe(false)
})
test('name saves preserve avatar and update the visible identity', async () => {
  const ui = await mountAccount({ children: <SettingsPage /> })
  const input = ui.document.querySelector<HTMLInputElement>('input:not([type="file"])')!
  await ui.type(input, 'New name')
  await act(async () => input.dispatchEvent(new ui.window.Event('focusout', { bubbles: true })))
  await ui.settle()
  expect(getCurrentProfile()).toMatchObject({
    name: 'New name',
    avatar: 'https://example.com/avatar.png'
  })
})
test('a delayed name save cannot restore a previous account', async () => {
  const ui = await mountAccount({ pendingMutation: true, children: <SettingsPage /> })
  const input = ui.document.querySelector<HTMLInputElement>('input:not([type="file"])')!
  await ui.type(input, 'Old response')
  await act(async () => input.dispatchEvent(new ui.window.Event('focusout', { bubbles: true })))
  await act(async () =>
    setIdentity({
      id: 'other',
      type: 'user',
      name: 'Other',
      email: 'other@example.com',
      isAnonymous: false
    })
  )
  await act(async () => ui.mutationRequest.resolve())
  await ui.settle()
  expect(getCurrentProfile()).toMatchObject({ id: 'other', name: 'Other' })
})
test('local settings keep profile readonly and cloud email hidden', async () => {
  const ui = await mountAccount({ environment: 'local', children: <SettingsPage /> })
  expect(ui.document.querySelector('#profile-email')).toBeNull()
  expect(
    ui.document
      .querySelector<HTMLInputElement>('input:not([type="file"])')
      ?.hasAttribute('readOnly')
  ).toBe(true)
  expect(ui.document.querySelector('[aria-label="Change your avatar"]')).toBeNull()
  expect(ui.calls.map(call => call.path)).toEqual([
    '/api/settings',
    '/api/harnesses/status',
    '/api/version'
  ])
})

const signedOut: HarnessStatus = {
  availability: { status: 'login-required', reason: 'Signed out' }
}
const ready: HarnessStatus = { availability: { status: 'available', canLogout: true } }

async function mountAgents(
  harnessRequest: AccountFixtureOptions['harnessRequest'],
  environment: AccountFixtureOptions['environment'] = 'cloud'
) {
  const ui = await mountAccount({
    children: <Route path="/settings" component={SettingsPage} />,
    environment,
    harnessRequest
  })
  await ui.settle()
  return ui
}

test('one click starts ChatGPT login and returns to Settings when ready', async () => {
  const login = { id: 'login', url: 'https://example.com', userCode: 'ABCD-1234' }
  let codex: HarnessStatus = signedOut
  const ui = await mountAgents((path, method) => {
    if (path === '/api/harnesses/codex/auth/login' && method === 'POST') {
      codex = { ...signedOut, login: { state: 'pending', ...login } }
      return Response.json(login)
    }
    return Response.json({ codex })
  })
  await ui.click('Set up ChatGPT')
  expect(ui.document.querySelector('[role="dialog"]')?.textContent).toContain(login.userCode)

  codex = ready
  await act(async () => ui.qc.invalidateQueries({ queryKey: ['harness-status'] }))
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"]')).toBeNull()
  expect(ui.document.querySelector('[aria-label="More options for ChatGPT"]')).not.toBeNull()
  expect(ui.calls.some(call => call.path.includes('/onboarding'))).toBe(false)
  expect(ui.navigations).toEqual([])
})

test('a resumed startup that disappears offers a manual retry', async () => {
  let starting = true
  const ui = await mountAgents(() =>
    Response.json({ codex: starting ? { ...signedOut, login: { state: 'starting' } } : signedOut })
  )
  await ui.click('Set up ChatGPT')
  const buttons = ui.document.querySelectorAll('[role="dialog"] button')
  expect([...buttons].map(button => button.textContent)).toEqual(['Skip for now'])
  starting = false
  await act(async () => ui.qc.invalidateQueries({ queryKey: ['harness-status'] }))
  await ui.settle()
  expect(ui.calls.some(call => call.path.endsWith('/login'))).toBe(false)
  expect(ui.document.querySelector('[role="alert"]')?.textContent).toBe('Sign-in did not complete')
  await ui.click('Try again')
  expect(ui.calls.filter(call => call.path.endsWith('/login'))).toHaveLength(1)
})

test('failed logout keeps the account ready and allows an immediate retry', async () => {
  let attempts = 0
  const ui = await mountAgents((path, method) => {
    if (path === '/api/harnesses/codex/auth/logout' && method === 'POST') {
      return ++attempts === 1
        ? new Response('Failed', { status: 409 })
        : Response.json({ ok: true })
    }
    return Response.json({ codex: attempts < 2 ? ready : signedOut })
  })
  await ui.click('More options for ChatGPT')
  await ui.click('Log out')
  expect(ui.document.querySelector('[role="alert"]')).not.toBeNull()
  await ui.click('More options for ChatGPT')
  await ui.click('Log out')
  expect(ui.document.querySelector('[aria-label="Set up ChatGPT"]')).not.toBeNull()
})

test('the only ready agent can replace a signed-out default', async () => {
  const ui = await mountAgents(() =>
    Response.json({ 'claude-code': signedOut, codex: { availability: { status: 'available' } } })
  )
  await act(async () => {
    ui.qc.setQueryData(['app-settings'], { defaultHarness: 'claude-code' })
  })
  await ui.settle()
  await ui.click('More options for ChatGPT')
  await ui.click('Make default')
  expect(ui.calls.at(-1)?.body).toEqual({ defaultHarness: 'codex' })
  expect(ui.document.querySelector('[aria-label="ChatGPT"] [role="status"]')?.textContent).toBe(
    'Ready'
  )
  expect(ui.document.querySelector('[aria-label="More options for ChatGPT"]')).toBeNull()
})

test('a failed Claude login start waits for an explicit retry', async () => {
  let attempts = 0
  const ui = await mountAgents(path => {
    if (path === '/api/harnesses/claude-code/auth/login') {
      attempts++
      return new Response('Unable to start login', { status: 500 })
    }
    return Response.json({ 'claude-code': signedOut })
  })
  await ui.click('Set up Claude')
  expect(ui.document.querySelector('[role="alert"]')?.textContent).toBe('Unable to start login')
  expect(attempts).toBe(1)
  await ui.click('Try again')
  expect(attempts).toBe(2)
})

test('opening local installation instructions does not start login', async () => {
  const codex = { availability: { status: 'unavailable', code: 'not-installed' } }
  const ui = await mountAgents(() => Response.json({ codex }), 'local')
  expect(ui.document.querySelector('[aria-label="ChatGPT"] [role="status"]')?.textContent).toBe(
    'Needs setup'
  )
  await ui.click('Set up ChatGPT')
  expect(ui.document.querySelector('[role="dialog"]')?.textContent).toContain('Install ChatGPT')
  expect(ui.calls.some(call => call.path.includes('/auth/'))).toBe(false)
})

test('external accounts and ACP agents can be defaults without login controls', async () => {
  const external = { availability: { status: 'available' } }
  const ui = await mountAgents(() =>
    Response.json({
      codex: external,
      'acp:demo': { ...external, name: 'Demo agent' },
      hermes: external,
      openclaw: external
    })
  )
  expect(ui.document.body.textContent).not.toMatch(/Log out|Set up|Hermes|OpenClaw/)
  await ui.click('More options for Demo agent')
  expect(ui.document.body.textContent).not.toContain('Log out')
  await ui.click('Make default')
  expect(ui.calls.at(-1)?.body).toEqual({ defaultHarness: 'acp:demo' })
  expect(ui.document.querySelector('[aria-label="Demo agent"] [role="status"]')?.textContent).toBe(
    'Default'
  )
  expect(ui.document.querySelector('[aria-label="More options for Demo agent"]')).toBeNull()
  await ui.click('More options for ChatGPT')
  expect(ui.document.body.textContent).not.toContain('Log out')
  await ui.click('Make default')
  expect(ui.document.querySelector('[aria-label="Demo agent"] [role="status"]')?.textContent).toBe(
    'Ready'
  )
})

test('Settings hides failed checks and retries when reopened', async () => {
  let checks = 0
  const ui = await mountAgents(() => {
    if (++checks === 1) return new Response('Offline', { status: 503 })
    return Response.json({ codex: ready, 'claude-code': { availability: { status: 'available' } } })
  })
  expect(ui.document.body.textContent).not.toContain('Agents')
  expect(checks).toBe(1)
  await act(async () => ui.location.navigate('/'))
  await act(async () => ui.location.navigate('/settings'))
  await ui.settle()
  expect(ui.document.body.textContent).toContain('ChatGPT')
  expect(ui.document.body.textContent).toContain('Claude')
})

test('signed-out settings navigate to cloud login', async () => {
  const ui = await mountAccount({ signedOut: true, children: <SettingsPage /> })
  expect(ui.navigations).toEqual(['/cloud/login'])
})

function MembershipProfileProbe() {
  const snapshot = useWorkspaceMembership('one')
  const account = useAccount()
  return (
    <>
      <output data-owner>{JSON.stringify(snapshot.members?.[0])}</output>
      <button onClick={() => void account.saveAvatar(new File(['test'], 'avatar.png'))}>
        Change avatar
      </button>
    </>
  )
}
test('profile saves refresh the active workspace owner row without waiting for a cloud event', async () => {
  const ui = await mountAccount({
    children: (
      <>
        <SettingsPage />
        <MembershipProfileProbe />
      </>
    )
  })
  await ui.settle()
  const input = ui.document.querySelector<HTMLInputElement>('input:not([type="file"])')!
  await ui.type(input, 'Renamed owner')
  await act(async () => input.dispatchEvent(new ui.window.Event('focusout', { bubbles: true })))
  await ui.settle()
  expect(ui.document.querySelector('[data-owner]')?.textContent).toContain('Renamed owner')
  await ui.click('Change avatar')
  expect(ui.document.querySelector('[data-owner]')?.textContent).toContain(
    'https://example.com/new.png'
  )
})

test('registered users can change their avatar in settings', async () => {
  const ui = await mountAccount({ children: <SettingsPage /> })
  expect(ui.document.querySelector('[data-slot="avatar"]')).not.toBeNull()
  expect(
    ui.document.querySelector<HTMLButtonElement>('[aria-label="Change your avatar"]')?.disabled
  ).toBe(false)
})
