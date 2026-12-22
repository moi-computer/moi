export const LOGIN_HARNESSES = ['claude-code', 'codex'] as const
export type LoginHarnessType = (typeof LOGIN_HARNESSES)[number]

export const HARNESS_ORDER = [...LOGIN_HARNESSES, 'openclaw', 'hermes'] as const
export type BuiltinHarnessType = (typeof HARNESS_ORDER)[number]

// A user-configured ACP harness (`harnesses` in settings.json, edited with
// `moi harnesses`), by its id. Driven by the generic ACP adapter.
export type AcpHarnessType = `acp:${string}`
export type HarnessType = BuiltinHarnessType | AcpHarnessType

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

export function acpHarness(agentId: string): AcpHarnessType {
  return `acp:${agentId}`
}

// The id of an ACP harness in the harness list (`acp:towa` → `towa`).
export function acpHarnessId(harness: AcpHarnessType): string {
  return harness.slice(4)
}

export function switchableHarnesses(ids: string[]) {
  return orderHarnesses(ids.filter(isSwitchableHarness))
}

// Built-in harnesses in their fixed order, then ACP harnesses by id.
export function orderHarnesses(harnesses: Iterable<HarnessType>): HarnessType[] {
  const unique = new Set(harnesses)
  const acp = [...unique].filter(isAcpHarness).sort()
  return [...HARNESS_ORDER.filter(harness => unique.has(harness)), ...acp]
}
