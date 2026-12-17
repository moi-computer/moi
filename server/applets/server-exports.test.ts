import { describe, expect, test } from 'bun:test'

import { parseServerExports } from './server-exports'

const read = (source: string) => parseServerExports(source, '/ws/.moi/views/todo.server.ts')
const STORE = `import { defineStore } from 'moi/store'\n`

describe('parseServerExports', () => {
  test.each([
    ['declaration', 'export async function f() {}'],
    ['comment inside', 'export /* x */ async function f() {}'],
    ['arrow', 'export const f = async () => 1'],
    ['arrow without parentheses', 'export const f = async x => x'],
    ['generic arrow', 'export const f = async <T,>(x: T) => x'],
    ['typed arrow', 'type F = () => Promise<void>\nexport const f: F = async () => {}'],
    ['satisfies', 'export const f = (async () => 1) satisfies () => Promise<number>'],
    ['function expression', 'export const f = async function () {}'],
    ['export list', 'async function f() {}\nexport { f }'],
    ['list before the declaration', 'export { f }\nconst f = async () => 1'],
    ['renamed', 'async function load() {}\nexport { load as f }'],
    ['generator', 'export async function* f() {}'],
    ['next to a re-export of everything', 'export async function f() {}\nexport * from "./x"'],
    ['overloads', 'export function f(a: string): Promise<void>\nexport async function f(a: any) {}']
  ])('finds an async function: %s', (_name, source) => {
    expect(read(source)).toEqual({ functions: ['f'], stores: [] })
  })

  test('finds every function of one const', () => {
    const source = 'export const a = async () => 1, b = async () => 2'
    expect(read(source).functions).toEqual(['a', 'b'])
  })

  test('skips types', () => {
    const source = `
      export type A = 1
      export interface B {}
      type C = 2
      export type { C }
      export { type C as D }
      export { C as E }
      import type { G } from './types'
      import { type H } from './types'
      export { G, H }
      export type { F } from './types'
      export type * from './types'
      export namespace I { export type A = 1 }
    `
    expect(read(source)).toEqual({ functions: [], stores: [] })
  })

  test('parses syntax Bun runs', () => {
    const source = `
      import data from './data.json' with { type: 'json' }
      await Promise.resolve()
      function sealed(target: unknown) {}
      @sealed class Cache { accessor size = 1 }
      export async function f() { using handle = open(); return data }
    `
    expect(read(source).functions).toEqual(['f'])
  })

  test.each([
    ['default', 'export default defineStore({})', 'default'],
    ['default by name', 'const todos = defineStore({})\nexport default todos', 'default'],
    ['named', 'export const todos = defineStore({})', 'todos'],
    ['named with types', 'export const todos = defineStore<S, A>({}) as Todos', 'todos'],
    ['export list', 'const s = defineStore({})\nexport { s as todos }', 'todos'],
    ['list as default', 'const s = defineStore({})\nexport { s as default }', 'default']
  ])('finds a store: %s', (_name, source, name) => {
    expect(read(STORE + source)).toEqual({ functions: [], stores: [name] })
  })

  test('finds several stores and functions in one file', () => {
    const source = `import { defineStore as store } from 'moi/store'
      export default store({})
      export const tags = store({})
      export async function f() {}`
    expect(read(source)).toEqual({ functions: ['f'], stores: ['default', 'tags'] })
  })

  test.each([
    ['sync function', 'export function f() {}'],
    ['value', 'export const f = 1'],
    ['value next to a lookalike comment', '// export async function f\nexport const f = 1'],
    ['value next to a lookalike string', 'const s = "export async function f"\nexport const f = 1'],
    ['value with a type of the same name', 'export type f = 1\nexport const f = 1'],
    ['let', 'export let f = async () => 1'],
    ['class', 'export class f {}'],
    ['enum', 'export enum f { A }'],
    ['import', 'import { f } from "./x"\nexport { f }'],
    [
      'store of another library',
      `import { defineStore } from 'pinia'\nexport const f = defineStore({})`
    ]
  ])('refuses: %s', (_name, source) => {
    expect(() => read(source)).toThrow('"f" in todo.server.ts is not an async function or a store')
  })

  test('names a destructured export in the error', () => {
    expect(() => read('export const { a, b } = x')).toThrow('"{ a, b }" in todo.server.ts')
  })

  test.each([
    'export default 5',
    'export default async function f() {}',
    'export default class {}',
    'async function f() {}\nexport { f as default }'
  ])('refuses a default export that is not a store: %s', source => {
    expect(() => read(source)).toThrow('The default export of todo.server.ts is not a store')
  })

  test.each(['export * as x from "./x"', 'export { f } from "./x"'])(
    'refuses a re-export: %s',
    source => {
      expect(() => read(source)).toThrow('todo.server.ts re-exports "./x"')
    }
  )

  test('refuses two names for one store', () => {
    const source = STORE + 'export const todos = defineStore({})\nexport default todos'
    expect(() => read(source)).toThrow('The store "todos" in todo.server.ts is exported twice')
  })

  test('refuses a name that cannot travel in a message', () => {
    expect(() => read(STORE + 'export const größe = defineStore({})')).toThrow(
      'not a valid export name'
    )
    expect(read('export async function größe() {}').functions).toEqual(['größe'])
  })

  test('names the file in a syntax error', () => {
    expect(() => read('export const = 1')).toThrow('todo.server.ts: Unexpected token')
  })
})
