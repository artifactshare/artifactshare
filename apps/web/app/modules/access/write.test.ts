import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  describeCase,
  seedAccessMatrix,
  VIEWERS,
} from '~/test/access-matrix-fixture'
import { findWritableShareable, writableShareableSql } from './write'

test.each([
  { access: 'collaboration' as const, externalPosting: 0 },
  { access: 'collaboration' as const, externalPosting: 1 },
  { access: 'version' as const, externalPosting: 0 },
  { access: 'version' as const, externalPosting: 1 },
])(
  'writableShareableSql decides $access writes the way findWritableShareable does, and no one from another workspace writes through a grant (external posting $externalPosting)',
  async ({ access, externalPosting }) => {
    const { db, sqlite } = createMigratedInMemoryDb()
    const viewers = seedAccessMatrix(sqlite, {
      viewerIds: VIEWERS.map((_, index) => `v${index}.1`),
    })
    sqlite
      .prepare('UPDATE workspaces SET external_posting_enabled = ?')
      .run(externalPosting)
    const mismatches: string[] = []
    for (const { id, viewer } of viewers) {
      const user = {
        id,
        workspaceId: `${id}:${viewer.home === 'artifact' ? 'artifact' : 'home'}`,
        email: `Viewer-${id}@Example.com`,
        emailVerified: viewer.verified,
      }
      const rows = await db
        .selectFrom('shareables')
        .select([
          'shareables.id',
          sql<number>`CASE WHEN ${writableShareableSql(user, null, access)} THEN 1 ELSE 0 END`.as(
            'writable',
          ),
        ])
        .where('shareables.id', '>', `${id}/`)
        .where('shareables.id', '<', `${id}0`)
        .where('shareables.id', 'like', '%/open/%')
        .execute()
      for (const row of rows) {
        const allowed =
          (await findWritableShareable(db, user, row.id, null, access)) !== null
        if (Number(allowed) !== row.writable)
          mismatches.push(
            `${describeCase(row.id)}: sql=${row.writable} ts=${Number(allowed)}`,
          )
        const owner = row.id.split('/')[4]![0] === '1'
        if (viewer.home === 'other' && !owner && (allowed || row.writable))
          mismatches.push(`${describeCase(row.id)}: writable from outside`)
      }
    }
    expect(mismatches.slice(0, 20)).toEqual([])
    await db.destroy()
  },
  120_000,
)
