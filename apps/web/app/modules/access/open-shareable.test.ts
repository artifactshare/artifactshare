import { expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  describeCase,
  NOW,
  seedAccessMatrix,
} from '~/test/access-matrix-fixture'
import { canOpenSql } from './facts'
import { openShareable } from './open-shareable'

const VIEWER_SAMPLE = [0, 1, 2, 5, 9, 14, 15, 21, 28, 31].flatMap((index) => [
  `v${index}.0`,
  `v${index}.1`,
])

test('openShareable opens exactly what canOpenSql allows, for signed-in and anonymous viewers', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  const viewers = seedAccessMatrix(sqlite, { viewerIds: VIEWER_SAMPLE })
  const mismatches: string[] = []
  for (const { id } of viewers)
    for (const viewerUserId of [id, null]) {
      const rows = await db
        .selectFrom('shareables')
        .select([
          'shareables.id',
          canOpenSql({ viewerUserId, now: NOW }).as('can_open'),
        ])
        .where('shareables.id', '>', `${id}/`)
        .where('shareables.id', '<', `${id}0`)
        .execute()
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        const opened = await openShareable(db, {
          shareableId: row.id,
          viewerUserId,
          now: NOW,
        })
        const expected = Number(row.can_open) === 1 ? 'open' : 'denied'
        if (opened.kind !== expected)
          mismatches.push(
            `viewer ${String(viewerUserId)}, ${describeCase(row.id)}: openShareable=${opened.kind}, canOpenSql=${expected}`,
          )
      }
    }
  expect(mismatches.slice(0, 20)).toEqual([])
  await db.destroy()
}, 120_000)

test('openShareable returns the selected row with the decision, and not-found when the selection finds no row', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  seedAccessMatrix(sqlite, { viewerIds: ['v1.1'] })
  const select = (
    shareable: Parameters<Parameters<typeof openShareable>[2]>[0],
  ) =>
    shareable
      .innerJoin('users as owner', 'owner.id', 'shareables.owner_user_id')
      .select(['shareables.name', 'owner.email as owner_email'])
  const input = (shareableId: string, viewerUserId: string | null) => ({
    shareableId,
    viewerUserId,
    now: NOW,
  })

  const suspended = await openShareable(
    db,
    input('v1.1/1/link/suspended/00', null),
    select,
  )
  expect(suspended).toMatchObject({
    kind: 'denied',
    shareable: { name: 'file.html', owner_email: 'host-v1.1@example.com' },
    facts: { linkSuspended: true },
  })
  await expect(
    openShareable(db, input('v1.1/1/private/open/10', 'v1.1'), select),
  ).resolves.toMatchObject({ kind: 'open', shareable: { name: 'file.html' } })
  await expect(
    openShareable(db, input('v1.1/1/private/open/00', 'v1.1')),
  ).resolves.toMatchObject({
    kind: 'denied',
    shareable: { id: 'v1.1/1/private/open/00' },
  })
  await expect(
    openShareable(db, input('missing', 'v1.1'), select),
  ).resolves.toEqual({ kind: 'not-found' })
  await expect(
    openShareable(db, input('v1.1/1/private/open/10', 'v1.1'), (shareable) =>
      shareable
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .select('versions.r2_key'),
    ),
  ).resolves.toEqual({ kind: 'not-found' })
  await db.destroy()
})
