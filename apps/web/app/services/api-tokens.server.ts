import type { Kysely } from 'kysely'
import { encodeBase64Url } from '~/lib/base64url'
import { apiTokenExpiresAt } from '~/lib/api-token-expiry'
import { isoMsAgo, nowIso } from '~/lib/datetime'
import { computeTextSha256Hex } from '~/lib/sha256'
import type { DB } from '~/types/db'
import { nanoid } from 'nanoid'
import { runD1Batch } from '~/lib/d1-batch.server'
import {
  createdResourceId,
  createRequestFor,
  createRequestQueries,
  type CreateRequest,
} from '~/services/create-requests.server'

const TOKEN_PREFIX = 'ast_'
const TOKEN_RANDOM_BYTES = 32
const LAST_USED_TOUCH_INTERVAL_MS = 60 * 60 * 1000

export type ApiTokenListItem = {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
}

export type CreateApiTokenResult = {
  id: string
  name: string
  createdAt: string
  token: string
}

function generateApiToken(): string {
  const bytes = new Uint8Array(TOKEN_RANDOM_BYTES)
  crypto.getRandomValues(bytes)
  return TOKEN_PREFIX + encodeBase64Url(bytes)
}

export function isApiToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX)
}

function hashApiToken(token: string): Promise<string> {
  return computeTextSha256Hex(token)
}

export type CreateApiTokenOutcome =
  | ({ kind: 'created' } & CreateApiTokenResult)
  | { kind: 'already-created'; id: string; name: string }

export function createApiToken(
  db: Kysely<DB>,
  userId: string,
  name: string,
): Promise<CreateApiTokenResult> {
  return insertApiToken(db, userId, name, null)
}

export async function createApiTokenOnce(
  db: Kysely<DB>,
  userId: string,
  name: string,
  idempotencyKey: string | undefined,
): Promise<CreateApiTokenOutcome> {
  const request = await createRequestFor(userId, 'token', idempotencyKey)
  const earlier = request && (await createdResourceId(db, request))
  const replay = earlier && (await liveApiToken(db, userId, earlier))
  if (replay) return replay
  try {
    const created = await insertApiToken(
      db,
      userId,
      name,
      request && { request, replacing: earlier },
    )
    return { kind: 'created', ...created }
  } catch (error) {
    const replayed = request && (await createdResourceId(db, request))
    const token = replayed && (await liveApiToken(db, userId, replayed))
    if (token) return token
    throw error
  }
}

async function insertApiToken(
  db: Kysely<DB>,
  userId: string,
  name: string,
  once: { request: CreateRequest; replacing: string | null } | null,
): Promise<CreateApiTokenResult> {
  const token = generateApiToken()
  const tokenHash = await hashApiToken(token)
  const id = nanoid()
  const createdAt = nowIso()

  await runD1Batch(
    db,
    db.insertInto('api_tokens').values({
      id,
      user_id: userId,
      name,
      token_hash: tokenHash,
      created_at: createdAt,
      last_used_at: null,
      revoked_at: null,
    }),
    ...(once
      ? createRequestQueries(db, once.request, {
          resourceId: id,
          replacing: once.replacing,
          now: createdAt,
        })
      : []),
  )

  return { id, name, createdAt, token }
}

async function liveApiToken(db: Kysely<DB>, userId: string, tokenId: string) {
  const row = await db
    .selectFrom('api_tokens')
    .select(['id', 'name'])
    .where('id', '=', tokenId)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst()
  return row ? { kind: 'already-created' as const, ...row } : null
}

export async function listApiTokens(
  db: Kysely<DB>,
  userId: string,
): Promise<ApiTokenListItem[]> {
  const rows = await db
    .selectFrom('api_tokens')
    .select(['id', 'name', 'created_at', 'last_used_at', 'unused_notice_at'])
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .orderBy('created_at', 'desc')
    .execute()

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: apiTokenExpiresAt({
      lastUsedAt: row.last_used_at,
      unusedNoticeAt: row.unused_notice_at,
    }),
  }))
}

export async function revokeApiToken(
  db: Kysely<DB>,
  userId: string,
  tokenId: string,
): Promise<boolean> {
  const result = await db
    .updateTable('api_tokens')
    .set({ revoked_at: nowIso() })
    .where('id', '=', tokenId)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst()

  return Number(result.numUpdatedRows) > 0
}

export type ApiTokenUser = {
  id: string
  email: string
  email_verified: number
  name: string | null
  image: string | null
  workspace_id: string
  locale: string | null
  tokenHash: string
}

export async function findUserByApiToken(
  db: Kysely<DB>,
  token: string,
): Promise<ApiTokenUser | null> {
  const tokenHash = await hashApiToken(token)
  const row = await db
    .selectFrom('api_tokens')
    .innerJoin('users', 'users.id', 'api_tokens.user_id')
    .select([
      'users.id',
      'users.email',
      'users.email_verified',
      'users.name',
      'users.image',
      'users.workspace_id',
      'users.locale',
    ])
    .where('api_tokens.token_hash', '=', tokenHash)
    .where('api_tokens.revoked_at', 'is', null)
    .executeTakeFirst()

  if (!row) return null
  return { ...row, tokenHash }
}

export async function touchApiTokenLastUsedByHash(
  db: Kysely<DB>,
  tokenHash: string,
): Promise<void> {
  const touchBefore = isoMsAgo(LAST_USED_TOUCH_INTERVAL_MS)

  await db
    .updateTable('api_tokens')
    .set({ last_used_at: nowIso() })
    .where('token_hash', '=', tokenHash)
    .where('revoked_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('last_used_at', 'is', null),
        eb('last_used_at', '<', touchBefore),
      ]),
    )
    .execute()
}

export async function findApiTokenIdentity(db: Kysely<DB>, token: string) {
  return db
    .selectFrom('api_tokens')
    .innerJoin('users', 'users.id', 'api_tokens.user_id')
    .select(['api_tokens.id as tokenId', 'users.id as userId', 'users.kind'])
    .where('api_tokens.token_hash', '=', await hashApiToken(token))
    .where('api_tokens.revoked_at', 'is', null)
    .executeTakeFirst()
}
