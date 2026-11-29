import { walkNodes } from './kysely-ast.mjs'

const REFERENCE_TYPES = new Set(['Identifier', 'JSXIdentifier'])
const MEMBER_PARENTS = new Set(['JSXMemberExpression', 'MemberExpression'])
const KEYED_PARENTS = new Set([
  'MethodDefinition',
  'Property',
  'PropertyDefinition',
  'TSMethodSignature',
  'TSPropertySignature',
])
const TYPE_NODES = new Set([
  'TSArrayType',
  'TSClassImplements',
  'TSConditionalType',
  'TSConstructorType',
  'TSFunctionType',
  'TSImportType',
  'TSIndexedAccessType',
  'TSInterfaceBody',
  'TSInterfaceHeritage',
  'TSIntersectionType',
  'TSMappedType',
  'TSTupleType',
  'TSTypeAliasDeclaration',
  'TSTypeAnnotation',
  'TSTypeLiteral',
  'TSTypeOperator',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSTypePredicate',
  'TSTypeQuery',
  'TSTypeReference',
  'TSUnionType',
])

function exportsFromModule(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1)
    if (ancestors[index].type === 'ExportNamedDeclaration')
      return Boolean(ancestors[index].source)
  return false
}

export function isReference(node, ancestors) {
  if (!REFERENCE_TYPES.has(node.type) || typeof node.name !== 'string')
    return false
  if (ancestors.some((ancestor) => ancestor.type === 'ImportDeclaration'))
    return false
  const parent = ancestors.at(-1)
  if (!parent) return true
  if (MEMBER_PARENTS.has(parent.type))
    return parent.computed === true || parent.property !== node
  if (parent.type === 'TSQualifiedName') return parent.right !== node
  if (KEYED_PARENTS.has(parent.type))
    return (
      parent.computed === true || parent.key !== node || parent.value === node
    )
  if (parent.type === 'JSXAttribute' || parent.type === 'JSXNamespacedName')
    return parent.name !== node
  if (parent.type === 'ExportSpecifier')
    return !exportsFromModule(ancestors) && parent.local === node
  return true
}

export function isTypePosition(ancestors) {
  return ancestors.some((ancestor) => TYPE_NODES.has(ancestor.type))
}

export function referenceNodes(node, { valuesOnly = false } = {}) {
  const references = new Map()
  walkNodes(node, (child, ancestors) => {
    if (!isReference(child, ancestors)) return
    if (valuesOnly && isTypePosition(ancestors)) return
    const found = references.get(child.name)
    if (found) found.push(child)
    else references.set(child.name, [child])
  })
  return references
}

export function referencedNames(node, options) {
  return new Set(referenceNodes(node, options).keys())
}
