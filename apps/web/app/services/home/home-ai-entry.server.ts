import { sql, type Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { visibleFiles } from '~/modules/access'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import { INSTALLED_APP_IDS } from '~/lib/installed-apps'
import { inHomeAiEntryHoldout, type HomeAiEntry } from '~/lib/home-ai-entry'

const ARRIVED_FOR_MS = 24 * 60 * 60 * 1000
const WAITING_FOR_MS = 14 * 24 * 60 * 60 * 1000

const SAME_POST_MS = 60 * 1000

const minTime = (values: (string | null | undefined)[]) =>
  values
    .filter((at): at is string => typeof at === 'string')
    .map((at) => Date.parse(at))
    .reduce((earliest, at) => Math.min(earliest, at), Number.POSITIVE_INFINITY)

const maxTime = (values: (string | null | undefined)[]) =>
  values
    .filter((at): at is string => typeof at === 'string')
    .map((at) => Date.parse(at))
    .reduce((latest, at) => Math.max(latest, at), Number.NEGATIVE_INFINITY)

const appClients = (db: Kysely<DB>, userId: string) =>
  db
    .selectFrom('publisher_clients')
    .select('publisher_clients.id')
    .where('publisher_clients.user_id', '=', userId)
    .where('publisher_clients.app_id', 'is not', null)

export async function homeAiEntry(
  db: Kysely<DB>,
  userId: string,
  now: Date,
): Promise<HomeAiEntry> {
  if (inHomeAiEntryHoldout(userId)) return { kind: 'holdout' }
  const owned = () =>
    visibleFiles(
      db,
      { kind: 'owned', viewerUserId: userId },
      now.toISOString(),
    ).where((eb) =>
      eb.or([
        eb('shareables.created_by_publisher_client_id', 'is', null),
        eb(
          'shareables.created_by_publisher_client_id',
          'not in',
          appClients(db, userId),
        ),
      ]),
    )
  const [recorded, legacy, user] = await Promise.all([
    owned()
      .where('shareables.created_via', 'in', ['cli', 'mcp'])
      .select([
        'shareables.id',
        'shareables.created_at',
        displayTitleSql('shareables').as('title'),
      ])
      .orderBy('shareables.created_at', 'asc')
      .orderBy('shareables.id', 'asc')
      .limit(1)
      .executeTakeFirst(),
    owned()
      .where('shareables.created_via', 'is', null)
      .where((eb) =>
        eb.or([
          eb('shareables.created_by_publisher_client_id', 'is not', null),
          eb('shareables.created_by_agent_profile_id', 'is not', null),
        ]),
      )
      .select('shareables.created_at')
      .orderBy('shareables.created_at', 'asc')
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom('users')
      .where('users.id', '=', userId)
      .select((eb) => [
        eb
          .selectFrom('mcp_artifact_posts')
          .select((post) =>
            post.fn.min('mcp_artifact_posts.created_at').as('at'),
          )
          .where('mcp_artifact_posts.user_id', '=', userId)
          .as('mcp_posted_at'),
        eb
          .selectFrom('first_post_analytics')
          .select('first_post_analytics.first_posted_at')
          .where('first_post_analytics.user_id', '=', userId)
          .where('first_post_analytics.channel', 'in', ['cli', 'mcp'])
          .as('ai_first_post_at'),
        eb
          .selectFrom('cli_family_authorities')
          .select((cli) =>
            cli.fn.max('cli_family_authorities.approved_at').as('at'),
          )
          .where('cli_family_authorities.user_id', '=', userId)
          .where('cli_family_authorities.status', '=', 'active')
          .where((family) =>
            family.or([
              family('publisher_client_id', 'is', null),
              family('publisher_client_id', 'not in', appClients(db, userId)),
            ]),
          )
          .as('cli_connected_at'),
        eb
          .selectFrom('cli_family_authorities')
          .select((cli) =>
            cli.fn.min('cli_family_authorities.approved_at').as('at'),
          )
          .where('cli_family_authorities.user_id', '=', userId)
          .where((family) =>
            family.or([
              family('publisher_client_id', 'is', null),
              family('publisher_client_id', 'not in', appClients(db, userId)),
            ]),
          )
          .as('cli_first_connected_at'),
        eb
          .selectFrom('oauthConsent')
          .select(
            sql<
              string | null
            >`max(coalesce(oauthConsent.updatedAt, oauthConsent.createdAt))`.as(
              'at',
            ),
          )
          .where('oauthConsent.userId', '=', userId)
          .where('oauthConsent.clientId', 'not in', INSTALLED_APP_IDS)
          .as('mcp_connected_at'),
        eb
          .selectFrom('oauthConsent')
          .select(sql<string | null>`min(oauthConsent.createdAt)`.as('at'))
          .where('oauthConsent.userId', '=', userId)
          .where('oauthConsent.clientId', 'not in', INSTALLED_APP_IDS)
          .as('mcp_first_connected_at'),
        eb
          .selectFrom('api_tokens')
          .select((token) => token.fn.min('api_tokens.created_at').as('at'))
          .where('api_tokens.user_id', '=', userId)
          .as('token_first_connected_at'),
      ])
      .executeTakeFirst(),
  ])

  const earlierAiUseAt = minTime([
    legacy?.created_at,
    user?.mcp_posted_at,
    user?.ai_first_post_at,
  ])
  if (recorded) {
    const recordedAt = Date.parse(recorded.created_at)
    const firstConnectedAt = minTime([
      user?.cli_first_connected_at,
      user?.mcp_first_connected_at,
      user?.token_first_connected_at,
    ])
    const isFirstAiUse =
      earlierAiUseAt >= recordedAt - SAME_POST_MS &&
      firstConnectedAt >= recordedAt - WAITING_FOR_MS
    return isFirstAiUse && now.getTime() - recordedAt < ARRIVED_FOR_MS
      ? { kind: 'arrived', file: { id: recorded.id, title: recorded.title } }
      : { kind: 'done' }
  }
  if (earlierAiUseAt !== Number.POSITIVE_INFINITY) return { kind: 'done' }
  const connectedAt = maxTime([user?.cli_connected_at, user?.mcp_connected_at])
  if (connectedAt === Number.NEGATIVE_INFINITY) return { kind: 'connect' }
  return now.getTime() - connectedAt < WAITING_FOR_MS
    ? { kind: 'waiting' }
    : { kind: 'done' }
}
