import { expect, test } from 'vitest'
import { callingFunction, wholeTableReads } from './whole-table-reads'

test.each([
  ['SELECT id FROM shareables WHERE visibility = ?', ['shareables']],
  ['SELECT s.id FROM shareables AS s ORDER BY s.id LIMIT 5', ['shareables']],
  ['SELECT count(*) FROM versions', ['versions']],
  [
    "SELECT shareable_id FROM activities WHERE type = 'artifact_viewed'",
    ['activities by type'],
  ],
  ['SELECT id FROM shareables WHERE workspace_id = ?', []],
  [
    'SELECT c.id FROM (SELECT id FROM shareables WHERE workspace_id = ? LIMIT 5) AS c ORDER BY c.id',
    [],
  ],
])('%s', (query, tables) => {
  expect(wholeTableReads(query)).toEqual(tables)
})

test('a read belongs to the product function that made it, and a test may read anything', () => {
  const kysely = '    at prepare (/repo/node_modules/kysely/dist/driver.js:1:1)'
  const fixture =
    '    at prepare (/repo/apps/web/app/test/sqlite-fixture.ts:9:9)'
  const product =
    '    at async Module.listThings (/repo/apps/web/app/services/things.server.ts:3:5)'
  const spec = '    at /repo/apps/web/app/services/things.server.test.ts:7:7'
  expect(callingFunction([fixture, kysely, product, spec].join('\n'))).toBe(
    'app/services/things.server.ts#listThings',
  )
  expect(callingFunction([fixture, kysely, spec].join('\n'))).toBeNull()
})
