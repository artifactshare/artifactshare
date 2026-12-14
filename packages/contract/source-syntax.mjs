import { parseSync } from 'oxc-parser'

const programs = new Map()

function program(source) {
  let parsed = programs.get(source)
  if (!parsed) {
    parsed = parseSync('source.ts', source, { lang: 'ts' }).program
    programs.set(source, parsed)
  }
  return parsed
}

function* nodes(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) yield* nodes(child)
    return
  }
  if (typeof node.type === 'string') yield node
  for (const [key, value] of Object.entries(node))
    if (key !== 'parent' && value && typeof value === 'object')
      yield* nodes(value)
}

function unwrap(node) {
  let current = node
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  )
    current = current.expression
  return current
}

function propertyName(property) {
  if (property.type !== 'Property') return null
  if (property.key.type === 'Identifier') return property.key.name
  if (property.key.type === 'Literal' && typeof property.key.value === 'string')
    return property.key.value
  return null
}

function isRegisterTool(node) {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee
  const name =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression' && !callee.computed
        ? callee.property.name
        : null
  const first = node.arguments[0]
  return (
    name === 'registerTool' &&
    first?.type === 'Literal' &&
    typeof first.value === 'string'
  )
}

function registeredTools(source) {
  return [...nodes(program(source))].filter(isRegisterTool).map((call) => ({
    name: call.arguments[0].value,
    call,
    options:
      unwrap(call.arguments[1])?.type === 'ObjectExpression'
        ? unwrap(call.arguments[1])
        : null,
  }))
}

function declaration(source, name) {
  for (const node of nodes(program(source)))
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.id.name === name
    )
      return unwrap(node.init)
  return null
}

function objectOf(node) {
  const value = unwrap(node)
  if (value?.type === 'ObjectExpression') return value
  if (value?.type === 'CallExpression') {
    const first = unwrap(value.arguments[0])
    if (first?.type === 'ObjectExpression') return first
  }
  return null
}

export function mcpToolNames(source) {
  return registeredTools(source).map((tool) => tool.name)
}

export function mcpToolBlock(source, name) {
  const tool = registeredTools(source).find((entry) => entry.name === name)
  return tool ? source.slice(tool.call.start, tool.call.end) : ''
}

function schemaFieldNames(source, name, seen = new Set()) {
  if (seen.has(name)) return []
  seen.add(name)
  const value = declaration(source, name)
  if (value?.type === 'Identifier')
    return schemaFieldNames(source, value.name, seen)
  const object = objectOf(value)
  if (!object) return []
  const spreads = object.properties
    .filter(
      (property) =>
        property.type === 'SpreadElement' &&
        unwrap(property.argument)?.type === 'Identifier',
    )
    .flatMap((property) =>
      schemaFieldNames(source, unwrap(property.argument).name, seen),
    )
  const fields = object.properties.map(propertyName).filter(Boolean)
  return [...spreads, ...fields]
}

export function mcpToolSchemaFields(source, toolName, key) {
  const tool = registeredTools(source).find((entry) => entry.name === toolName)
  const property = tool?.options?.properties.find(
    (candidate) => propertyName(candidate) === key,
  )
  if (!property) return []
  const value = unwrap(property.value)
  if (value.type === 'Identifier') return schemaFieldNames(source, value.name)
  const wrapped = value.type === 'CallExpression' && unwrap(value.arguments[0])
  if (wrapped?.type === 'Identifier')
    return schemaFieldNames(source, wrapped.name)
  const object = objectOf(value)
  return object ? object.properties.map(propertyName).filter(Boolean) : []
}

export function constObjectBlock(source, name) {
  for (const node of nodes(program(source)))
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.id.name === name &&
      node.init
    )
      return source.slice(node.start, node.end)
  return ''
}

export function constStringArray(source, name) {
  const value = declaration(source, name)
  if (value?.type !== 'ArrayExpression') return []
  return value.elements
    .map(unwrap)
    .filter(
      (element) =>
        element?.type === 'Literal' && typeof element.value === 'string',
    )
    .map((element) => element.value)
}

export function exportedNames(source) {
  const names = new Set()
  for (const statement of program(source).body) {
    if (statement.type !== 'ExportNamedDeclaration') continue
    const exported = statement.declaration
    if (exported?.type === 'VariableDeclaration')
      for (const declarator of exported.declarations)
        if (declarator.id.type === 'Identifier') names.add(declarator.id.name)
    if (exported?.id?.type === 'Identifier') names.add(exported.id.name)
    for (const specifier of statement.specifiers ?? [])
      names.add(specifier.exported.name ?? specifier.exported.value)
  }
  return names
}
