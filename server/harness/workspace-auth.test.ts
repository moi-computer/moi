import { expect, test } from 'bun:test'
import { hasWorkspaceAuthOverrides } from './workspace-auth'

test('a workspace can explicitly clear a credential inherited from the host', () => {
  const previous = process.env.OPENAI_API_KEY
  try {
    process.env.OPENAI_API_KEY = 'host-key'
    expect(hasWorkspaceAuthOverrides('codex', {})).toBe(false)
    expect(hasWorkspaceAuthOverrides('codex', { OPENAI_API_KEY: 'host-key' })).toBe(false)
    expect(hasWorkspaceAuthOverrides('codex', { OPENAI_API_KEY: '' })).toBe(true)
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  }
})

test('Claude cloud provider overrides compare the effective enabled state', () => {
  const previous = process.env.CLAUDE_CODE_USE_BEDROCK
  try {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    expect(hasWorkspaceAuthOverrides('claude-code', {})).toBe(false)
    expect(hasWorkspaceAuthOverrides('claude-code', { CLAUDE_CODE_USE_BEDROCK: 'true' })).toBe(
      false
    )
    expect(hasWorkspaceAuthOverrides('claude-code', { CLAUDE_CODE_USE_BEDROCK: '0' })).toBe(true)
    expect(hasWorkspaceAuthOverrides('claude-code', { CLAUDE_CODE_USE_BEDROCK: '' })).toBe(true)
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CODE_USE_BEDROCK
    else process.env.CLAUDE_CODE_USE_BEDROCK = previous
  }
})
