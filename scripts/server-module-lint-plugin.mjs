import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { patternNames, walk } from './lib/kysely-ast.mjs'
import { referenceNodes, referencedNames } from './lib/module-references.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

const SERVER_ONLY_ROUTE_EXPORTS = new Set([
  'loader',
  'action',
  'middleware',
  'headers',
])
const SERVER_SUFFIX = /\.server(?:\.[cm]?[jt]sx?)?$/u
const SERVER_DIRECTORY = /\/\.server\//u
const APP = 'apps/web/app'
const CLIENT_DIRECTORIES =
  /^apps\/web\/app\/(?:components|guides|hooks|i18n|legal|lib|routes|updates|viewers)\//u
const CLIENT_ENTRIES = new Set([`${APP}/root.tsx`, `${APP}/entry.client.tsx`])

export const SERVER_MODULE_MESSAGE =
  'A `*.server` module must not reach the client bundle, and React Router rejects it in the client build. Move the code that uses it into a `*.server` file, import a type with `import type`, or pass the value through the route loader. A route may use it from its `loader`, `action`, `middleware` or `headers` export, which React Router removes from the client build together with the code only those exports reach, but an unused import stays, so delete it.'

export function isClientReachableScope(file) {
  return (
    (CLIENT_DIRECTORIES.test(file) || CLIENT_ENTRIES.has(file)) &&
    /\.[cm]?[jt]sx?$/u.test(file) &&
    !SERVER_SUFFIX.test(file) &&
    !SERVER_DIRECTORY.test(file) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) &&
    !/\/(?:test|tests|d1-tests|__tests__)\//u.test(file)
  )
}

export function isRouteModule(file) {
  if (file === `${APP}/root.tsx`) return true
  if (!file.startsWith(`${APP}/routes/`)) return false
  const segments = file.split('/')
  const name = segments.pop()
  if (name.startsWith('+')) return false
  return (
    !segments.some((segment) => segment.startsWith('+')) ||
    /^_layout\.[cm]?[jt]sx?$/u.test(name)
  )
}

export function isServerModuleSpecifier(specifier) {
  return (
    typeof specifier === 'string' &&
    (SERVER_SUFFIX.test(specifier) || SERVER_DIRECTORY.test(specifier))
  )
}

function staticName(node) {
  if (node?.type === 'Identifier') return node.name
  if (node?.type === 'Literal' && typeof node.value === 'string')
    return node.value
  return null
}

function isServerSource(statement) {
  return isServerModuleSpecifier(staticName(statement.source))
}

function part(node, kind, { names = [], references } = {}) {
  return {
    node,
    kind,
    names,
    references: references ?? referencedNames(node, { valuesOnly: true }),
  }
}

function exportedParts(statement, removesServerExport) {
  const removed = (name) =>
    removesServerExport && SERVER_ONLY_ROUTE_EXPORTS.has(name)
  const specifiers = statement.specifiers ?? []
  if (specifiers.length > 0)
    return specifiers.map((specifier) =>
      part(
        specifier,
        removed(staticName(specifier.exported)) ? 'removed' : 'surviving',
        {
          references: new Set(
            statement.source
              ? []
              : [staticName(specifier.local)].filter(Boolean),
          ),
        },
      ),
    )
  const declaration = statement.declaration
  if (declaration?.type === 'VariableDeclaration')
    return declaration.declarations.map((declarator) =>
      part(
        declarator,
        declarator.id?.type === 'Identifier' && removed(declarator.id.name)
          ? 'removed'
          : 'surviving',
      ),
    )
  return [
    part(
      statement,
      declaration?.id?.type === 'Identifier' && removed(declaration.id.name)
        ? 'removed'
        : 'surviving',
    ),
  ]
}

function declaredParts(statement) {
  if (statement.type === 'VariableDeclaration')
    return statement.declarations.map((declarator) =>
      part(declarator, 'declaration', {
        names: [...patternNames(declarator.id, new Set())],
      }),
    )
  if (
    statement.type === 'FunctionDeclaration' &&
    statement.id?.type === 'Identifier'
  )
    return [part(statement, 'declaration', { names: [statement.id.name] })]
  return [part(statement, 'surviving')]
}

