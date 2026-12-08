import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/client/api/query-client'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { act } from 'react'
import { toast } from '@/client/components/ui/toast'
import { cleanupAccount, mountAccount } from '../../account/account-test-utils'
import { useWorkspaceMembership } from '../members/hooks'
import { setAllWorkspaceMembers, setWorkspaceMembers } from '../members/store'
import { renderToStaticMarkup } from 'react-dom/server'
import { IconLayoutDashboard, IconScribble } from '@tabler/icons-react'
import { Router } from 'wouter'

import type { Profile, Connection } from '@/lib/collab/types'

import { seedWorkspaceInfo } from '../../workspace/workspace-test-utils'
import { AgentInvite } from './agent-invite'
import { WorkspaceSharingMenu } from './workspace-sharing-menu'
import { summarizeMemberPresence } from '../presence/member-profiles'
import { WorkspaceMembers } from './workspace-members'
import { Popover } from '@/client/components/ui/popover'
import { createFakeEngine } from '../testing/fake-engine'
import type { FakeEngineOptions } from '../testing/fake-engine'
import { CollabContext, CollabProvider } from '../presence/provider'
import { holdTimers } from '@/lib/testing/held-timers'

const self = { type: 'user', id: 'self', name: 'Self', color: 'emerald' } as const
const active = { type: 'user', id: 'active', name: 'Active colleague', color: 'blue' } as const
const away = { type: 'user', id: 'away', name: 'Away colleague', color: 'blue' } as const
const offline = Array.from(
  { length: 3 },
  (_, index) =>
    ({
      type: 'user',
      id: `offline-${index}`,
      name: `Offline colleague ${index}`,
      color: 'blue'
    }) as const
)

function connection(user: Profile, page: string | null): Connection {
  return {
    connectionId: user.id,
    identityId: user.id,
    location: page === null ? null : { page, status: 'active' },
    presence: []
  }
}

function describeTab(tab: string) {
  if (tab === 'overview') return { label: 'Overview', Icon: IconLayoutDashboard }
  if (tab === 'scratchpad') return { label: 'Scratchpad', Icon: IconScribble }
  return null
}

function renderSharingMenu(options: FakeEngineOptions) {
  const engine = createFakeEngine({ page: 'overview', ...options })
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Router ssrPath="/workspace/test/overview">
        <CollabContext value={engine}>
          <WorkspaceSharingMenu workspaceId="test" describeTab={describeTab} onOpenTab={() => {}} />
        </CollabContext>
      </Router>
    </QueryClientProvider>
  )
}

function renderMembersPanel(options: FakeEngineOptions) {
  const engine = createFakeEngine({ page: 'overview', ...options })
  function Panel() {
    const membership = useWorkspaceMembership('test')
    return (
      <WorkspaceMembers
        workspaceId="test"
        membership={membership}
        profiles={summarizeMemberPresence(engine.getProfilesSnapshot().connections, {
          currentProfile: options.self,
          profiles: options.profiles ?? [],
          page: 'overview'
        })}
      />
    )
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Router ssrPath="/workspace/test/overview">
        <CollabContext value={engine}>
          <Popover>
            <Panel />
          </Popover>
        </CollabContext>
      </Router>
    </QueryClientProvider>
  )
}

test('menu stays visible for a single member even with multiple open tabs', () => {
  expect(
    renderSharingMenu({
      self,
      profiles: [self],
      otherConnections: [connection(self, 'scratchpad')]
    })
  ).toContain('aria-label="Members in this workspace"')
})

test('header shows only active profiles, reversed from the popup order', () => {
  const html = renderSharingMenu({
    self,
    profiles: [...offline, active, self, away],
    otherConnections: [connection(active, 'overview'), connection(away, null)]
  })
  expect(html).toContain('aria-label="Active colleague"')
  expect(html).not.toContain('aria-label="Away colleague"')
  expect(html).not.toContain('Offline colleague')
  expect(html.indexOf('aria-label="Active colleague"')).toBeLessThan(
    html.indexOf('aria-label="Self"')
  )
})

