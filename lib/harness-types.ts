import type { AcpHarnessType, BuiltinHarnessType, HarnessType } from './types'

export const HARNESS_ORDER = [
  'claude-code',
  'codex',
  'openclaw',
  'hermes'
] as const satisfies readonly BuiltinHarnessType[]

export function isAcpHarness(harness: string | null | undefined): harness is AcpHarnessType {
  return typeof harness === 'string' && harness.startsWith('acp:') && harness.length > 4
}

export function acpHarness(agentId: string): AcpHarnessType {
  return `acp:${agentId}`
}

// The agent id of an ACP harness (`acp:towa` → `towa`).
export function acpAgentId(harness: AcpHarnessType): string {
  return harness.slice(4)
}

// Built-in harnesses in their fixed order, then ACP agents by id.
export function orderHarnesses(harnesses: Iterable<HarnessType>): HarnessType[] {
  const unique = new Set(harnesses)
  const acp = [...unique].filter(isAcpHarness).sort()
  return [...HARNESS_ORDER.filter(harness => unique.has(harness)), ...acp]
}