function moduleParts(program, { routeModule = false } = {}) {
  const parts = []
  for (const statement of program.body ?? []) {
    if (statement.type === 'ImportDeclaration') continue
    if (statement.type === 'ExportNamedDeclaration')
      parts.push(...exportedParts(statement, routeModule))
    else if (
      statement.type === 'ExportDefaultDeclaration' ||
      statement.type === 'ExportAllDeclaration'
    )
      parts.push(part(statement, 'surviving'))
    else parts.push(...declaredParts(statement))
  }
  const references = referenceNodes(program, { valuesOnly: true })
  for (const entry of parts) {
    if (entry.kind !== 'declaration') continue
    const referencedElsewhere = entry.names.some((name) =>
      (references.get(name) ?? []).some(
        (node) => node.start < entry.node.start || node.end > entry.node.end,
      ),
    )
    if (!referencedElsewhere) entry.kind = 'surviving'
  }
  return parts
}

function survivingRanges(program, options) {
  const parts = moduleParts(program, options)
  const declarers = new Map()
  for (const entry of parts)
    if (entry.kind === 'declaration')
      for (const name of entry.names) declarers.set(name, entry)
  const queue = parts.filter((entry) => entry.kind === 'surviving')
  const seen = new Set(queue)
  while (queue.length > 0) {
    const entry = queue.pop()
    for (const name of entry.references) {
      const declarer = declarers.get(name)
      if (!declarer || seen.has(declarer)) continue
      seen.add(declarer)
      queue.push(declarer)
    }
  }
  return [...seen].map((entry) => [entry.node.start, entry.node.end])
}

export function serverValueImports(program, options) {
  const ranges = survivingRanges(program, options)
  const survives = (node) =>
    ranges.some(([start, end]) => node.start >= start && node.end <= end)
  const routeModule = options?.routeModule === true
  const bindings = new Map()
  const reported = []
  for (const statement of program.body ?? []) {
    if (statement.type === 'ImportDeclaration') {
      if (!isServerSource(statement) || statement.importKind === 'type')
        continue
      for (const specifier of statement.specifiers ?? [])
        if (
          specifier.importKind !== 'type' &&
          specifier.local?.type === 'Identifier'
        )
          bindings.set(specifier.local.name, specifier.local)
      continue
    }
    if (
      statement.type !== 'ExportNamedDeclaration' &&
      statement.type !== 'ExportAllDeclaration'
    )
      continue
    if (!isServerSource(statement) || statement.exportKind === 'type') continue
    if (statement.type === 'ExportAllDeclaration') {
      reported.push(statement.source)
      continue
    }
    for (const specifier of statement.specifiers ?? [])
      if (
        specifier.exportKind !== 'type' &&
        !(
          routeModule &&
          SERVER_ONLY_ROUTE_EXPORTS.has(staticName(specifier.exported))
        )
      )
        reported.push(specifier)
  }
  const references = referenceNodes(program, { valuesOnly: true })
  for (const [name, node] of bindings) {
    const found = references.get(name) ?? []
    if (found.length > 0 && !found.some((reference) => survives(reference)))
      continue
    reported.push(node)
  }
  walk(program, (node) => {
    if (node.type !== 'ImportExpression') return
    if (!isServerModuleSpecifier(staticName(node.source))) return
    if (survives(node)) reported.push(node.source)
  })
  return reported.sort((left, right) => left.start - right.start)
}

export default {
  meta: { name: 'server-module' },
  rules: {
    'no-client-value-import': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const file = relative(root, context.filename).replaceAll('\\', '/')
        if (
          !isClientReachableScope(file) ||
          !context.sourceCode.text.includes('.server')
        )
          return {}
        const options = { routeModule: isRouteModule(file) }
        return {
          Program(program) {
            for (const node of serverValueImports(program, options))
              context.report({ node, message: SERVER_MODULE_MESSAGE })
          },
        }
      },
    },
  },
}
