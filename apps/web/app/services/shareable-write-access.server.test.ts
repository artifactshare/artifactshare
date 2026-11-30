import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  describeCase,
  seedAccessMatrix,
  VIEWERS,
} from '~/test/access-matrix-fixture'
import {
  findWritableShareable,
  writableShareableSql,
} from './shareable-write-access.server'

test.each([
  { access: 'collaboration' as const, externalPosting: 0, free: false },
  { access: 'version' as const, externalPosting: 0, free: false },
  { access: 'version' as const, externalPosting: 1, free: false },
  { access: 'version' as const, externalPosting: 1, free: true },
])(
  'writableShareableSql decides $access writes (external posting $externalPosting, free $free) the way findWritableShareable does, except the external grant posting policy the batch guard reports',
  async ({ access, externalPosting, free }) => {
    const { db, sqlite } = createMigratedInMemoryDb()
    const viewers = seedAccessMatrix(sqlite, {
      viewerIds: VIEWERS.map((_, index) => `v${index}.1`),
    })
    sqlite
      .prepare('UPDATE workspaces SET external_posting_enabled = ?')
      .run(externalPosting)
    if (free)
      sqlite
        .prepare(
          "UPDATE workspaces SET plan = 'free' WHERE id LIKE '%:artifact'",
        )
        .run()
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
        const externalPolicyRefusal =
          access === 'version' &&
          (externalPosting === 0 || free) &&
          viewer.home === 'other' &&
          viewer.verified &&
          viewer.kind === 'human' &&
          row.id.endsWith('1') &&
          allowed &&
          row.writable === 0
        if (!externalPolicyRefusal && Number(allowed) !== row.writable)
          mismatches.push(
            `${describeCase(row.id)}: sql=${row.writable} ts=${Number(allowed)}`,
          )
      }
    }
    expect(mismatches.slice(0, 20)).toEqual([])
    await db.destroy()
  },
  120_000,
)
