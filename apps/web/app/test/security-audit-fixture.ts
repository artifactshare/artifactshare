import { sql } from 'kysely'
import { createMigratedInMemoryDb } from './sqlite-fixture'

/**
 * A real database for a route whose services are mocked, plus the
 * `waitUntil` the route hands its deferred audit writes to. `records()` waits
 * for that work and reads back the security records that landed in `activities`.
 */
export function securityAuditFixture() {
  const { db, sqlite } = createMigratedInMemoryDb()
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO workspaces (id, name, plan, created_at) VALUES ('ws1', 'ws1', 'team', '2026-01-01T00:00:00.000Z')",
    )
    .run()
  const pending: Promise<unknown>[] = []
  return {
    db,
    ctx: {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise)
      },
    },
    async breakAuditTable() {
      await sql`DROP TABLE activities`.execute(db)
    },
    async settled() {
      await Promise.all(pending)
    },
    async records() {
      await Promise.all(pending)
      return db
        .selectFrom('activities')
        .select([
          'workspace_id',
          'actor_user_id',
          'client_type',
          'client_id',
          'subject_type',
          'subject_id',
          'type',
        ])
        .where('client_type', 'is not', null)
        .orderBy(sql`rowid`)
        .execute()
    },
  }
}
