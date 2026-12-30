import type { Kysely } from 'kysely'
import { INSTALLED_APP_IDS } from '~/lib/installed-apps'
import type { SkillAiSetup } from '~/lib/skill-ai-setup'
import type { DB } from '~/types/db'

export async function skillAiSetup(
  db: Kysely<DB>,
  userId: string,
): Promise<SkillAiSetup> {
  const row = await db
    .selectFrom('users')
    .where('users.id', '=', userId)
    .select((eb) => [
      eb
        .exists(
          eb
            .selectFrom('skill_reads')
            .select('skill_reads.id')
            .where('skill_reads.user_id', '=', userId),
        )
        .as('has_read'),
      eb
        .or([
          eb.exists(
            eb
              .selectFrom('oauthConsent')
              .select('oauthConsent.id')
              .where('oauthConsent.userId', '=', userId)
              .where('oauthConsent.clientId', 'not in', INSTALLED_APP_IDS),
          ),
          eb.exists(
            eb
              .selectFrom('cli_family_authorities')
              .select('cli_family_authorities.family_id')
              .where('cli_family_authorities.user_id', '=', userId)
              .where('cli_family_authorities.status', '=', 'active'),
          ),
          eb.exists(
            eb
              .selectFrom('api_tokens')
              .select('api_tokens.id')
              .where('api_tokens.user_id', '=', userId)
              .where('api_tokens.revoked_at', 'is', null),
          ),
        ])
        .as('connected'),
    ])
    .executeTakeFirst()
  if (row?.has_read) return 'done'
  return row?.connected ? 'try' : 'connect'
}
