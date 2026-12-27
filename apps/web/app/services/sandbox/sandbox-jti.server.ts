import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'

export async function consumeJti(
  db: Kysely<DB>,
  jti: string,
  expiresAt: string,
): Promise<boolean> {
  const inserted = await db
    .insertInto('sandbox_token_uses')
    .values({ jti, expires_at: expiresAt })
    .onConflict((oc) => oc.column('jti').doNothing())
    .returning('jti')
    .executeTakeFirst()

  return inserted !== undefined
}

const EXPIRED_TOKEN_RETENTION_MS = 86_400_000
const CLEANUP_BATCH = 1000

export async function cleanupExpiredSandboxTokenUses(
  db: Kysely<DB>,
  now: Date,
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - EXPIRED_TOKEN_RETENTION_MS,
  ).toISOString()
  let deleted = 0
  for (;;) {
    const result = await db
      .deleteFrom('sandbox_token_uses')
      .where('jti', 'in', (eb) =>
        eb
          .selectFrom('sandbox_token_uses')
          .select('jti')
          .where('expires_at', '<=', cutoff)
          .orderBy('expires_at')
          .limit(CLEANUP_BATCH),
      )
      .executeTakeFirst()
    const batch = Number(result.numDeletedRows)
    deleted += batch
    if (batch < CLEANUP_BATCH) return deleted
  }
}
