import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { breakingChanges } from './check-api-v1-breaking.mjs'

const text = readFileSync(
  new URL('../apps/web/app/lib/openapi-v1.generated.json', import.meta.url),
  'utf8',
)
const changed = (change) => {
  const specification = JSON.parse(text)
  change(specification)
  return breakingChanges(text, JSON.stringify(specification))
}
const connection = (specification) =>
  specification.components.schemas.Connection

test('a new field and a new operation are fine', () => {
  assert.equal(
    changed((specification) => {
      connection(specification).properties.plan = { type: 'string' }
      specification.paths['/other'] = specification.paths['/connection']
      delete specification.paths['/other'].get.operationId
    }),
    null,
  )
})

test('taking away what installed apps use is refused', () => {
  assert.match(
    changed((specification) => {
      delete connection(specification).properties.person
      connection(specification).required = ['app']
    }),
    /person/,
  )
  assert.match(
    changed((specification) => {
      delete specification.paths['/connection']
    }),
    /connection/,
  )
})
