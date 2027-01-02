import { expect, test } from 'bun:test'
import { DEFAULT_EMBED_DEFINITIONS, LANGUAGES, iconTypes } from 'tldraw'

import { serveVendorTldraw } from '@/server/vendor'
import { scratchpadAssets } from './scratchpad-assets'

async function loadAsset(path: string, mime: string) {
  expect(path).toStartWith('/vendor/tldraw/')
  const response = await serveVendorTldraw(new Request(new URL(path, 'http://localhost')))
  expect(response.status, path).toBe(200)
  expect(response.headers.get('content-type'), path).toStartWith(mime)
  return response
}

test('every tldraw UI icon references a symbol in the local sprite', async () => {
  const [sprite] = scratchpadAssets.icons[iconTypes[0]].split('#')
  const svg = await (await loadAsset(sprite, 'image/svg+xml')).text()
  for (const id of iconTypes) {
    expect(scratchpadAssets.icons[id]).toBe(`${sprite}#${id}`)
    expect(svg).toContain(`id="${id}"`)
  }
})

test('all tldraw embed icons and locale catalogs ship with Moi', async () => {
  for (const { type } of DEFAULT_EMBED_DEFINITIONS) {
    const icon = await loadAsset(scratchpadAssets.embedIcons[type], 'image/png')
    expect((await icon.bytes()).length).toBeGreaterThan(0)
  }
  for (const { locale } of LANGUAGES) {
    const catalog = await loadAsset(scratchpadAssets.translations[locale], 'application/json')
    // English strings live in the editor itself, so en.json is empty.
    const messages = await catalog.json()
    if (locale !== 'en') expect(Object.keys(messages).length, locale).toBeGreaterThan(0)
  }
})
