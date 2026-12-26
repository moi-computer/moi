import type { AcpHarnessType, BuiltinHarnessType, HarnessType, LoginHarnessType } from './types'

export const LOGIN_HARNESSES = [
  'claude-code',
  'codex'
] as const satisfies readonly LoginHarnessType[]

export const HARNESS_ORDER = [
  ...LOGIN_HARNESSES,
  'openclaw',
  'hermes'
] as const satisfies readonly BuiltinHarnessType[]

export function isLoginHarness(harness: unknown): harness is LoginHarnessType {
  return LOGIN_HARNESSES.some(id => id === harness)
}

// Display names, shared by the app and the CLI.
export const BUILTIN_HARNESS_LABEL: Record<BuiltinHarnessType, string> = {
  'claude-code': 'Claude',
  codex: 'ChatGPT',
  openclaw: 'OpenClaw',
  hermes: 'Hermes'
}

export function isAcpHarness(harness: unknown): harness is AcpHarnessType {
  return typeof harness === 'string' && harness.startsWith('acp:') && harness.length > 4
}

// A new workspace can choose any switchable harness. Hermes and OpenClaw
// own their workspaces, which can only be imported.
export function isSwitchableHarness(
  harness: unknown
): harness is LoginHarnessType | AcpHarnessType {
  return isLoginHarness(harness) || isAcpHarness(harness)
}

// Initial registration of a shared workspace supports only these two harnesses.
export function canAddSharedWorkspaceWith(harness: unknown): harness is 'claude-code' | 'codex' {
  return harness === 'claude-code' || harness === 'codex'
}

export function acpHarness(agentId: string): AcpHarnessType {
  return `acp:${agentId}`
}

// The id of an ACP harness in the harness list (`acp:towa` → `towa`).
export function acpHarnessId(harness: AcpHarnessType): string {
  return harness.slice(4)
}

// Built-in harnesses in their fixed order, then ACP harnesses by id.
export function orderHarnesses(harnesses: Iterable<HarnessType>): HarnessType[] {
  const unique = new Set(harnesses)
  const acp = [...unique].filter(isAcpHarness).sort()
  return [...HARNESS_ORDER.filter(harness => unique.has(harness)), ...acp]
}
