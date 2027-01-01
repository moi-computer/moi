import { expect, test } from 'bun:test'

import { DEFAULT_VIEWS_WIDGET } from './default-widgets'
import { homeWidgetThumbnails } from './workspace-layout'

test('only the first three available custom widgets in grid order need Home captures', () => {
  const grid = [
    { i: 'bottom', x: 1, y: 3 },
    { i: DEFAULT_VIEWS_WIDGET.id, x: 0, y: 0 },
    { i: 'missing', x: 0, y: 1 },
    { i: 'right', x: 2, y: 2 },
    { i: 'left', x: 0, y: 2 },
    { i: 'left', x: 0, y: 2 },
    ...Array.from({ length: 96 }, (_, i) => ({ i: `other-${i}`, x: 0, y: 4 + i }))
  ]
  const widgets = new Map(grid.filter(item => item.i !== 'missing').map(({ i }) => [i, i]))
  expect(homeWidgetThumbnails(grid, widgets)).toEqual(['left', 'right', 'bottom'])
  expect(grid[0].i).toBe('bottom')
})
