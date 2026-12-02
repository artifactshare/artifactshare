import { sql } from 'kysely'
import { createMigratedInMemoryDb } from './sqlite-fixture'

/**
 * A real database for a route whose services are mocked, plus the
 * `waitUntil` the route hands its deferred audit writes to. `records()` waits
 * for that work and reads back what landed in `security_audit_records`.
 */
export function securityAuditFixture() {
  const { db } = createMigratedInMemoryDb()
  const pending: Promise<unknown>[] = []
  return {
    db,
    ctx: {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise)
      },
    },
    async breakAuditTable() {
      await sql`DROP TABLE security_audit_records`.execute(db)
    },
    async settled() {
      await Promise.all(pending)
    },
    async records() {
      await Promise.all(pending)
      return db
        .selectFrom('security_audit_records')
        .select([
          'workspace_id',
          'actor_type',
          'actor_id',
          'client_type',
          'client_id',
          'subject_type',
          'subject_id',
          'action',
        ])
        .orderBy(sql`rowid`)
        .execute()
    },
  }
}
