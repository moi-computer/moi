import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import colors from 'tailwindcss/colors'

import { COLOR_THEMES } from '@/lib/themes'

import { WorkspaceIcon } from './workspace-icon'

test.each([
  ['mint', colors.white],
  ['lemon', colors.black]
] as const)('workspace icon uses the expected glyph contrast for %s', (color, foreground) => {
  const html = renderToStaticMarkup(
    <WorkspaceIcon
      icon={{ type: 'glyph', value: 'rocket', background: 'theme' }}
      fallbackIconUrl="/agent.svg"
      workspaceTheme={{ font: 'sans', color, radius: 'soft', agent: 'boxy' }}
    />
  )

  expect(html).toContain(`fill="${COLOR_THEMES[color].primary}"`)
  expect(html).toContain(`stroke="${foreground}"`)
})

test('workspace icon renders uploads and provider fallbacks as images', () => {
  const upload = renderToStaticMarkup(
    <WorkspaceIcon
      icon={{ type: 'upload', value: 'data:image/webp;base64,upload' }}
      fallbackIconUrl="/agent.svg"
    />
  )
  const provider = renderToStaticMarkup(<WorkspaceIcon fallbackIconUrl="/agent.svg" />)

  expect(upload).toContain('src="data:image/webp;base64,upload"')
  expect(upload).not.toContain('/agent.svg')
  expect(provider).toContain('src="/agent.svg"')
})

test('renders a chosen glyph or emoji without falling back to the provider image', () => {
  const glyph = renderToStaticMarkup(
    <WorkspaceIcon fallbackIconUrl="/agent.svg" icon={{ type: 'glyph', value: 'leaf' }} />
  )
  const emoji = renderToStaticMarkup(
    <WorkspaceIcon fallbackIconUrl="/agent.svg" icon={{ type: 'emoji', value: '💡' }} />
  )

  expect(glyph).toContain('<svg')
  expect(glyph).not.toContain('<img')
  expect(emoji).toContain('💡')
  expect(emoji).not.toContain('<img')
})

test('workspaces without an icon or harness use the cube with the default theme', () => {
  const html = renderToStaticMarkup(<WorkspaceIcon />)

  expect(html).toContain('tabler-icon-cube')
  expect(html).toContain('fill="var(--default-primary)"')
  expect(html).toContain('stroke="var(--default-primary-foreground)"')
})
