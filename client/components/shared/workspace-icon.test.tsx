import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { COLOR_THEMES, DEFAULT_PRIMARY_COLOR, deriveThemeColors } from '@/lib/themes'

import { harnessIcon } from '@/client/lib/harness-presentation'

import { WorkspaceIcon } from './workspace-icon'

test('workspace icon paints themed glyphs with primary foreground', () => {
  const html = renderToStaticMarkup(
    <WorkspaceIcon
      icon={{ type: 'glyph', value: 'rocket', background: 'theme' }}
      fallbackIcon={harnessIcon('codex')}
      workspaceTheme={{ font: 'sans', color: 'rose', radius: 'soft', agent: 'boxy' }}
    />
  )

  expect(html).toContain(`background-color:${COLOR_THEMES.rose.primary}`)
  expect(html).toContain(
    `color:${deriveThemeColors(COLOR_THEMES.rose.primary ?? DEFAULT_PRIMARY_COLOR).primaryForeground}`
  )
  expect(html).toContain('<svg')
})

test('workspace icon renders uploads and provider fallbacks as images', () => {
  const upload = renderToStaticMarkup(
    <WorkspaceIcon
      icon={{ type: 'upload', value: 'data:image/webp;base64,upload' }}
      fallbackIcon={harnessIcon('codex')}
    />
  )
  const provider = renderToStaticMarkup(<WorkspaceIcon fallbackIcon={harnessIcon('codex')} />)

  expect(upload).toContain('src="data:image/webp;base64,upload"')
  expect(provider).toContain(`src="${harnessIcon('codex')}"`)
})

test('renders a chosen glyph or emoji without falling back to the provider image', () => {
  const glyph = renderToStaticMarkup(
    <WorkspaceIcon fallbackIcon={harnessIcon('codex')} icon={{ type: 'glyph', value: 'leaf' }} />
  )
  const emoji = renderToStaticMarkup(
    <WorkspaceIcon fallbackIcon={harnessIcon('codex')} icon={{ type: 'emoji', value: '💡' }} />
  )

  expect(glyph).toContain('<svg')
  expect(glyph).not.toContain('<img')
  expect(emoji).toContain('💡')
  expect(emoji).not.toContain('<img')
})

test('workspace icon scopes the default primary instead of inheriting another workspace', () => {
  const html = renderToStaticMarkup(
    <WorkspaceIcon icon={{ type: 'glyph', value: 'rocket', background: 'theme' }} />
  )

  expect(html).toContain(`background-color:${DEFAULT_PRIMARY_COLOR}`)
})
