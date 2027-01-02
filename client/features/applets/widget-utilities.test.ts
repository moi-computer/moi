import { expect, test } from 'bun:test'

import { WIDGET_UTILITY_BREAK } from '@/lib/applet-css'
import { forgetWidgetUtilities, prepareWidgetStyle } from './widget-utilities'

function widget(name: string, colors: string[]) {
  const scope = `[data-applet="widgets/${name}"]`
  const css = [
    '@layer utilities {',
    ...colors.map(color => `${scope} .tile { color: ${color} }`),
    `}${scope} { --label: "${name}" }`
  ]
  return prepareWidgetStyle(css.join(WIDGET_UTILITY_BREAK), name)
}

test('widgets share identical rules only in the same cascade position', () => {
  const a = widget('a', ['red', 'blue'])
  const b = widget('b', ['red', 'green'])
  const c = widget('c', ['blue', 'red'])
  expect(a.groups[0]).toBe(b.groups[0])
  expect(a.groups[1]).not.toBe(b.groups[1])
  expect(c.groups[1]).not.toBe(a.groups[0])
  expect(c.groups[0]).not.toBe(a.groups[1])
  expect(a.css).toContain('.moi-widget-a:where([data-applet="widgets/a"])')
  expect(a.css).not.toContain('.tile')
  expect(b.classes.split(' ')).not.toContain(a.groups[1].token)
  forgetWidgetUtilities(a.groups)
  const next = widget('a', ['red', 'blue'])
  expect(next.groups[0]).toBe(b.groups[0])
  expect(next.groups[1]).not.toBe(a.groups[1])
  for (const style of [b, c, next]) forgetWidgetUtilities(style.groups)
})
