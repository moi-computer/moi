import type { AcpHarnessType, BuiltinHarnessType, HarnessType } from './types'

export const HARNESS_ORDER = [
  'claude-code',
  'codex',
  'openclaw',
  'hermes'
] as const satisfies readonly BuiltinHarnessType[]

// Display names, shared by the app and the CLI.
export const BUILTIN_HARNESS_LABEL: Record<BuiltinHarnessType, string> = {
  'claude-code': 'Claude',
  codex: 'ChatGPT',
  openclaw: 'OpenClaw',
  hermes: 'Hermes'
}

export function isAcpHarness(harness: string | null | undefined): harness is AcpHarnessType {
  return typeof harness === 'string' && harness.startsWith('acp:') && harness.length > 4
}

// Agents a workspace can switch between. Hermes and OpenClaw workspaces belong
// to their agent, so they neither switch nor can be switched to.
export function isSwitchableHarness(harness: string): harness is HarnessType {
  return harness === 'claude-code' || harness === 'codex' || isAcpHarness(harness)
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
