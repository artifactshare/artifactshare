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
const DECLARATION_TYPES = new Set([
  'ClassDeclaration',
  'FunctionDeclaration',
  'TSDeclareFunction',
  'TSEnumDeclaration',
  'TSInterfaceDeclaration',
  'TSModuleDeclaration',
  'TSTypeAliasDeclaration',
  'VariableDeclaration',
])
const SERVER_SUFFIX = /\.server(?:\.[cm]?[jt]sx?)?$/u
const SERVER_DIRECTORY = /\/\.server\//u

export const SERVER_MODULE_MESSAGE =
  'A `*.server` module must not reach the client bundle, and React Router rejects it in the client build. Move the code that uses it into a `*.server` file, import a type with `import type`, or pass the value through the route loader. A route may use it from its `loader`, `action`, `middleware` or `headers` export, which React Router removes from the client build together with the code only those exports reach, but an unused import stays, so delete it.'

export function isClientReachableScope(file) {
  return (
    /^apps\/web\/app\/(?:components|guides|hooks|i18n|legal|lib|routes|updates|viewers)\//u.test(
      file,
    ) &&
    /\.[cm]?[jt]sx?$/u.test(file) &&
    !SERVER_SUFFIX.test(file) &&
    !SERVER_DIRECTORY.test(file) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) &&
    !/\/(?:test|tests|d1-tests|__tests__)\//u.test(file)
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

function declaredNames(node) {
  if (node?.type === 'VariableDeclaration')
    return node.declarations.flatMap((declarator) => [
      ...patternNames(declarator.id, new Set()),
    ])
  if (DECLARATION_TYPES.has(node?.type) && node.id?.type === 'Identifier')
    return [node.id.name]
  return []
}

function serverExportNames(statement) {
  if (statement.declaration) return declaredNames(statement.declaration)
  return (statement.specifiers ?? []).map((specifier) =>
    staticName(specifier.exported),
  )
}

function classify(statement) {
  if (statement.type === 'ImportDeclaration') return 'import'
  if (statement.type === 'ExportAllDeclaration') return 'surviving'
  if (statement.type === 'ExportDefaultDeclaration') return 'surviving'
  if (statement.type === 'ExportNamedDeclaration') {
    const names = serverExportNames(statement)
    return names.length > 0 &&
      names.every((name) => SERVER_ONLY_ROUTE_EXPORTS.has(name))
      ? 'serverExport'
      : 'surviving'
  }
  return DECLARATION_TYPES.has(statement.type) ? 'declaration' : 'surviving'
}

export function clientReachableStatements(program) {
  const statements = (program.body ?? []).map((statement) => ({
    statement,
    kind: classify(statement),
    names: declaredNames(
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement,
    ),
    references:
      statement.type === 'ImportDeclaration'
        ? new Set()
        : referencedNames(statement, { valuesOnly: true }),
  }))
  const declarers = new Map()
  for (const entry of statements)
    if (entry.kind === 'declaration')
      for (const name of entry.names) declarers.set(name, entry)
  const seen = new Set()
  const queue = statements.filter((entry) => entry.kind === 'surviving')
  for (const entry of queue) seen.add(entry)
  while (queue.length > 0) {
    const entry = queue.pop()
    for (const name of entry.references) {
      const declarer = declarers.get(name)
      if (!declarer || seen.has(declarer)) continue
      seen.add(declarer)
      queue.push(declarer)
    }
  }
  return new Set([...seen].map((entry) => entry.statement))
}

export function serverValueImports(program) {
  const reachable = clientReachableStatements(program)
  const statements = program.body ?? []
  const survives = (node) =>
    statements.some(
      (statement) =>
        node.start >= statement.start &&
        node.end <= statement.end &&
        reachable.has(statement),
    )
  const bindings = new Map()
  const reported = []
  for (const statement of statements) {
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
        !SERVER_ONLY_ROUTE_EXPORTS.has(staticName(specifier.exported))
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
        return {
          Program(program) {
            for (const node of serverValueImports(program))
              context.report({ node, message: SERVER_MODULE_MESSAGE })
          },
        }
      },
    },
  },
}
