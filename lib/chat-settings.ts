import type { ChatSettings, Model, SpeedMode, WorkspaceHarness } from './types'

// Resolve the same concrete row for the picker and the outgoing chat request.
// Unavailable selections fall back to the resolved default, then the first row.
export function resolveSelectedModel(
  models: readonly Model[],
  selectedModel: string | undefined,
  defaultModel = models.find(model => model.value === 'default')?.resolvedModel
): Model | undefined {
  const choices = models.filter(model => model.value !== 'default')
  return (
    choices.find(model => model.value === selectedModel) ??
    choices.find(model => (model.resolvedModel ?? model.value) === defaultModel) ??
    choices[0]
  )
}

export function resolveSpeedMode(
  model: Model,
  selectedSpeedMode: SpeedMode | undefined
): SpeedMode {
  const mode = selectedSpeedMode ?? 'normal'
  if (mode === 'ultrafast' && model.supportsUltrafastMode) return mode
  return mode !== 'normal' && model.supportsFastMode ? 'fast' : 'normal'
}

// Resolve once per turn, including the first message in a forked view.
export function resolveChatSettings(
  catalog: Pick<WorkspaceHarness, 'harness' | 'models'> | undefined,
  settings: ChatSettings = {}
): ChatSettings {
  if (!catalog?.models.length) return settings
  const { harness, models } = catalog
  const selected = models.find(row => row.value === settings.model)
  // Codex needs a concrete model or a resumed thread can keep its previous one.
  const row =
    harness === 'codex'
      ? resolveSelectedModel(models, settings.model)
      : (selected ?? models.find(row => row.value === 'default'))
  if (!row) return { ...settings, model: undefined }
  return {
    model: harness === 'codex' ? (row.resolvedModel ?? row.value) : selected?.value,
    effort:
      settings.effort && row.supportedEffortLevels?.includes(settings.effort)
        ? settings.effort
        : undefined,
    speedMode: resolveSpeedMode(row, settings.speedMode)
  }
}