test('header limits active avatars to four and puts the overflow on the left', () => {
  const peers = Array.from(
    { length: 5 },
    (_, i) => ({ type: 'user', id: `p${i}`, name: `Peer ${i}`, color: 'blue' }) as const
  )
  const html = renderSharingMenu({
    self,
    profiles: [...peers, self],
    otherConnections: peers.map(p => connection(p, 'overview'))
  })
  expect(html.indexOf('+2')).toBeGreaterThan(-1)
  expect(html.indexOf('+2')).toBeLessThan(html.indexOf('aria-label="Peer 2"'))
  expect(html).toMatch(/<div[^>]*inert=""[^>]*><button[^>]*aria-label="Peer 3"/)
  const labels = ['Peer 2', 'Peer 1', 'Peer 0', 'Self']
  for (let i = 1; i < labels.length; i++) {
    expect(html.indexOf(`aria-label="${labels[i - 1]}"`)).toBeLessThan(
      html.indexOf(`aria-label="${labels[i]}"`)
    )
  }
})

test('popup puts self first, active members next, and preserves remaining member order', () => {
  const html = renderMembersPanel({
    self,
    profiles: [offline[0], away, active, self],
    otherConnections: [connection(active, 'scratchpad'), connection(away, null)]
  })
  const order = [self, active, offline[0], away]
  for (let i = 1; i < order.length; i++) {
    expect(html.indexOf(`aria-label="${order[i - 1].name}"`)).toBeLessThan(
      html.indexOf(`aria-label="${order[i].name}"`)
    )
  }
  expect(html).not.toContain('>Scratchpad<')
  expect(html).not.toContain('>Away<')
  expect(html).not.toContain('>Offline<')
})

test('member rows show name and email, falling back to email for missing names', () => {
  const named = { ...active, email: 'active@example.com' }
  const unnamed = { ...away, name: '', email: 'away@example.com' }
  const html = renderMembersPanel({ self, profiles: [self, named, unnamed] })
  expect(html).toContain('>Active colleague<')
  expect(html).toContain('>active@example.com<')
  expect(html.match(/>away@example.com</g)).toHaveLength(2)
})

test('an authoritative empty directory does not leak live profiles into avatars', () => {
  const html = renderSharingMenu({
    self,
    profiles: [],
    otherConnections: [connection(active, 'overview')]
  })
  expect(html).not.toContain('aria-label="Self"')
  expect(html).not.toContain('Active colleague')
})

test('menu stays visible without a current user', () => {
  expect(
    renderSharingMenu({
      self: undefined,
      profiles: [active],
      otherConnections: [connection(active, 'overview')]
    })
  ).toContain('aria-label="Members in this workspace"')
})

