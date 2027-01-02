import { DEFAULT_EMBED_DEFINITIONS, LANGUAGES, iconTypes, type TLUiAssetUrlOverrides } from 'tldraw'
import tldrawPkg from 'tldraw/package.json'

import { scratchpadFonts } from '@/client/fonts/scratchpad-fonts'

const base = `/vendor/tldraw/${tldrawPkg.version}`

// tldraw fills missing entries from its CDN. Use the editor's own lists so
// every icon and locale resolves locally, including preloaded embed icons.
export const scratchpadAssets = {
  fonts: scratchpadFonts,
  icons: Object.fromEntries(iconTypes.map(id => [id, `${base}/icons/icon/0_merged.svg#${id}`])),
  embedIcons: Object.fromEntries(
    DEFAULT_EMBED_DEFINITIONS.map(({ type }) => [type, `${base}/embed-icons/${type}.png`])
  ),
  translations: Object.fromEntries(
    LANGUAGES.map(({ locale }) => [locale, `${base}/translations/${locale}.json`])
  )
} satisfies TLUiAssetUrlOverrides
