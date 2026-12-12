// Experimental features: off by default, enabled only with
// `moi start --experimental-<name>` (docs/experimental-features.md).
export const EXPERIMENTAL_DEFAULTS = {
  remoteStore: false
} satisfies Record<string, false>

export type ExperimentalFeatures = {
  [Key in keyof typeof EXPERIMENTAL_DEFAULTS]: boolean
}
export type ExperimentalFeature = keyof ExperimentalFeatures

export const EXPERIMENTAL_FEATURES = Object.keys(EXPERIMENTAL_DEFAULTS) as ExperimentalFeature[]

export function experimentalFlagName(feature: string): string {
  return `experimental-${feature.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`
}
