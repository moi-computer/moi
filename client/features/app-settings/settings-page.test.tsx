import { afterEach, expect, test } from 'bun:test'
import { act } from 'react'
import { Route } from 'wouter'
import { getCurrentProfile } from '../collab/host-state'
import { setIdentity } from '../identity/store'
import { cleanupAccount, mountAccount } from '../account/account-test-utils'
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
  expect(ui.calls.map(call => call.path)).toEqual(['/api/harnesses/status', '/api/version'])
})

const signedOut = { status: 'login-required', reason: 'Signed out' }
const ready = { status: 'available', canLogout: true }
const instructions = { id: 'login', url: 'https://example.com' }

test.each(['local', 'cloud'] as const)(
  'one click starts ChatGPT login and returns to %s Settings when ready',
  async environment => {
    let connected = false
    let started = false
    const login = { ...instructions, userCode: environment === 'cloud' ? 'ABCD-1234' : undefined }
    const ui = await mountAccount({
      environment,
      children: <SettingsPage />,
      harnessRequest(path, method) {
        if (path === '/api/harnesses/codex/auth/login' && method === 'POST') {
          started = true
          return Response.json(login)
        }
        return Response.json({
          codex: {
            login: started && !connected ? { state: 'pending', ...login } : undefined,
            availability: connected ? ready : signedOut
          },
          'claude-code': { availability: { status: 'available' } }
        })
      }
    })
    await ui.settle()
    expect(ui.document.body.textContent).not.toContain('Claude')
    await ui.click('Log in ChatGPT')
    await ui.settle()
    expect(ui.document.querySelector('[role="dialog"] h1')?.textContent).toBe('Set up ChatGPT')
    expect(ui.document.body.textContent).toContain(login.userCode ?? 'Open ChatGPT')
    expect(ui.calls.filter(call => call.path.endsWith('/login'))).toHaveLength(1)
    expect(ui.document.body.textContent).not.toContain('Back to Settings')
    connected = true
    await act(async () => {
      await ui.qc.invalidateQueries({ queryKey: ['harness-status'] })
    })
    await ui.settle()
    expect(ui.document.querySelector('[role="dialog"]')).toBeNull()
    expect(ui.document.querySelector('h1')?.textContent).toBe('Settings')
    expect(ui.document.querySelector('[aria-label="ChatGPT"] [role="status"]')?.textContent).toBe(
      'Ready'
    )
    expect(
      ui.calls.some(call => call.path === '/api/settings' || call.path.includes('/onboarding'))
    ).toBe(false)
    expect(ui.navigations).toEqual([])
  }
)

test('Log in resumes a pending ChatGPT attempt without another request', async () => {
  const ui = await mountAccount({
    children: <SettingsPage />,
    harnessRequest: () =>
      Response.json({
        codex: {
          availability: signedOut,
          login: { state: 'pending', ...instructions, userCode: 'ABCD-1234' }
        }
      })
  })
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"]')).toBeNull()
  expect(ui.document.body.textContent).toContain('Login required')
  await ui.click('Log in ChatGPT')
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"]')?.textContent).toContain('ABCD-1234')
  expect(ui.calls.some(call => call.path.endsWith('/login'))).toBe(false)
})

test('a resumed startup that disappears offers a manual retry', async () => {
  let starting = true
  const ui = await mountAccount({
    children: <SettingsPage />,
    harnessRequest: () =>
      Response.json({
        codex: { availability: signedOut, login: starting ? { state: 'starting' } : undefined }
      })
  })
  await ui.settle()
  await ui.click('Log in ChatGPT')
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"] button')).toBeNull()
  starting = false
  await act(async () => {
    await ui.qc.invalidateQueries({ queryKey: ['harness-status'] })
  })
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"] button')?.textContent).toBe('Log in')
  expect(ui.calls.some(call => call.path.endsWith('/login'))).toBe(false)
  await ui.click('Log in')
  expect(ui.calls.filter(call => call.path.endsWith('/login'))).toHaveLength(1)
})

