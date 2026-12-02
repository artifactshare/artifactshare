import type { Kysely } from 'kysely'
import { daysBefore } from '~/lib/bot-inventory'
import type { DB } from '~/types/db'

const TOUCH_INTERVAL_DAYS = 1

export function botUseIsStale(lastUsedAt: string | null, now: Date): boolean {
  return !lastUsedAt || lastUsedAt < daysBefore(now, TOUCH_INTERVAL_DAYS)
}

export async function recordBotUse(
  db: Kysely<DB>,
  botUserId: string,
  now: Date,
): Promise<void> {
  const at = now.toISOString()
  const staleBefore = daysBefore(now, TOUCH_INTERVAL_DAYS)
  await db
    .insertInto('bot_inventory')
    .values({ bot_user_id: botUserId, last_used_at: at })
    .onConflict((conflict) =>
      conflict
        .column('bot_user_id')
        .doUpdateSet({ last_used_at: at })
        .where((eb) =>
          eb.or([
            eb('bot_inventory.last_used_at', 'is', null),
            eb('bot_inventory.last_used_at', '<', staleBefore),
          ]),
        ),
    )
    .execute()
}
