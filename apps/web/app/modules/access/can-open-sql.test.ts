import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { viewerAccessAllowed } from './facts'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  describeCase,
  NOW,
  seedAccessMatrix,
  VIEWERS,
} from '~/test/access-matrix-fixture'
import {
  canOpenSql,
  viewerAccessFactsFromRow,
  viewerAccessFactsQuery,
  type ViewerAccessFactsRow,
  userCanOpenShareableSql,
} from './facts'

test('canOpenSql decides every enumerated viewer and artifact the way viewerAccessAllowed decides on the loaded facts', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  const viewers = seedAccessMatrix(sqlite)
  const everyArtifactState = (['team', 'plus'] as const).flatMap((plan) =>
    viewers.filter(
      (entry) => entry.viewer === VIEWERS.find((v) => v.plan === plan),
    ),
  )
  const evaluations = [
    ...viewers.map((entry) => ({ ...entry, viewerUserId: entry.id })),
    ...[null, 'missing-viewer'].flatMap((viewerUserId) =>
      everyArtifactState.map((entry) => ({ ...entry, viewerUserId })),
    ),
  ]

  const mismatches: string[] = []
  for (const { id, pairs, viewerUserId } of evaluations) {
    const rows = (await viewerAccessFactsQuery(db, { viewerUserId, now: NOW })
      .select([
        'shareables.id as shareable_id',
        canOpenSql({ viewerUserId, now: NOW }).as('can_open'),
      ])
      .where('shareables.id', '>', `${id}/`)
      .where('shareables.id', '<', `${id}0`)
      .execute()) as unknown as Array<
      ViewerAccessFactsRow & { shareable_id: string; can_open: unknown }
    >
    expect(rows).toHaveLength(pairs)
    for (const row of rows) {
      const expected = viewerAccessAllowed(viewerAccessFactsFromRow(row))
        ? 1
        : 0
      if (row.can_open !== expected)
        mismatches.push(
          `viewer ${String(viewerUserId)}, ${describeCase(row.shareable_id)}: canOpenSql=${String(row.can_open)}, viewerAccessAllowed=${expected}`,
        )
    }
  }

  expect(mismatches.slice(0, 20)).toEqual([])
  await db.destroy()
}, 60_000)

const VIEWER_SAMPLE = [1, 2, 3, 8, 14, 15, 16, 21, 28, 30].flatMap((index) => [
  `v${index}.0`,
  `v${index}.1`,
])

test('userCanOpenShareableSql, keyed on a users row, agrees with canOpenSql for a sample of signed-in viewers and every artifact state', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  const viewers = seedAccessMatrix(sqlite, { viewerIds: VIEWER_SAMPLE })

  const mismatches: string[] = []
  for (const { id, pairs } of viewers) {
    const rows = await db
      .selectFrom('shareables')
      .select([
        'shareables.id as shareable_id',
        canOpenSql({ viewerUserId: id, now: NOW }).as('can_open'),
      ])
      .where('shareables.id', '>', `${id}/`)
      .where('shareables.id', '<', `${id}0`)
      .execute()
    expect(rows).toHaveLength(pairs)
    const keyed = new Map<string, number>()
    for (let start = 0; start < rows.length; start += 10) {
      const parts = rows.slice(start, start + 10).map(
        (row) =>
          sql`SELECT ${row.shareable_id} AS shareable_id, ${userCanOpenShareableSql(
            {
              shareableId: row.shareable_id,
              userId: sql.ref('users.id'),
              now: NOW,
            },
          )} AS can_open FROM users WHERE users.id = ${id}`,
      )
      const answer = await sql<{
        shareable_id: string
        can_open: number
      }>`${sql.join(parts, sql` UNION ALL `)}`.execute(db)
      for (const got of answer.rows)
        keyed.set(got.shareable_id, Number(got.can_open))
    }
    for (const row of rows) {
      const actual = keyed.get(row.shareable_id) ?? 0
      if (actual !== Number(row.can_open))
        mismatches.push(
          `viewer ${id}, ${describeCase(row.shareable_id)}: userCanOpenShareableSql=${actual}, canOpenSql=${String(row.can_open)}`,
        )
    }
  }

  expect(mismatches.slice(0, 20)).toEqual([])
  await db.destroy()
}, 60_000)
