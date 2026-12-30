import { sql, type Kysely } from 'kysely'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import {
  INSTALLED_APP_IDS,
  installedApp,
  type AppSignIn,
} from '~/lib/installed-apps'
import type { DB } from '~/types/db'

const TOKEN_TABLES = ['oauthRefreshToken', 'oauthAccessToken'] as const

export async function listAppSignIns(
  db: Kysely<DB>,
  userId: string,
): Promise<AppSignIn[]> {
  const rows = await db
    .selectFrom('oauthRefreshToken as token')
    .leftJoin(
      'app_installations as installation',
      'installation.id',
      'token.authorizationCodeId',
    )
    .select((eb) => [
      sql<string>`token.authorizationCodeId`.as('id'),
      'token.clientId as clientId',
      'installation.name as deviceName',
      eb.fn.min('token.createdAt').as('signedInAt'),
      eb.fn.max('token.createdAt').as('lastUsedAt'),
    ])
    .where('token.userId', '=', userId)
    .where('token.clientId', 'in', INSTALLED_APP_IDS)
    .where('token.authorizationCodeId', 'is not', null)
    .groupBy([
      'token.authorizationCodeId',
      'token.clientId',
      'installation.name',
    ])
    .having(
      sql<boolean>`max(token.revoked IS NULL AND token.expiresAt > ${nowIso()}) = 1`,
    )
    .orderBy('lastUsedAt', 'desc')
    .orderBy('id')
    .execute()
  return rows.map(({ clientId, ...row }) => ({
    ...row,
    appName: installedApp(clientId)?.name ?? clientId,
  }))
}

export async function endAppSignIn(
  db: Kysely<DB>,
  userId: string,
  target: { id: string } | 'all',
): Promise<void> {
  const isTarget = (column: 'authorizationCodeId' | 'id') =>
    target === 'all'
      ? sql<boolean>`true`
      : sql<boolean>`${sql.ref(column)} = ${target.id}`
  await runD1Batch(
    db,
    ...TOKEN_TABLES.map((table) =>
      db
        .deleteFrom(table)
        .where('userId', '=', userId)
        .where('clientId', 'in', INSTALLED_APP_IDS)
        .where(isTarget('authorizationCodeId')),
    ),
    db
      .deleteFrom('app_installations')
      .where('user_id', '=', userId)
      .where(isTarget('id')),
    db
      .deleteFrom('oauthConsent')
      .where('userId', '=', userId)
      .where('clientId', 'in', INSTALLED_APP_IDS)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('oauthRefreshToken as token')
              .select('token.id')
              .whereRef('token.userId', '=', 'oauthConsent.userId')
              .whereRef('token.clientId', '=', 'oauthConsent.clientId')
              .where('token.revoked', 'is', null)
              .where('token.expiresAt', '>', nowIso()),
          ),
        ),
      ),
  )
}
