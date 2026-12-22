import { expect, test } from 'bun:test'
import acpIcon from '@/client/assets/acp.svg'
import openaiIcon from '@/client/assets/openai.svg'

import type { HarnessStatuses } from '@/lib/types'
import { getSwitchableHarnessOptions } from './workspace-harness-options'

test('settings resolve harness labels and icons', () => {
  const available = { availability: { status: 'available' } } as const
  const statuses: HarnessStatuses = {
    'claude-code': available,
    codex: available,
    openclaw: available,
    hermes: available,
    'acp:demo': { ...available, name: 'Demo', iconUrl: '/demo.svg' }
  }
  const settings = getSwitchableHarnessOptions('acp:removed', statuses)
  expect(settings.map(option => option.harness)).toEqual([
    'claude-code',
    'codex',
    'acp:demo',
    'acp:removed'
  ])

  expect(settings.find(option => option.harness === 'codex')).toMatchObject({
    label: 'ChatGPT',
    iconUrl: openaiIcon,
    description: 'OpenAI'
  })
  expect(settings.find(option => option.harness === 'acp:demo')).toMatchObject({
    label: 'Demo',
    iconUrl: '/demo.svg',
    description: 'ACP agent'
  })
  expect(settings.find(option => option.harness === 'acp:removed')).toMatchObject({
    label: 'removed',
    iconUrl: acpIcon
  })
})