describe('workspace sharing', () => {
  afterEach(cleanupAccount)

  test('Copy prompt copies the current workspace name and the returned invite URL', async () => {
    const ui = await mountAccount({
      pendingMutation: true,
      pendingMutationPaths: ['/agent-invitations'],
      children: <AgentInvite workspaceId="one" workspaceName="SF Trip" />
    })
    seedWorkspaceInfo('one', { user_id: 'alice', workspace_id: 'board' }, ui.qc)
    const copied: string[] = []
    const notification = spyOn(toast, 'add')
    const timers = holdTimers()
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text)
        }
      }
    })
    try {
      const path = '/cloud/api/workspaces/alice:board/agent-invitations'
      expect(ui.calls.some(call => call.path === path)).toBe(false)
      ui.failures.mutation = true
      const button = [...ui.document.querySelectorAll('button')].find(
        button => button.textContent === 'Copy prompt'
      )!
      await ui.click('Copy prompt')
      expect(button.textContent).toBe('Copy prompt')
      expect(button.getAttribute('aria-busy')).toBe('true')
      expect(button.querySelector('svg.tabler-icon-text-scan-2')).not.toBeNull()
      await ui.click('Copy prompt')
      expect(ui.calls.filter(call => call.path === path)).toHaveLength(1)
      await act(async () => ui.mutationRequest.resolve())
      expect(copied).toEqual([])
      expect(notification).toHaveBeenCalledWith({
        title: 'Couldn’t copy invite prompt',
        description: 'Only the owner can do that.',
        type: 'error'
      })
      ui.failures.mutation = false
      await ui.click('Copy prompt')
      expect(copied).toEqual([
        'Follow the instructions at this one-time link to join my Moi workspace “SF Trip”: https://example.com/invite/test'
      ])
      expect(button.textContent).toBe('Copied')
      expect(button.querySelector('svg.tabler-icon-check')).not.toBeNull()
      expect(button.disabled).toBe(true)
      button.click()
      expect(notification).toHaveBeenCalledTimes(1)
      await act(() => timers.advance(1550))
      expect(button.textContent).toBe('Copied')
      await act(() => timers.advance(1500))
      expect(button.textContent).toBe('Copy prompt')
      expect(button.disabled).toBe(false)
      expect(ui.calls.filter(call => call.path === path)).toHaveLength(2)
    } finally {
      timers.restore()
      notification.mockRestore()
      if (original) Object.defineProperty(navigator, 'clipboard', original)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  }, 10_000)

  test('disabled presence shows published workspace members and reflects membership updates', async () => {
    const ui = await mountAccount({
      children: (
        <CollabProvider workspaceId="one" enabled={false}>
          <WorkspaceSharingMenu workspaceId="one" describeTab={() => null} onOpenTab={() => {}} />
        </CollabProvider>
      )
    })
    await ui.settle()
    await ui.click('Members in this workspace')
    expect(ui.calls.some(call => call.path.endsWith('/members'))).toBe(false)
    expect(ui.document.body.textContent).toContain('Alex')
    expect(ui.document.body.textContent).not.toContain('Offline')
    expect(ui.document.body.textContent).toContain('Invite your agent')
    expect(ui.document.body.textContent).toContain('Copy prompt')

    const tony = {
      id: 'tony',
      type: 'user',
      name: 'Tony',
      email: 'tony@example.com',
      isAnonymous: false
    } as const
    await act(async () => setWorkspaceMembers('one', { members: [tony], invitations: [] }))
    await ui.settle()
    expect(ui.document.body.textContent).toContain('Tony')
    await act(async () => setWorkspaceMembers('one', { members: [], invitations: [] }))
    await ui.settle()
    expect(ui.document.body.textContent).not.toContain('Tony')
    expect(ui.document.body.textContent).toContain('Alex')
    expect(ui.document.body.textContent).toContain('(You)')
    expect(ui.document.querySelector('[aria-label="Loading workspace members"]')).toBeNull()
    expect(ui.document.querySelector('[aria-label="Members in this workspace"]')).not.toBeNull()
  })

  test('members stay loading until the host publishes its first snapshot', async () => {
    const ui = await mountAccount({
      pendingMembership: true,
      children: (
        <CollabProvider workspaceId="one" enabled={false}>
          <WorkspaceSharingMenu workspaceId="one" describeTab={() => null} onOpenTab={() => {}} />
        </CollabProvider>
      )
    })
    await ui.settle()
    const selfAvatar = () => ui.document.querySelector('[aria-label="Alex (You), open sharing"]')
    expect(selfAvatar()).toBeNull()
    await ui.click('Members in this workspace')
    expect(ui.document.querySelector('[aria-label="Loading workspace members"]')).not.toBeNull()
    expect(ui.calls.some(call => call.path.endsWith('/members'))).toBe(false)
    await act(async () => setAllWorkspaceMembers([]))
    await ui.settle()
    expect(ui.document.querySelector('[aria-label="Loading workspace members"]')).toBeNull()
    expect(selfAvatar()).not.toBeNull()
    const list = ui.document.querySelector('[aria-label="Who has access"]')!
    expect(list.textContent).toContain('Alex')
    expect(list.textContent).toContain('(You)')
    await act(async () => setWorkspaceMembers('one', { members: [], invitations: [] }))
    expect(selfAvatar()).toBeNull()
  })

  test('header navigation, self, overflow, and empty presence keep distinct actions', async () => {
    const peers = [active, away, ...offline.slice(0, 3)]
    const engine = createFakeEngine({
      self,
      profiles: [self, ...peers],
      page: 'overview',
      otherConnections: peers.map(p => connection(p, p === away ? 'views/deleted' : 'scratchpad'))
    })
    const opened: string[] = []
    const ui = await mountAccount({
      children: (
        <CollabContext value={engine}>
          <WorkspaceSharingMenu
            workspaceId="one"
            describeTab={describeTab}
            onOpenTab={tab => opened.push(tab)}
          />
        </CollabContext>
      )
    })
    ui.setMembership({
      members: [self, ...peers].map(profile => ({
        id: profile.id,
        type: 'user',
        name: profile.name,
        email: `${profile.id}@example.com`,
        isAnonymous: false
      })),
      invitations: []
    })
    await ui.settle()
    await act(async () => {
      await ui.qc.invalidateQueries()
    })
    await ui.settle()
    await ui.click('Active colleague')
    expect(opened).toEqual(['scratchpad'])
    expect(ui.document.querySelector('form')).toBeNull()
    await ui.click('Away colleague')
    expect(opened).toEqual(['scratchpad'])
    expect(ui.document.querySelector('form')).toBeNull()
    await act(async () => engine.setOtherConnections(peers.map(p => connection(p, 'overview'))))
    await ui.click('Active colleague')
    expect(opened).toEqual(['scratchpad'])
    await ui.click('Self (You), open sharing')
    expect(ui.document.querySelector('form')).not.toBeNull()
    await ui.click('Self (You), open sharing')
    expect(ui.document.querySelector('form')).toBeNull()
    const profiles = ui.document.querySelector('[aria-label="Active people"]')!
    expect(profiles.textContent).toContain('+2')
    expect(
      Array.from(profiles.querySelectorAll('button, [tabindex]')).some(
        el => el.textContent === '+2'
      )
    ).toBe(false)
    await act(async () => {
      engine.setOtherConnections([])
      engine.setLocation({ page: 'overview', status: 'away' })
    })
    expect(ui.document.querySelector('[aria-label="Self (You), open sharing"]')).not.toBeNull()
    expect(ui.document.querySelector('[aria-label="Active colleague"]')).toBeNull()
    await ui.click('Members in this workspace')
    expect(ui.document.querySelector('form')).not.toBeNull()
    await act(async () => engine.setLocation({ page: 'overview', status: 'active' }))
    expect(ui.document.querySelector('[aria-label="Self (You), open sharing"]')).not.toBeNull()
  })

  test('invitation uses the cloud API, shows a toast and pending invitation, and supports retry', async () => {
    const notification = spyOn(toast, 'add')
    try {
      const ui = await mountAccount({
        pendingMutation: true,
        pendingMutationPaths: ['/invitations'],
        children: (
          <CollabProvider workspaceId="one" enabled={false}>
            <WorkspaceSharingMenu workspaceId="one" describeTab={() => null} onOpenTab={() => {}} />
          </CollabProvider>
        )
      })
      await ui.settle()
      await ui.click('Members in this workspace')
      const input = ui.document.querySelector<HTMLInputElement>('[aria-label="Email"]')!
      await ui.type(input, 'Tony@Example.com')
      const submit = async () => {
        await act(async () => {
          ui.document
            .querySelector('form')!
            .dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }))
        })
        await ui.settle()
      }
      ui.failures.mutation = true
      await submit()
      expect(input.value).toBe('')
      const inviteButton = ui.document.querySelector<HTMLButtonElement>('button[type="submit"]')!
      expect(inviteButton.textContent).toBe('Invite')
      expect(inviteButton.disabled).toBe(true)
      expect(ui.document.body.textContent).not.toContain('Sending…')
      const pendingRow = ui.document.querySelector('[aria-label="Who has access"] li:last-child')!
      expect(pendingRow.textContent?.match(/tony@example.com/g)).toHaveLength(2)
      expect(pendingRow.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
      await act(async () => ui.mutationRequest.resolve())
      await ui.settle()
      expect(input.value).toBe('Tony@Example.com')
      expect(notification).toHaveBeenCalledWith({
        title: 'Couldn’t send invitation',
        description: 'Only the owner can do that.',
        type: 'error'
      })
      expect(ui.document.querySelector('[aria-label="Who has access"]')?.textContent).not.toContain(
        'tony@example.com'
      )
      ui.failures.mutation = false
      await submit()
      expect(ui.calls).toContainEqual({
        path: '/cloud/api/workspaces/one/invitations',
        body: { email: 'tony@example.com', workspaceName: 'First workspace' }
      })
      expect(input.value).toBe('')
      expect(notification).toHaveBeenCalledWith({
        title: 'Invitation sent',
        description: 'Sent to tony@example.com',
        type: 'success'
      })
      expect(
        ui.document
          .querySelector('[aria-label="Who has access"]')
          ?.textContent?.match(/tony@example.com/g)
      ).toHaveLength(2)
    } finally {
      notification.mockRestore()
    }
  })

  for (const existing of ['member', 'invitation'] as const) {
    test(`duplicate ${existing} clears the form without sending or adding a row`, async () => {
      const notification = spyOn(toast, 'add')
      try {
        const ui = await mountAccount({
          children: (
            <CollabProvider workspaceId="one" enabled={false}>
              <WorkspaceSharingMenu
                workspaceId="one"
                describeTab={() => null}
                onOpenTab={() => {}}
              />
            </CollabProvider>
          )
        })
        ui.setMembership({
          members: [
            { id: 'me', type: 'user', name: 'Alex', email: 'alex@example.com', isAnonymous: false }
          ],
          invitations:
            existing === 'invitation'
              ? [
                  {
                    id: 'invite-tony',
                    email: 'tony@example.com',
                    expiresAt: '2099-01-01T00:00:00Z'
                  }
                ]
              : []
        })
        await ui.settle()
        await ui.click('Members in this workspace')
        const list = ui.document.querySelector('[aria-label="Who has access"]')!
        const rows = list.children.length
        const address = existing === 'member' ? 'alex@example.com' : 'tony@example.com'
        const input = ui.document.querySelector<HTMLInputElement>('[aria-label="Email"]')!
        await ui.type(input, address.toUpperCase())
        await act(async () => {
          ui.document
            .querySelector('form')!
            .dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }))
        })
        await ui.settle()
        expect(input.value).toBe('')
        expect(
          ui.document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled
        ).toBe(true)
        expect(list.children.length).toBe(rows)
        expect(ui.calls.filter(call => call.path.endsWith('/invitations'))).toHaveLength(0)
        expect(notification).toHaveBeenCalledWith({
          title:
            existing === 'member'
              ? 'The user is already in this workspace'
              : 'The user is already invited',
          type: 'info'
        })
      } finally {
        notification.mockRestore()
      }
    })
  }

  for (const code of ['ALREADY_MEMBER', 'ALREADY_OWNER', 'ALREADY_INVITED']) {
    test(`API ${code} shows information and keeps the input cleared`, async () => {
      const notification = spyOn(toast, 'add')
      try {
        const ui = await mountAccount({
          children: (
            <CollabProvider workspaceId="one" enabled={false}>
              <WorkspaceSharingMenu
                workspaceId="one"
                describeTab={() => null}
                onOpenTab={() => {}}
              />
            </CollabProvider>
          )
        })
        await ui.settle()
        await ui.click('Members in this workspace')
        const fetch = globalThis.fetch
        spyOn(globalThis, 'fetch').mockImplementation(
          Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) =>
              String(input).endsWith('/invitations')
                ? Response.json({ code, message: 'Duplicate' }, { status: 409 })
                : fetch(input, init),
            { preconnect: fetch.preconnect }
          )
        )
        const input = ui.document.querySelector<HTMLInputElement>('[aria-label="Email"]')!
        await ui.type(input, 'Tony@Example.com')
        await act(async () => {
          ui.document
            .querySelector('form')!
            .dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }))
        })
        await ui.settle()
        await ui.settle()
        expect(input.value).toBe('')
        expect(
          ui.document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled
        ).toBe(true)
        expect(
          ui.document.querySelector('[aria-label="Who has access"]')!.textContent
        ).not.toContain('tony@example.com')
        expect(notification).toHaveBeenCalledWith({
          title:
            code === 'ALREADY_INVITED'
              ? 'The user is already invited'
              : 'The user is already in this workspace',
          type: 'info'
        })
      } finally {
        notification.mockRestore()
      }
    })
  }

  test('the sharing menu removes members, revokes invitations and restores failed removals', async () => {
    const notification = spyOn(toast, 'add')
    try {
      const ui = await mountAccount({
        children: (
          <CollabProvider workspaceId="one" enabled={false}>
            <WorkspaceSharingMenu workspaceId="one" describeTab={() => null} onOpenTab={() => {}} />
          </CollabProvider>
        )
      })
      await ui.settle()
      const data = {
        members: [
          { id: 'me', type: 'user', name: 'Alex', email: 'alex@example.com', isAnonymous: false },
          {
            id: 'tony',
            type: 'user',
            name: 'Tony',
            email: 'tony@example.com',
            isAnonymous: false,
            membershipId: 'member-tony'
          }
        ],
        invitations: [
          { id: 'invite-sam', email: 'sam@example.com', expiresAt: '2030-01-01T00:00:00Z' }
        ]
      } as const
      const snapshot = { members: [...data.members], invitations: [...data.invitations] }
      ui.setMembership(snapshot)
      await act(async () => setWorkspaceMembers('one', snapshot))
      await ui.click('Members in this workspace')
      const list = ui.document.querySelector('[aria-label="Who has access"]')!
      expect(list.querySelectorAll('li')).toHaveLength(3)
      expect(list.textContent).toContain('Tony')
      expect(list.textContent).toContain('sam@example.com')
      expect(list.children[0]!.querySelector('button')).toBeNull()
      ui.failures.mutation = true
      await ui.click('More options', list.querySelector('li:has([aria-label="Tony"])')!)
      await ui.click('Remove')
      expect(list.textContent).toContain('Tony')
      expect(notification).toHaveBeenCalledWith({
        title: 'Couldn’t remove member',
        description: 'Only the owner can do that.',
        type: 'error'
      })
      ui.failures.mutation = false
      await ui.click('More options', list.querySelector('li:has([aria-label="Tony"])')!)
      await ui.click('Remove')
      expect(ui.calls.some(call => call.path.endsWith('/members/member-tony'))).toBe(true)
      expect(list.textContent).not.toContain('Tony')
      expect(list.textContent).toContain('sam@example.com')
      await ui.click('More options', list.lastElementChild!)
      await ui.click('Revoke invitation')
      expect(ui.calls.some(call => call.path.endsWith('/invitations/invite-sam'))).toBe(true)
      expect(list.textContent).not.toContain('sam@example.com')
      expect(list.textContent).toContain('Alex')
    } finally {
      notification.mockRestore()
    }
  })
})
