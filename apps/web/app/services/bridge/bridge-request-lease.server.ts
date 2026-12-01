import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import { displayTitle } from '~/lib/display-title'
import type { BridgeRequestSuccess } from './bridge-publish-types.server'
import { lowerEmail } from '~/lib/grant-emails.server'

const REQUEST_LEASE_MS = 60_000

type BridgeRequestKey = { authorityId: string; requestId: string }

export async function acquireRequestLease(
  db: Kysely<DB>,
  {
    authorityId,
    requestId,
    digest,
    now,
  }: BridgeRequestKey & { digest: string; now: Date },
): Promise<
  | { kind: 'acquired'; generation: string }
  | { kind: 'completed' }
  | { kind: 'idempotency-in-progress' }
  | { kind: 'idempotency-mismatch' }
> {
  const current = await db
    .selectFrom('bridge_requests')
    .select(['stable_digest', 'status', 'lease_expires_at'])
    .where('bridge_authority_id', '=', authorityId)
    .where('request_id', '=', requestId)
    .executeTakeFirst()
  if (!current) return { kind: 'idempotency-mismatch' }
  if (current.stable_digest !== null && current.stable_digest !== digest) {
    return { kind: 'idempotency-mismatch' }
  }
  if (current.status === 'completed') return { kind: 'completed' }
  if (
    current.status === 'leased' &&
    current.lease_expires_at !== null &&
    current.lease_expires_at > now.toISOString()
  ) {
    return { kind: 'idempotency-in-progress' }
  }
  const generation = nanoid()
  const expiresAt = new Date(now.getTime() + REQUEST_LEASE_MS).toISOString()
  const updated = await db
    .updateTable('bridge_requests')
    .set({
      stable_digest: digest,
      status: 'leased',
      lease_generation: generation,
      lease_expires_at: expiresAt,
      updated_at: now.toISOString(),
    })
    .where('bridge_authority_id', '=', authorityId)
    .where('request_id', '=', requestId)
    .where((eb) =>
      eb.or([
        eb('status', '=', 'binding'),
        eb.and([
          eb('status', '=', 'leased'),
          eb('lease_expires_at', '<=', now.toISOString()),
        ]),
      ]),
    )
    .executeTakeFirst()
  if (Number(updated.numUpdatedRows ?? 0n) === 1) {
    return { kind: 'acquired', generation }
  }
  const raced = await db
    .selectFrom('bridge_requests')
    .select(['stable_digest', 'status'])
    .where('bridge_authority_id', '=', authorityId)
    .where('request_id', '=', requestId)
    .executeTakeFirst()
  if (raced?.stable_digest !== digest) return { kind: 'idempotency-mismatch' }
  return raced?.status === 'completed'
    ? { kind: 'completed' }
    : { kind: 'idempotency-in-progress' }
}

export async function releaseRequestLease(
  db: Kysely<DB>,
  {
    authorityId,
    requestId,
    generation,
  }: BridgeRequestKey & { generation: string },
) {
  await db
    .updateTable('bridge_requests')
    .set({
      stable_digest: null,
      status: 'binding',
      lease_generation: null,
      lease_expires_at: null,
      updated_at: nowIso(),
    })
    .where('bridge_authority_id', '=', authorityId)
    .where('request_id', '=', requestId)
    .where('status', '=', 'leased')
    .where('lease_generation', '=', generation)
    .execute()
}

