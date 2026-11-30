import { parseSync, visitorKeys } from 'oxc-parser'

const parsed = new Map()
const derived = new Map()

function parse(text) {
  let result = parsed.get(text)
  if (!result) {
    result = parseSync('source.tsx', text, { range: true })
    if (result.errors.length) {
      const asTs = parseSync('source.ts', text, { range: true })
      if (asTs.errors.length === 0) result = asTs
    }
    if (result.errors.length)
      throw new Error(
        `tsx-source: ${result.errors[0].message} in ${JSON.stringify(text.slice(0, 80))}`,
      )
    if (parsed.size >= 8) parsed.clear()
    parsed.set(text, result)
  }
  return result
}

function memo(text, key, compute) {
  let entry = derived.get(text)
  if (!entry) derived.set(text, (entry = {}))
  if (!(key in entry)) entry[key] = compute()
  return entry[key]
}

function visit(node, callback) {
  if (!node) return
  callback(node)
  for (const key of visitorKeys[node.type] ?? []) {
    const child = node[key]
    if (Array.isArray(child)) for (const item of child) visit(item, callback)
    else if (child) visit(child, callback)
  }
}

function walk(node) {
  const nodes = []
  visit(node, (child) => nodes.push(child))
  return nodes
}

function isStringLiteral(node) {
  return node?.type === 'Literal' && typeof node.value === 'string'
}

function quotedContent(text, node) {
  return text.slice(node.start + 1, node.end - 1)
}

export function withoutComments(text) {
  return memo(text, 'withoutComments', () => stripComments(text))
}

function stripComments(text) {
  const { comments } = parse(text)
  if (comments.length === 0) return text
  let out = ''
  let cursor = 0
  for (const comment of comments) {
    out += text.slice(cursor, comment.start)
    cursor = comment.end
  }
  return out + text.slice(cursor)
}

export function stringContents(text) {
  return memo(text, 'strings', () => collectStringContents(text))
}

function collectStringContents(text) {
  const contents = []
  for (const node of walk(parse(text).program)) {
    if (isStringLiteral(node)) contents.push(quotedContent(text, node))
    else if (node.type === 'TemplateElement') contents.push(node.value.raw)
  }
  return contents
}

const LAYOUT_PRIMITIVE_SOURCE_RE =
  /^(?:~\/components\/layout\/(?:stack|inline)|\.\/(?:stack|inline)|(?:\.\.?\/)+(?:[^'"]*\/)?layout\/(?:stack|inline))$/
const LAYOUT_PRIMITIVES = new Set(['Stack', 'Inline'])

export function layoutPrimitiveImportNames(text) {
  const names = new Set()
  for (const statement of parse(text).program.body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.importKind === 'type' ||
      !LAYOUT_PRIMITIVE_SOURCE_RE.test(statement.source.value)
    )
      continue
    for (const specifier of statement.specifiers) {
      if (
        specifier.type === 'ImportSpecifier' &&
        specifier.importKind !== 'type' &&
        LAYOUT_PRIMITIVES.has(
          specifier.imported.name ?? specifier.imported.value,
        )
      )
        names.add(specifier.local.name)
    }
  }
  return names
}

function staticString(node) {
  if (isStringLiteral(node)) return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0].value.cooked
  return null
}

function staticClassConstants(text) {
  const constants = new Map()
  for (const node of walk(parse(text).program)) {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'const') continue
    for (const declarator of node.declarations) {
      if (declarator.id.type !== 'Identifier') continue
      const value = staticString(declarator.init)
      if (value !== null) {
        constants.set(declarator.id.name, value)
        continue
      }
      if (declarator.init?.type !== 'ArrayExpression') continue
      const values = declarator.init.elements.flatMap((element) => {
        const literal = staticString(element)
        if (literal !== null) return [literal]
        if (element?.type === 'Identifier' && constants.has(element.name))
          return [constants.get(element.name)]
        return []
      })
      if (values.length) constants.set(declarator.id.name, values.join(' '))
    }
  }
  return constants
}

function isClassHelperCall(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    (node.callee.name === 'cn' || node.callee.name === 'clsx')
  )
}

function objectKeys(node) {
  return node.properties.flatMap((property) => {
    if (property.type !== 'Property' || property.computed) return []
    if (property.key.type === 'Identifier') return [property.key.name]
    return isStringLiteral(property.key) ? [property.key.value] : []
  })
}

function resolveClassExpression(node, constants, depth = 0) {
  if (!node || depth > 4) return { values: [], resolved: false }
  const literal = staticString(node)
  if (literal !== null) return { values: [literal], resolved: true }
  if (node.type === 'Identifier' && constants.has(node.name))
    return { values: [constants.get(node.name)], resolved: true }
  const parts =
    node.type === 'ArrayExpression'
      ? node.elements
      : isClassHelperCall(node)
        ? node.arguments
        : null
  if (!parts) {
    const values = []
    for (const child of walk(node))
      if (isStringLiteral(child)) values.push(child.value)
    return { values, resolved: false }
  }
  const values = []
  let resolved = true
  for (const part of parts) {
    if (part?.type === 'ObjectExpression' && isClassHelperCall(node)) {
      const keys = objectKeys(part)
      values.push(...keys)
      resolved &&= keys.length > 0
      continue
    }
    const inner = resolveClassExpression(part, constants, depth + 1)
    values.push(...inner.values)
    resolved &&= inner.resolved
  }
  return { values, resolved }
}

function elementName(name) {
  if (name.type === 'JSXIdentifier') return name.name
  if (name.type === 'JSXMemberExpression')
    return `${elementName(name.object)}.${name.property.name}`
  if (name.type === 'JSXNamespacedName')
    return `${name.namespace.name}:${name.name.name}`
  return ''
}

export function openingElements(text) {
  return memo(text, 'elements', () => collectOpeningElements(text))
}

function collectOpeningElements(text) {
  const constants = staticClassConstants(text)
  const elements = []
  for (const node of walk(parse(text).program)) {
    if (node.type !== 'JSXOpeningElement') continue
    const classNames = []
    let dynamic = null
    for (const attribute of node.attributes) {
      if (
        attribute.type !== 'JSXAttribute' ||
        attribute.name.type !== 'JSXIdentifier' ||
        attribute.name.name !== 'className'
      )
        continue
      const value = attribute.value
      if (isStringLiteral(value)) {
        classNames.push(value.value)
        continue
      }
      if (value?.type !== 'JSXExpressionContainer') continue
      const resolved = resolveClassExpression(value.expression, constants)
      classNames.push(...resolved.values)
      if (!resolved.resolved)
        dynamic ??= text.slice(value.expression.start, value.expression.end)
    }
    elements.push({
      name: elementName(node.name),
      offset: node.start,
      classNames,
      dynamicClassName: dynamic,
    })
  }
  return elements.sort((a, b) => a.offset - b.offset)
}
