import type { HarnessStatuses } from '@/lib/types'
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseHTML } from 'linkedom'

import { Dialog } from '@/client/components/ui/dialog'
import { WorkspaceAgentSelector } from './workspace-agent-selector'

const unavailable = {
  availability: { status: 'unavailable', code: 'not-installed', reason: 'Not installed' }
} as const
const missing: HarnessStatuses = {
  'claude-code': unavailable,
  codex: unavailable,
  openclaw: unavailable,
  hermes: unavailable
}

function renderStep(data?: HarnessStatuses, isFetching = false, shared = false) {
  const html = renderToStaticMarkup(
    createElement(
      Dialog,
      { open: true },
      createElement(WorkspaceAgentSelector, {
        title: 'Create new workspace',
        harnesses: {
          data,
          isFetching,
          isPending: !data && isFetching,
          isError: !data && !isFetching
        },
        shared,
        emptyMessage: 'Install Claude or ChatGPT to create a new workspace.',
        selectedHarness: 'claude-code',
        isPending: false,
        secondaryAction: null,
        primaryLabel: 'Create workspace',
        onHarnessChange: () => {},
        onSubmit: () => {}
      })
    )
  )
  return parseHTML(`<html><body>${html}</body></html>`).document
}

describe('create agent step states', () => {
  test('keeps missing primary cards focusable and blocks progression', () => {
    const document = renderStep(missing)
    const cards = [...document.querySelectorAll('[aria-label="Agent"] button')]
    expect(cards.length).toBe(2)
    expect(cards.map(card => card.textContent)).toEqual(['ClaudeAnthropic', 'ChatGPTOpenAI'])
    expect(cards.every(card => card.getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(cards.every(card => !card.hasAttribute('disabled'))).toBe(true)
    expect(
      [...document.querySelectorAll('button')]
        .find(button => button.textContent === 'Create workspace')
        ?.hasAttribute('disabled')
    ).toBe(true)
    expect(document.body.textContent).toContain('Install Claude or ChatGPT')
  })

  test('uses placeholders before detection and blocks progression', () => {
    const document = renderStep(undefined, true)
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBe(2)
    expect(document.querySelectorAll('[aria-label="Agent"] button').length).toBe(0)
    expect(
      [...document.querySelectorAll('button')]
        .find(button => button.textContent === 'Create workspace')
        ?.hasAttribute('disabled')
    ).toBe(true)
  })

  test('shows failed detection without enabling creation', () => {
    const document = renderStep()
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not check installed agents.'
    )
    const buttons = [...document.querySelectorAll('button')]
    expect(
      buttons.find(button => button.textContent === 'Create workspace')?.hasAttribute('disabled')
    ).toBe(true)
  })
})

test('locks agent choices while pending and enables them again when idle', () => {
  const available = { availability: { status: 'available' } } as const
  const installed = { ...missing, 'claude-code': available, codex: available }
  const pending = renderStep(installed, true)
  expect(pending.querySelector('fieldset[aria-label="Agent"]')?.hasAttribute('disabled')).toBe(true)
  expect(pending.querySelector('[aria-pressed="true"]')?.textContent).toBe('ClaudeAnthropic')
  const idle = renderStep(installed)
  expect(idle.querySelector('fieldset[aria-label="Agent"]')?.hasAttribute('disabled')).toBe(false)
})

test('adding a shared workspace excludes custom harnesses before preselection', () => {
  const statuses: HarnessStatuses = {
    ...missing,
    'acp:demo': { name: 'Demo', availability: { status: 'available' } }
  }
  expect(renderStep(statuses).querySelector('[aria-pressed="true"]')?.textContent).toContain('Demo')
  const shared = renderStep(statuses, false, true)
  expect(shared.body.textContent).not.toContain('Demo')
  expect(shared.querySelector('[aria-pressed="true"]')).toBeNull()
})
