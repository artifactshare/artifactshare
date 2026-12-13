import type { Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import { computeTextSha256Hex } from '~/lib/sha256'
import type { DB } from '~/types/db'

const CREATE_REQUEST_TTL_MS = 24 * 60 * 60 * 1000

type CreateRequestKind = DB['create_requests']['kind']

export type CreateRequest = {
  userId: string
  kind: CreateRequestKind
  keyHash: string
}

const RESOURCE_TABLES = {
  project: 'artifact_containers',
  token: 'api_tokens',
  bot: 'users',
} as const satisfies Record<CreateRequestKind, keyof DB>

export async function createRequestFor(
  userId: string,
  kind: CreateRequestKind,
  idempotencyKey: string | undefined,
): Promise<CreateRequest | null> {
  if (!idempotencyKey) return null
  return { userId, kind, keyHash: await computeTextSha256Hex(idempotencyKey) }
}

export async function createdResourceId(
  db: Kysely<DB>,
  request: CreateRequest,
  now: string = nowIso(),
): Promise<string | null> {
  const row = await db
    .selectFrom('create_requests')
    .select('resource_id')
    .where('user_id', '=', request.userId)
    .where('kind', '=', request.kind)
    .where('key_hash', '=', request.keyHash)
    .where('expires_at', '>', now)
    .executeTakeFirst()
  return row?.resource_id ?? null
}

export function createRequestQueries(
  db: Kysely<DB>,
  request: CreateRequest,
  {
    resourceId,
    replacing,
    now,
  }: { resourceId: string; replacing: string | null; now: string },
) {
  const expiresAt = new Date(
    Date.parse(now) + CREATE_REQUEST_TTL_MS,
  ).toISOString()
  return [
    db
      .deleteFrom('create_requests')
      .where('user_id', '=', request.userId)
      .where('kind', '=', request.kind)
      .where('key_hash', '=', request.keyHash)
      .where((eb) =>
        replacing === null
          ? eb('expires_at', '<=', now)
          : eb.or([
              eb('expires_at', '<=', now),
              eb('resource_id', '=', replacing),
            ]),
      ),
    db
      .insertInto('create_requests')
      .columns([
        'id',
        'user_id',
        'kind',
        'key_hash',
        'resource_id',
        'created_at',
        'expires_at',
      ])
      .expression((eb) =>
        eb
          .selectFrom(RESOURCE_TABLES[request.kind])
          .where('id', '=', resourceId)
          .select([
            eb.val(nanoid()).as('id'),
            eb.val(request.userId).as('user_id'),
            eb.val(request.kind).as('kind'),
            eb.val(request.keyHash).as('key_hash'),
            eb.val(resourceId).as('resource_id'),
            eb.val(now).as('created_at'),
            eb.val(expiresAt).as('expires_at'),
          ]),
      ),
  ]
}

export async function cleanupExpiredCreateRequests(
  db: Kysely<DB>,
  now: string = nowIso(),
): Promise<number> {
  const result = await db
    .deleteFrom('create_requests')
    .where('expires_at', '<=', now)
    .executeTakeFirst()
  return Number(result.numDeletedRows)
}
