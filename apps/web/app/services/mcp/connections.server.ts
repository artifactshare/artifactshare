import { sql, type Kysely } from 'kysely'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { INSTALLED_APP_IDS } from '~/lib/installed-apps'
import type { McpAccess, McpConnection } from '~/lib/mcp-connection'
import type { DB } from '~/types/db'

export async function listMcpConnections(
  db: Kysely<DB>,
  userId: string,
): Promise<McpConnection[]> {
  const rows = await db
    .selectFrom('oauthConsent as consent')
    .innerJoin('oauthClient as client', 'client.clientId', 'consent.clientId')
    .leftJoin('mcp_read_only_connections as read_only', (join) =>
      join
        .onRef('read_only.user_id', '=', 'consent.userId')
        .onRef('read_only.client_id', '=', 'consent.clientId'),
    )
    .select((eb) => [
      'consent.clientId as clientId',
      'consent.createdAt as connectedAt',
      'client.name as name',
      'client.uri as uri',
      'read_only.client_id as readOnly',
      eb
        .selectFrom('oauthRefreshToken as token')
        .select((token) => token.fn.max('token.createdAt').as('at'))
        .whereRef('token.clientId', '=', 'consent.clientId')
        .whereRef('token.userId', '=', 'consent.userId')
        .as('lastUsedAt'),
    ])
    .where('consent.userId', '=', userId)
    .where('consent.clientId', 'not in', INSTALLED_APP_IDS)
    .orderBy(sql`coalesce(lastUsedAt, consent.createdAt)`, 'desc')
    .orderBy('consent.clientId')
    .execute()
  return rows.map(({ readOnly, name, uri, ...row }) => ({
    ...row,
    name: name?.trim() || hostOf(uri) || row.clientId,
    access: readOnly === null ? 'write' : 'read',
  }))
}

function hostOf(uri: string | null) {
  return uri && URL.canParse(uri) ? new URL(uri).host : null
}

export async function mcpAccess(
  db: Kysely<DB>,
  userId: string,
  clientId: string,
): Promise<McpAccess> {
  const readOnly = await db
    .selectFrom('mcp_read_only_connections')
    .select('client_id')
    .where('user_id', '=', userId)
    .where('client_id', '=', clientId)
    .executeTakeFirst()
  return readOnly ? 'read' : 'write'
}

export async function setMcpAccess(
  db: Kysely<DB>,
  userId: string,
  clientId: string,
  access: McpAccess,
): Promise<boolean> {
  const client = await db
    .selectFrom('oauthClient')
    .select('clientId')
    .where('clientId', '=', clientId)
    .executeTakeFirst()
  if (!client) return false
  if (access === 'write')
    await db
      .deleteFrom('mcp_read_only_connections')
      .where('user_id', '=', userId)
      .where('client_id', '=', clientId)
      .execute()
  else
    await db
      .insertInto('mcp_read_only_connections')
      .values({ user_id: userId, client_id: clientId, created_at: nowIso() })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  return true
}

export async function disconnectMcp(
  db: Kysely<DB>,
  userId: string,
  target: { clientId: string } | 'all',
): Promise<void> {
  const inTarget = (column: 'clientId' | 'client_id') =>
    target === 'all'
      ? sql<boolean>`${sql.ref(column)} NOT IN (${sql.join(INSTALLED_APP_IDS)})`
      : sql<boolean>`${sql.ref(column)} = ${target.clientId}`
  await runD1Batch(
    db,
    ...(['oauthConsent', 'oauthRefreshToken', 'oauthAccessToken'] as const).map(
      (table) =>
        db
          .deleteFrom(table)
          .where('userId', '=', userId)
          .where(inTarget('clientId')),
    ),
    db
      .deleteFrom('mcp_read_only_connections')
      .where('user_id', '=', userId)
      .where(inTarget('client_id')),
  )
}
