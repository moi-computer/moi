import { isLoginHarness } from '@/lib/harness-types'
import type { HarnessType } from '@/lib/types'

// Model and other runtime settings alone don't change the account.
const credentialKeys = {
  codex: ['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY'],
  'claude-code': [
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_AWS_API_KEY',
    'ANTHROPIC_FOUNDRY_API_KEY',
    'ANTHROPIC_FOUNDRY_AUTH_TOKEN'
  ]
}

export function hasWorkspaceAuthOverrides(harness: HarnessType, env: Record<string, string>) {
  if (!isLoginHarness(harness)) return false
  const keys = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', ...credentialKeys[harness]]
  if (keys.some(key => env[key] !== undefined && env[key] !== (process.env[key] ?? ''))) return true
  if (harness !== 'claude-code') return false

  // A workspace can select a cloud provider that supplies its own credentials.
  const enabled = /^(1|true)$/i
  return ['BEDROCK', 'VERTEX', 'FOUNDRY', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD'].some(
    provider => {
      const key = `CLAUDE_CODE_USE_${provider}`
      return (
        env[key] !== undefined && enabled.test(env[key]) !== enabled.test(process.env[key] ?? '')
      )
    }
  )
}
