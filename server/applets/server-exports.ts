import { parse, type ParserPlugin } from '@babel/parser'
import type { Expression, Statement } from '@babel/types'
import { basename } from 'node:path'

// What a browser may reach in a `.server.ts` file. A store's default export is
// listed as `default`.
export type ServerExports = { functions: string[]; stores: string[] }

// `type` covers everything TypeScript erases; `other` is a value that a
// `.server.ts` file must not export.
type ExportKind = 'function' | 'store' | 'type' | 'other'

const PARSER_PLUGINS: ParserPlugin[] = [
  'typescript',
  'decorators-legacy',
  'decoratorAutoAccessors',
  'explicitResourceManagement'
]

// A store's name travels in messages, which accept only these characters.
const STORE_NAME = /^[A-Za-z0-9_$]+$/
// The browser gets a module that exports the same names, so they must be identifiers.
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u

// A namespace like this has no value, so TypeScript erases it.
function hasOnlyTypes(body: Statement[]): boolean {
  return body.every(node => {
    const inner = node.type === 'ExportNamedDeclaration' ? node.declaration : node
    return inner?.type === 'TSTypeAliasDeclaration' || inner?.type === 'TSInterfaceDeclaration'
  })
}

function unwrapTypes(expression: Expression): Expression {
  while (
    expression.type === 'TSAsExpression' ||
    expression.type === 'TSSatisfiesExpression' ||
    expression.type === 'TSNonNullExpression'
  ) {
    expression = expression.expression
  }
  return expression
}

// The local names of `defineStore` from `moi/store`, so a renamed import works
// and another function with the same name is not taken for it.
function defineStoreNames(body: Statement[]): Set<string> {
  const names = new Set<string>()
  for (const node of body) {
    if (node.type !== 'ImportDeclaration' || node.source.value !== 'moi/store') continue
    for (const specifier of node.specifiers) {
      if (specifier.type !== 'ImportSpecifier') continue
      const { imported } = specifier
      const name = imported.type === 'Identifier' ? imported.name : imported.value
      if (name === 'defineStore') names.add(specifier.local.name)
    }
  }
  return names
}

// Sorts the exports of a server file by reading its syntax tree. The file is
// never run here: it may open a database or need the workspace's env. Throws
// for an export that can be neither called over RPC nor opened as a store.
export function parseServerExports(source: string, filePath: string): ServerExports {
  const file = basename(filePath)
  let body: Statement[]
  try {
    body = parse(source, { sourceType: 'module', plugins: PARSER_PLUGINS }).program.body
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`)
  }

  const storeFactories = defineStoreNames(body)
  const expressionKind = (wrapped: Expression): ExportKind => {
    const value = unwrapTypes(wrapped)
    if (value.type === 'ArrowFunctionExpression' || value.type === 'FunctionExpression') {
      return value.async && !value.generator ? 'function' : 'other'
    }
    return value.type === 'CallExpression' &&
      value.callee.type === 'Identifier' &&
      storeFactories.has(value.callee.name)
      ? 'store'
      : 'other'
  }

  // Values and types are separate: one name can be both.
  const values = new Map<string, ExportKind>()
  const types = new Set<string>()
  // Records what a top-level statement declares and returns the value names.
  const declare = (node: Statement): string[] => {
    switch (node.type) {
      case 'FunctionDeclaration':
        if (!node.id) return []
        // An async generator cannot be called from a browser, but another server
        // file may import it.
        values.set(node.id.name, node.async ? 'function' : 'other')
        return [node.id.name]
      case 'VariableDeclaration':
        if (node.declare) return []
        return node.declarations.map(({ id, init }) => {
          const name = id.type === 'Identifier' ? id.name : source.slice(id.start!, id.end!)
          values.set(name, node.kind === 'const' && init ? expressionKind(init) : 'other')
          return name
        })
      case 'ClassDeclaration':
      case 'TSEnumDeclaration':
      case 'TSModuleDeclaration': {
        if (node.declare || !node.id) return []
        const name = node.id.type === 'Identifier' ? node.id.name : node.id.value
        if (
          node.type === 'TSModuleDeclaration' &&
          node.body.type === 'TSModuleBlock' &&
          hasOnlyTypes(node.body.body)
        ) {
          types.add(name)
          return []
        }
        values.set(name, 'other')
        return [name]
      }
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
        types.add(node.id.name)
        return []
      case 'ImportDeclaration':
        for (const specifier of node.specifiers) {
          const isType =
            node.importKind === 'type' ||
            (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type')
          if (isType) types.add(specifier.local.name)
        }
        return []
      default:
        // Includes overload signatures: the implementation follows them.
        return []
    }
  }
  for (const node of body) {
    declare(node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node)
  }
  const localKind = (name: string): ExportKind =>
    values.get(name) ?? (types.has(name) ? 'type' : 'other')

  const result: ServerExports = { functions: [], stores: [] }
  const exportedStores = new Set<string>()
  const add = (name: string, kind: ExportKind, local?: string) => {
    if (kind === 'type') return
    if (name === 'default' && kind !== 'store') {
      throw new Error(
        `The default export of ${file} is not a store. ` +
          `Use \`export default defineStore({ … })\` with defineStore from "moi/store", ` +
          `or a named export for an async function.`
      )
    }
    if (kind === 'other') {
      throw new Error(
        `"${name}" in ${file} is not an async function or a store. ` +
          `.server.ts files can only export async functions and stores made with defineStore.`
      )
    }
    if (!(kind === 'store' ? STORE_NAME : IDENTIFIER).test(name)) {
      throw new Error(
        `"${name}" in ${file} is not a valid export name. Use only A-Z, a-z, 0-9, _ and $.`
      )
    }
    if (kind === 'function') {
      result.functions.push(name)
      return
    }
    // Each name opens its own copy of the state, so two names for one store
    // would not see each other's changes.
    if (local !== undefined && exportedStores.has(local)) {
      throw new Error(
        `The store "${local}" in ${file} is exported twice. Export it under one name.`
      )
    }
    if (local !== undefined) exportedStores.add(local)
    result.stores.push(name)
  }

  for (const node of body) {
    // `export * from` is not followed: the browser does not get those names.
    if (node.type === 'ExportAllDeclaration') continue
    if (node.type === 'ExportDefaultDeclaration') {
      const { declaration } = node
      if (declaration.type === 'TSDeclareFunction') continue
      if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
        add('default', 'other')
        continue
      }
      // Babel types leave out `export default interface`.
      if ((declaration as Statement | Expression).type === 'TSInterfaceDeclaration') continue
      const value = unwrapTypes(declaration)
      if (value.type === 'Identifier') add('default', localKind(value.name), value.name)
      else add('default', expressionKind(value))
      continue
    }
    if (node.type !== 'ExportNamedDeclaration' || node.exportKind === 'type') continue
    if (node.declaration) {
      for (const name of declare(node.declaration)) add(name, localKind(name), name)
    }
    for (const specifier of node.specifiers) {
      if (specifier.type === 'ExportSpecifier' && specifier.exportKind === 'type') continue
      if (node.source || specifier.type !== 'ExportSpecifier') {
        throw new Error(
          `${file} re-exports "${node.source?.value}". Define the functions and stores in ${file} itself.`
        )
      }
      const { exported, local } = specifier
      const name = exported.type === 'Identifier' ? exported.name : exported.value
      add(name, localKind(local.name), local.name)
    }
  }
  return result
}
