import { type Compilable, type Kysely, sql } from 'kysely'
import { type AuditSource, currentAuditSource } from '~/lib/audit-source.server'
import { d1DatabaseFor } from '~/lib/d1-database-registry.server'
import type { DB } from '~/types/db'

export async function runD1Batch(
  db: Kysely<DB>,
  ...queries: Compilable<unknown>[]
): Promise<void> {
  await runD1BatchWithResults(db, ...queries)
}

type BatchQuery = Compilable<unknown> & { execute(): Promise<unknown> }

function auditContextQueries(
  db: Kysely<DB>,
  { actorUserId, via, client }: AuditSource,
) {
  const statement = (query: ReturnType<typeof sql>): BatchQuery => ({
    compile: () => query.compile(db),
    execute: () => query.execute(db),
  })
  return {
    open: statement(sql`
      INSERT OR REPLACE INTO audit_context
        (id, actor_user_id, via, client_type, client_id)
      VALUES
        (1, ${actorUserId}, ${via}, ${client?.type ?? null}, ${client?.id ?? null})
    `),
    close: statement(sql`DELETE FROM audit_context`),
  }
}

// invariant: the audit triggers read who is acting from audit_context, and the
// row exists only inside the batch that wrote it
// (test: apps/web/app/services/audit/audit-recording.server.test.ts).
export async function runD1BatchWithResults(
  db: Kysely<DB>,
  ...queries: Compilable<unknown>[]
): Promise<unknown[]> {
  const source = currentAuditSource()
  if (!source) return await runStatements(db, queries)
  const { open, close } = auditContextQueries(db, source)
  return (await runStatements(db, [open, ...queries, close])).slice(1, -1)
}

async function runStatements(
  db: Kysely<DB>,
  queries: Compilable<unknown>[],
): Promise<unknown[]> {
  const database = d1DatabaseFor(db)
  if (!database) {
    const results: unknown[] = []
    for (const query of queries) {
      results.push(await (query as BatchQuery).execute())
    }
    return results
  }
  const stmts = queries.map((query) => {
    const compiled = query.compile()
    return database.prepare(compiled.sql).bind(...compiled.parameters)
  })
  return await database.batch(stmts)
}

// D1 wraps SELECT rows, while the in-process database returns them directly.
export function batchRows<T>(result: unknown): T[] {
  return (
    Array.isArray(result) ? result : (result as { results: T[] }).results
  ) as T[]
}