export async function readBridgeResult(
  db: Kysely<DB>,
  {
    authorityId,
    requestId,
    requesterEmail,
    origin,
    replayed,
  }: BridgeRequestKey & {
    requesterEmail: string
    origin: string
    replayed: boolean
  },
): Promise<{ kind: 'ok'; result: BridgeRequestSuccess } | null> {
  const row = await db
    .selectFrom('bridge_requests as request')
    .innerJoin(
      'shareables as artifact',
      'artifact.id',
      'request.result_artifact_id',
    )
    .innerJoin(
      'artifact_containers as project',
      'project.id',
      'artifact.container_id',
    )
    .innerJoin(
      'bridge_authorities as authority',
      'authority.id',
      'request.bridge_authority_id',
    )
    .innerJoin('users as bot', 'bot.id', 'authority.bot_user_id')
    .select([
      'request.result_version_id',
      'request.mapping_created',
      'request.project_created',
      'artifact.id as artifact_id',
      'artifact.name as artifact_name',
      'artifact.derived_title',
      'artifact.title_override',
      'artifact.visibility',
      'project.id as project_id',
      'project.name as project_name',
      'project.base_visibility',
    ])
    .where('request.bridge_authority_id', '=', authorityId)
    .where('request.request_id', '=', requestId)
    .where('request.status', '=', 'completed')
    .where('bot.bot_stopped_at', 'is', null)
    .where('project.archived_at', 'is', null)
    .where(
      sql<boolean>`(
        (
          request.routing_class = 'channel'
          AND EXISTS (
            SELECT 1
            FROM bridge_conversations mapping
            WHERE mapping.id = request.mapping_id
              AND mapping.bridge_authority_id = request.bridge_authority_id
              AND mapping.project_id = artifact.container_id
          )
        )
        OR (
          request.routing_class = 'dm'
          AND artifact.container_id = authority.fallback_project_id
          AND artifact.created_by_agent_profile_id = authority.agent_profile_id
          AND EXISTS (
            SELECT 1
            FROM bridge_dm_artifacts dm
            WHERE dm.artifact_id = artifact.id
              AND dm.bridge_authority_id = request.bridge_authority_id
              AND dm.requester_stable_id = request.requester_stable_id
          )
        )
      )`,
    )
    .where(
      sql<boolean>`(request.result_version_id IS NOT NULL OR EXISTS (
        SELECT 1
        FROM bridge_operations provenance
        WHERE provenance.bridge_authority_id = request.bridge_authority_id
          AND provenance.request_id = request.request_id
          AND provenance.artifact_id = artifact.id
      ))`,
    )
    .executeTakeFirst()
  if (!row) return null
  const visibility =
    row.visibility === 'private' ||
    (row.visibility === 'project' && row.base_visibility === 'private')
      ? ('private' as const)
      : ('workspace' as const)
  if (visibility === 'private') {
    const granted = await ensureReplayGrant(
      db,
      row.artifact_id,
      requesterEmail,
      authorityId,
    )
    if (!granted) return null
  }
  const cleanOrigin = origin.replace(/\/$/, '')
  return {
    kind: 'ok',
    result: {
      artifact: {
        id: row.artifact_id,
        url: `${cleanOrigin}/a/${row.artifact_id}`,
        title: truncateBridgeTitle(
          displayTitle({
            titleOverride: row.title_override,
            derivedTitle: row.derived_title,
            name: row.artifact_name,
          }),
        ),
      },
      project: { id: row.project_id, name: row.project_name },
      visibility,
      versionId: row.result_version_id,
      replayed,
      mappingCreated: row.mapping_created === 1,
      projectCreated: row.project_created === 1,
    },
  }
}

export function bridgeGrantAvailableSql(artifactId: string, email: string) {
  const normalizedEmail = email.toLowerCase()
  return sql<boolean>`(
    EXISTS (
      SELECT 1 FROM shareable_grants existing
      WHERE existing.shareable_id = ${artifactId}
        AND ${lowerEmail('existing.granted_email')} = ${normalizedEmail}
    )
    OR (
      SELECT COUNT(*) FROM shareable_grants
      WHERE shareable_id = ${artifactId}
    ) < 50
  )`
}

async function ensureReplayGrant(
  db: Kysely<DB>,
  artifactId: string,
  email: string,
  authorityId: string,
): Promise<boolean> {
  const normalizedEmail = email.toLowerCase()
  const authority = await db
    .selectFrom('bridge_authorities')
    .select('bot_user_id')
    .where('id', '=', authorityId)
    .executeTakeFirst()
  if (!authority) return false
  try {
    await db
      .insertInto('shareable_grants')
      .columns(['shareable_id', 'granted_email', 'granted_at', 'granted_by'])
      .expression((eb) =>
        eb
          .selectFrom('shareables')
          .select([
            eb.val(artifactId).as('shareable_id'),
            eb.val(normalizedEmail).as('granted_email'),
            eb.val(nowIso()).as('granted_at'),
            eb.val(authority.bot_user_id).as('granted_by'),
          ])
          .where('id', '=', artifactId)
          .where(bridgeGrantAvailableSql(artifactId, normalizedEmail))
          .where(
            sql<boolean>`NOT EXISTS (
              SELECT 1 FROM shareable_grants existing
              WHERE existing.shareable_id = ${artifactId}
                AND ${lowerEmail('existing.granted_email')} = ${normalizedEmail}
            )`,
          ),
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  } catch {
    return false
  }
  const granted = await db
    .selectFrom('shareable_grants')
    .select('shareable_id')
    .where('shareable_id', '=', artifactId)
    .where(lowerEmail('granted_email'), '=', normalizedEmail)
    .executeTakeFirst()
  return Boolean(granted)
}

function truncateBridgeTitle(value: string): string {
  if (value.length <= 200) return value
  const end =
    value.charCodeAt(199) >= 0xd800 && value.charCodeAt(199) <= 0xdbff
      ? 199
      : 200
  return value.slice(0, end)
}
