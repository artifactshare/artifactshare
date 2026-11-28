import { referencedNames } from './lib/module-references.mjs'

export const UNUSED_IMPORT_MESSAGE =
  'is imported but never used. Delete the specifier, and the whole statement when it holds no other binding. Keep a module imported for its side effects as a bare `import "./module"`, and a binding only a type needs as `import type`.'

export function importBindings(program) {
  const bindings = []
  for (const statement of program.body ?? []) {
    if (statement.type !== 'ImportDeclaration') continue
    for (const specifier of statement.specifiers ?? [])
      if (specifier.local?.type === 'Identifier')
        bindings.push({ name: specifier.local.name, node: specifier.local })
  }
  return bindings
}

export function unusedImports(program) {
  const bindings = importBindings(program)
  if (bindings.length === 0) return []
  const used = referencedNames(program)
  return bindings.filter((binding) => !used.has(binding.name))
}

export default {
  meta: { name: 'unused-import' },
  rules: {
    'no-unused-imports': {
      meta: { type: 'problem', schema: [] },
      create(context) {
        return {
          Program(program) {
            for (const { name, node } of unusedImports(program))
              context.report({
                node,
                message: `'${name}' ${UNUSED_IMPORT_MESSAGE}`,
              })
          },
        }
      },
    },
  },
}
