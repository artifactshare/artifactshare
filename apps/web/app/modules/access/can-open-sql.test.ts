import { expect, test } from 'vitest'
import { viewerAccessAllowed } from '~/services/access.server'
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
