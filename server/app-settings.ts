import Conf from 'conf'
import { join } from 'node:path'

import type { HarnessType } from '@/lib/harnesses'
import type { AppSettings } from '@/lib/types'
import { publishEvent } from './events'

import { DATA_DIR } from './data-dir'

// App-wide user settings, stored as `settings.json` in Moi's data dir next to
// the workspace registry. Backed by `conf`: atomic writes, per-key JSON-schema
// validation, and migrations when the settings shape evolves. Adding a key
// means extending `AppSettings` (lib/types.ts) and the schema here. Include
// public fields in `getAppSettings` and editable ones in `API_UPDATABLE`.

export type AppSettingsPatch = Partial<AppSettings>

// Whitelist of fields the API may update. Type validation is NOT duplicated
// here — `saveAppSettings` validates the merged store against the conf schema
// before anything is written, so a bad value throws with nothing persisted.
const API_UPDATABLE = [
  'defaultHarness',
  'autoUpdateSkills',
  'showOnboarding'
] as const satisfies readonly (keyof AppSettings)[]

// Pick the API-updatable fields out of an untrusted body; unknown keys are
// dropped. Values are intentionally unchecked — the conf schema rejects wrong
// types when the patch is saved.
export function pickAppSettingsPatch(body: Record<string, unknown>): AppSettingsPatch {
  const picked: Record<string, unknown> = {}
  for (const key of API_UPDATABLE) {
    if (body[key] !== undefined) picked[key] = body[key]
  }
  // Not yet schema-validated; saveAppSettings is the enforcement point.
  return picked as AppSettingsPatch
}

// `harnesses` is the list of user-configured ACP harnesses
// (harness/acp/harnesses.ts). `moi harnesses` edits it; the settings API
// neither returns nor changes it.
type StoredSettings = AppSettings & { harnesses?: unknown[] }

let _dir = DATA_DIR
let _store: Conf<StoredSettings> | null = null

// Test seam: point the store at a scratch dir (mirrors setSessionConfigPath).
export function setAppSettingsDir(dir: string): void {
  _dir = dir
  _store = null
}

function store(): Conf<StoredSettings> {
  _store ??= new Conf<StoredSettings>({
    cwd: _dir,
    configName: 'settings',
    schema: {
      defaultHarness: { type: 'string' },
      autoUpdateSkills: { type: 'boolean', default: false },
      showOnboarding: { type: 'boolean', default: true },
      // Entries are checked one by one when read, so a bad entry does not
      // make the whole settings file invalid.
      harnesses: { type: 'array' }
    }
  })
  return _store
}

export function getAppSettings(): AppSettings {
  // Expose only app settings, even if other private keys are added to the file.
  const { autoUpdateSkills, showOnboarding, defaultHarness } = store().store
  return { autoUpdateSkills, showOnboarding, defaultHarness }
}

// Conf's own path, without opening the store: opening reads the file, which
// the agent's OS user on a managed machine is not allowed to do.
export function appSettingsPath(): string {
  return join(_dir, 'settings.json')
}

// The raw harness list; harness/acp/harnesses.ts parses it.
export function getAcpHarnessList(): unknown[] {
  return store().get('harnesses') ?? []
}

// Read and write in one synchronous step, so no other write in this process
// lands in between.
export function updateAcpHarnessList(update: (harnesses: unknown[]) => unknown[]): void {
  const settings = store()
  settings.set('harnesses', update(settings.get('harnesses') ?? []))
}

// Merge a partial settings object over the stored one and return the result.
// The object-form `set` validates the whole merged store against the schema
// before writing, so an invalid patch throws (`Config schema violation: …`)
// and persists nothing.
export function saveAppSettings(patch: AppSettingsPatch): AppSettings {
  const settings = store()
  if (Object.keys(patch).length > 0) settings.set(patch)
  return publishAppSettings()
}

export function setDefaultHarness(harness: HarnessType | undefined) {
  const settings = store()
  if (settings.get('defaultHarness') === harness) return
  if (harness) settings.set('defaultHarness', harness)
  else settings.delete('defaultHarness')
  publishAppSettings()
}

function publishAppSettings() {
  const settings = getAppSettings()
  publishEvent({ type: 'app-settings:changed', settings })
  return settings
}
