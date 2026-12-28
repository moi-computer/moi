import { expect, test } from 'bun:test'
import claudeIcon from '@/client/assets/claude.svg'
import openaiIcon from '@/client/assets/openai.svg'
import { agentClientLabel, agentIcon } from './agent-client'

test('Claude and ChatGPT use their product names and logos', () => {
  expect(agentClientLabel('claude')).toBe('Claude')
  expect(agentIcon('claude')).toBe(claudeIcon)
  expect(agentClientLabel('chatgpt')).toBe('ChatGPT')
  expect(agentIcon('chatgpt')).toBe(openaiIcon)
})

test('custom client ids get a readable label and the default agent avatar', () => {
  expect(agentClientLabel('town-assistant')).toBe('Town Assistant')
  expect(agentIcon('town-assistant')).toBeUndefined()
  expect(agentIcon('constructor')).toBeUndefined()
  expect(agentClientLabel('grok-bot')).toBe('Grok Bot')
  expect(agentIcon('grok-bot')).toBeTruthy()
  for (const client of [undefined, '', 'other', 'unknown', 'Old Client'])
    expect(agentClientLabel(client)).toBe('Other')
})
