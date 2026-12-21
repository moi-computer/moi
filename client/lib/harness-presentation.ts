import acpIcon from '@/client/assets/acp.svg'
import claudeIcon from '@/client/assets/claude.svg'
import hermesIcon from '@/client/assets/hermes.png'
import openaiIcon from '@/client/assets/openai.svg'
import openclawIcon from '@/client/assets/openclaw.svg'
import { BUILTIN_HARNESS_LABEL, acpHarnessId, isAcpHarness } from '@/lib/harness-types'
import type { AcpHarnessInfo, BuiltinHarnessType, HarnessType } from '@/lib/types'

const builtinDescription: Record<BuiltinHarnessType, string> = {
  'claude-code': 'Anthropic',
  codex: 'OpenAI',
  openclaw: 'Open-source',
  hermes: 'Nous Research'
}

const builtinIcon: Record<BuiltinHarnessType, string> = {
  'claude-code': claudeIcon,
  openclaw: openclawIcon,
  codex: openaiIcon,
  hermes: hermesIcon
}

// `acp` describes a user-configured ACP harness (from the harness status
// response, see useAcpHarnessInfo). Without it one shows its id and the
// generic icon.

export function harnessLabel(harness: HarnessType, acp?: AcpHarnessInfo): string {
  if (isAcpHarness(harness)) return acp?.name ?? acpHarnessId(harness)
  return BUILTIN_HARNESS_LABEL[harness]
}

// Registry descriptions vary in length, so ACP harnesses share one subtitle.
export function harnessDescription(harness: HarnessType): string {
  if (isAcpHarness(harness)) return 'ACP agent'
  return builtinDescription[harness]
}

export function harnessIcon(harness: HarnessType, acp?: AcpHarnessInfo): string {
  if (isAcpHarness(harness)) return acp?.icon ?? acpIcon
  return builtinIcon[harness]
}