test('failed logout keeps the account ready and allows an immediate retry', async () => {
  let attempts = 0
  const ui = await mountAccount({
    children: <SettingsPage />,
    harnessRequest(path, method) {
      if (path === '/api/harnesses/codex/auth/logout' && method === 'POST') {
        attempts++
        return attempts === 1
          ? new Response('Failed', { status: 409 })
          : Response.json({ ok: true })
      }
      return Response.json({ codex: { availability: attempts < 2 ? ready : signedOut } })
    }
  })
  await ui.settle()
  await ui.click('Log out ChatGPT')
  expect(ui.document.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t log out')
  expect(ui.document.body.textContent).toContain('Ready')
  await ui.click('Log out ChatGPT')
  expect(ui.document.body.textContent).toContain('Login required')
  expect(ui.document.querySelector('[aria-label="Log in ChatGPT"]')).not.toBeNull()
})

test('a failed Claude login start waits for an explicit retry', async () => {
  let attempts = 0
  const ui = await mountAccount({
    children: <SettingsPage />,
    harnessRequest(path) {
      if (path === '/api/harnesses/claude-code/auth/login') {
        attempts++
        return new Response('Unable to start login', { status: 500 })
      }
      return Response.json({ 'claude-code': { availability: { status: 'login-required' } } })
    }
  })
  await ui.settle()
  await ui.click('Log in Claude')
  await ui.settle()
  expect(ui.document.querySelector('[role="alert"]')?.textContent).toBe('Unable to start login')
  expect(attempts).toBe(1)
  await ui.click('Log in')
  expect(attempts).toBe(2)
})

test('opening local installation instructions does not start login', async () => {
  const ui = await mountAccount({
    environment: 'local',
    children: <SettingsPage />,
    harnessRequest: () =>
      Response.json({
        codex: { availability: { status: 'unavailable', code: 'not-installed' } }
      })
  })
  await ui.settle()
  await ui.click('Install ChatGPT')
  await ui.settle()
  expect(ui.document.querySelector('[role="dialog"]')?.textContent).toContain('Install ChatGPT')
  expect(ui.calls.some(call => call.path.includes('/auth/'))).toBe(false)
})

test('hides the entire section when both providers use external credentials', async () => {
  const external = { availability: { status: 'available' } }
  const ui = await mountAccount({
    children: <SettingsPage />,
    harnessRequest: () => Response.json({ codex: external, 'claude-code': external })
  })
  await ui.settle()
  expect(ui.document.body.textContent).not.toContain('Agents')
})

test('Settings hides failed checks and retries when reopened', async () => {
  let checks = 0
  const ui = await mountAccount({
    children: <Route path="/settings" component={SettingsPage} />,
    harnessRequest() {
      checks++
      if (checks === 1) return new Response('Offline', { status: 503 })
      return Response.json({
        codex: { availability: { status: 'login-required', reason: 'Signed out' } },
        'claude-code': {
          availability:
            checks === 2
              ? { status: 'unavailable', reason: 'Probe failed' }
              : { status: 'available', canLogout: true }
        }
      })
    }
  })
  async function reopen() {
    await act(async () => ui.location.navigate('/'))
    await act(async () => ui.location.navigate('/settings'))
    await ui.settle()
  }
  await ui.settle()
  expect(ui.document.body.textContent).toContain('General')
  expect(ui.document.body.textContent).not.toContain('Agents')
  expect(checks).toBe(1)
  await reopen()
  expect(ui.document.body.textContent).toContain('ChatGPT')
  expect(ui.document.body.textContent).not.toContain('Claude')
  expect(ui.document.body.textContent).not.toContain('Try again')
  await reopen()
  expect(ui.document.body.textContent).toContain('Claude')
  expect(checks).toBe(3)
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
