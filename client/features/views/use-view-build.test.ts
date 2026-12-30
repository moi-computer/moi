import { expect, test } from 'bun:test'

import { getViewBuildStatus } from './use-view-build'

test('waits for live activity before flagging a stopped build', () => {
  const pending = {
    id: 'notes',
    status: 'submitted' as const,
    requirements: '',
    buildSessionId: 'child'
  }
  const idle = { activityLoaded: true, activity: {} }
  expect(getViewBuildStatus(pending, 'ws', { ...idle, activityLoaded: false })).toBe('building')
  expect(getViewBuildStatus(pending, 'ws', { ...idle, activity: { 'ws:child': 'running' } })).toBe(
    'building'
  )
  expect(getViewBuildStatus(pending, 'ws', idle)).toBe('attention')
  expect(getViewBuildStatus({ ...pending, buildSessionId: undefined }, 'ws', idle)).toBe('building')
  expect(getViewBuildStatus({ ...pending, status: 'starting' }, 'ws', idle)).toBe('building')
  expect(getViewBuildStatus({ ...pending, status: 'failed' }, 'ws', idle)).toBe('attention')
  expect(getViewBuildStatus({ ...pending, status: 'draft' }, 'ws', idle)).toBeUndefined()
  expect(
    getViewBuildStatus({ id: 'notes', status: 'compiled', title: 'Notes' }, 'ws', idle)
  ).toBeUndefined()
})
