import acpIcon from '@/client/assets/acp.svg'
import claudeIcon from '@/client/assets/claude.svg'
import hermesIcon from '@/client/assets/hermes.png'
import openaiIcon from '@/client/assets/openai.svg'
import openclawIcon from '@/client/assets/openclaw.svg'
import {
  BUILTIN_HARNESS_LABEL,
  acpHarnessId,
  isAcpHarness,
  type BuiltinHarnessType,
  type HarnessType
} from '@/lib/harnesses'
import type { HarnessMetadata } from '@/lib/types'

export type HarnessPresentation = {
  harness: HarnessType
  label: string
  iconUrl: string
  description: string
}

const builtinPresentation = {
  'claude-code': { iconUrl: claudeIcon, description: 'Anthropic' },
  codex: { iconUrl: openaiIcon, description: 'OpenAI' },
  openclaw: { iconUrl: openclawIcon, description: 'Open-source' },
  hermes: { iconUrl: hermesIcon, description: 'Nous Research' }
} satisfies Record<BuiltinHarnessType, Pick<HarnessPresentation, 'iconUrl' | 'description'>>

export function harnessPresentation(
  harness: HarnessType,
  metadata?: HarnessMetadata
): HarnessPresentation {
  // Registry descriptions vary in length, so ACP harnesses share one subtitle.
  const defaults = isAcpHarness(harness)
    ? { label: acpHarnessId(harness), iconUrl: acpIcon, description: 'ACP agent' }
    : { label: BUILTIN_HARNESS_LABEL[harness], ...builtinPresentation[harness] }
  return {
    harness,
    label: metadata?.name ?? defaults.label,
    iconUrl: metadata?.iconUrl ?? defaults.iconUrl,
    description: defaults.description
  }
}

export function harnessLabel(harness: HarnessType, metadata?: HarnessMetadata): string {
  return harnessPresentation(harness, metadata).label
}
