import { expect, test } from 'bun:test'

import { etagMatches } from './etag'

test('matches the exact validator', () => {
  expect(etagMatches('"12-34"', '"12-34"')).toBe(true)
  expect(etagMatches('"12-35"', '"12-34"')).toBe(false)
})

test('matches a validator a proxy weakened while compressing the body', () => {
  expect(etagMatches('W/"12-34"', '"12-34"')).toBe(true)
  expect(etagMatches('"12-34"', 'W/"12-34"')).toBe(true)
})

test('matches any entry of a list, and the wildcard', () => {
  expect(etagMatches('"old", W/"12-34"', '"12-34"')).toBe(true)
  expect(etagMatches('"old", "older"', '"12-34"')).toBe(false)
  expect(etagMatches('*', '"12-34"')).toBe(true)
})

test('no header never matches', () => {
  expect(etagMatches(undefined, '"12-34"')).toBe(false)
  expect(etagMatches(null, '"12-34"')).toBe(false)
  expect(etagMatches('', '"12-34"')).toBe(false)
})
