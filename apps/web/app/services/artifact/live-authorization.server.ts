import { type Kysely, sql } from 'kysely'
import { userCanOpenShareableSql } from '~/modules/access'
import type { DB } from '~/types/db'

export async function loadLiveAuthorizations(
  db: Kysely<DB>,
  input: { shareableId: string; sessionIds: string[]; now: number },
): Promise<Map<string, number>> {
  const now = new Date(input.now).toISOString()
  const { rows } = await sql<{ id: string; expires_at: string }>`
    SELECT sessions.id, sessions.expires_at
    FROM json_each(${JSON.stringify(input.sessionIds)}) AS watching
    CROSS JOIN sessions ON sessions.id = watching.value
    WHERE sessions.expires_at > ${now}
      AND ${userCanOpenShareableSql({
        shareableId: input.shareableId,
        userId: sql.ref('sessions.user_id'),
        now,
      })}
  `.execute(db)
  return new Map(rows.map((row) => [row.id, Date.parse(row.expires_at)]))
}
