import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { BridgePublishResult } from './bridge-publish-types.server'
import { prepareUpload } from '../upload/upload-quota.server'
import { type Kysely, sql, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import type {
  TrustedBridgeContext,
  BridgeIntent,
} from './bridge-request-validation.server'
import {
  type BoundBridgeRequest,
  resolveConversation,
} from './bridge-conversation-binding.server'
import { readLiveBridgeAuthority } from './bridge-authorities.server'
import { bridgeGrantAvailableSql } from './bridge-request-lease.server'
import { lowerEmail } from '~/lib/grant-emails.server'

export const PROJECT_NAME_ATTEMPTS = 3

export const VERSION_FILE_INSERT_CHUNK_SIZE = 8

export type BridgeAuthority = Extract<CliAuthority, { kind: 'bridge' }>

export type ExecuteBridgeRequestResult = BridgePublishResult

type PreparedBridgeFile = Extract<
  Awaited<ReturnType<typeof prepareUpload>>,
  { kind: 'ok' }
>

export type PreparedBridgeArtifact = Pick<
  PreparedBridgeFile,
  | 'versionId'
  | 'now'
  | 'sha256'
  | 'sizeBytes'
  | 'entrypointPath'
  | 'r2Key'
  | 'derivedTitle'
> & {
  artifactKind: 'html_page' | 'markdown_page' | 'static_site' | 'pdf' | 'video'
  fallbackToIndex?: number
  versionFiles?: Array<{
    id: string
    version_id: string
    path: string
    r2_key: string
    mime_type: string
    size_bytes: number
    sha256: string
    scan_flags: string | null
    created_at: string
  }>
}

export type BridgeTarget = {
  id: string
  name: string
  artifactKind: string
  visibility: 'private' | 'workspace' | 'project' | 'link'
  currentVersionId: string
  currentR2Key: string
  currentSizeBytes: number
  projectId: string
  projectName: string
}

export async function resolveBridgeTarget(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  binding: BoundBridgeRequest,
  artifactId: string,
): Promise<BridgeTarget | null> {
  let query = db
    .selectFrom('shareables as artifact')
    .innerJoin(
      'versions as version',
      'version.id',
      'artifact.current_version_id',
    )
    .innerJoin(
      'artifact_containers as project',
      'project.id',
      'artifact.container_id',
    )
    .select([
      'artifact.id',
      'artifact.name',
      'artifact.artifact_kind',
      'artifact.visibility',
      'artifact.current_version_id',
      'version.r2_key',
      'version.size_bytes',
      'project.id as project_id',
      'project.name as project_name',
    ])
    .where('artifact.id', '=', artifactId)
    .where('artifact.workspace_id', '=', authority.workspaceId)
    .where(
      'artifact.created_by_agent_profile_id',
      '=',
      authority.agentProfileId,
    )
    .where('project.archived_at', 'is', null)
    .where(
      sql<boolean>`EXISTS (
        SELECT 1 FROM bridge_operations operation
        WHERE operation.artifact_id = artifact.id
          AND operation.bridge_authority_id = ${authority.bridgeAuthorityId}
      )`,
    )
  if (binding.routingClass === 'channel') {
    if (!binding.mapping) return null
    query = query.where('artifact.container_id', '=', binding.mapping.projectId)
  } else {
    query = query
      .where('artifact.container_id', '=', binding.authority.fallbackProjectId)
      .where(
        sql<boolean>`EXISTS (
          SELECT 1 FROM bridge_dm_artifacts dm
          WHERE dm.artifact_id = artifact.id
            AND dm.bridge_authority_id = ${authority.bridgeAuthorityId}
            AND dm.requester_stable_id = ${context.requester.stableId}
        )`,
      )
  }
  const row = await query.executeTakeFirst()
  if (!row?.current_version_id) return null
  return {
    id: row.id,
    name: row.name,
    artifactKind: row.artifact_kind,
    visibility: row.visibility,
    currentVersionId: row.current_version_id,
    currentR2Key: row.r2_key,
    currentSizeBytes: row.size_bytes,
    projectId: row.project_id,
    projectName: row.project_name,
  }
}

export function bridgeTargetScopeSql(
  input: {
    authority: BridgeAuthority
    context: TrustedBridgeContext
    binding: BoundBridgeRequest
    target: BridgeTarget
  },
  artifactAlias = 'shareables',
) {
  const artifact = sql.ref(artifactAlias)
  if (input.binding.routingClass === 'dm') {
    return sql<boolean>`EXISTS (
      SELECT 1
      FROM bridge_authorities bridge
      JOIN users bot ON bot.id = bridge.bot_user_id
      JOIN artifact_containers fallback ON fallback.id = bridge.fallback_project_id
      JOIN bridge_dm_artifacts dm ON dm.bridge_authority_id = bridge.id
      WHERE bridge.id = ${input.authority.bridgeAuthorityId}
        AND bot.bot_stopped_at IS NULL
        AND fallback.id = ${input.binding.authority.fallbackProjectId}
        AND fallback.workspace_id = ${input.authority.workspaceId}
        AND fallback.kind = 'project'
        AND fallback.archived_at IS NULL
        AND dm.artifact_id = ${artifact}.id
        AND dm.requester_stable_id = ${input.context.requester.stableId}
        AND ${artifact}.container_id = fallback.id
        AND ${artifact}.created_by_agent_profile_id = ${input.authority.agentProfileId}
    )`
  }
  return sql<boolean>`EXISTS (
    SELECT 1
    FROM bridge_conversations mapping
    JOIN bridge_authorities bridge ON bridge.id = mapping.bridge_authority_id
    JOIN users bot ON bot.id = bridge.bot_user_id
    JOIN artifact_containers fallback ON fallback.id = bridge.fallback_project_id
    JOIN artifact_containers project ON project.id = mapping.project_id
    WHERE mapping.id = ${input.binding.mapping?.id ?? ''}
      AND mapping.bridge_authority_id = ${input.authority.bridgeAuthorityId}
      AND bot.bot_stopped_at IS NULL
      AND fallback.id = ${input.binding.authority.fallbackProjectId}
      AND fallback.workspace_id = ${input.authority.workspaceId}
      AND fallback.kind = 'project'
      AND fallback.archived_at IS NULL
      AND project.workspace_id = ${input.authority.workspaceId}
      AND project.kind = 'project'
      AND project.archived_at IS NULL
      AND ${artifact}.container_id = project.id
      AND ${artifact}.created_by_agent_profile_id = ${input.authority.agentProfileId}
      AND EXISTS (
        SELECT 1 FROM bridge_operations provenance
        WHERE provenance.artifact_id = ${artifact}.id
          AND provenance.bridge_authority_id = ${input.authority.bridgeAuthorityId}
      )
  )`
}

export function bridgeTargetVisibilitySql(
  input: {
    authority: BridgeAuthority
    intent: BridgeIntent
    binding: BoundBridgeRequest
  },
  artifactAlias = 'shareables',
) {
  const artifact = sql.ref(artifactAlias)
  if (input.binding.routingClass === 'dm') {
    return sql<'private' | 'workspace'>`CASE
      WHEN ${input.intent.requestedAudience} = 'workspace'
        AND ${artifact}.visibility = 'workspace'
        AND EXISTS (
          SELECT 1 FROM artifact_containers fallback
          WHERE fallback.id = ${input.binding.authority.fallbackProjectId}
            AND fallback.workspace_id = ${input.authority.workspaceId}
            AND fallback.kind = 'project'
            AND fallback.archived_at IS NULL
            AND fallback.base_visibility = 'workspace'
        )
      THEN 'workspace'
      ELSE 'private'
    END`
  }
  return sql<'private' | 'project'>`CASE
    WHEN ${input.intent.requestedAudience} = 'private'
      OR EXISTS (
        SELECT 1
        FROM bridge_conversations mapping
        JOIN artifact_containers project ON project.id = mapping.project_id
        WHERE mapping.id = ${input.binding.mapping?.id ?? ''}
          AND (
            mapping.privacy_ceiling = 'private'
            OR project.base_visibility = 'private'
          )
      )
    THEN 'private'
    ELSE 'project'
  END`
}

export async function resolveFinalDestination(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  binding: BoundBridgeRequest,
): Promise<
  | { kind: 'ok'; binding: BoundBridgeRequest }
  | {
      kind:
        | 'unsupported-authority'
        | 'fallback-invalid'
        | 'mapping-archived'
        | 'conversation-identity-conflict'
    }
> {
  const live = await readLiveBridgeAuthority(db, authority.bridgeAuthorityId)
  if (live.kind !== 'ok') return { kind: live.kind }
  if (binding.routingClass === 'dm') {
    return { kind: 'ok', binding: { ...binding, authority: live } }
  }
  const resolved = await resolveConversation(
    db,
    authority.bridgeAuthorityId,
    context.conversation.ids,
  )
  if (resolved.kind !== 'ok') return resolved
  if (resolved.mapping?.archived) return { kind: 'mapping-archived' }
  return {
    kind: 'ok',
    binding: { ...binding, authority: live, mapping: resolved.mapping },
  }
}

export function publicContextFresh(context: TrustedBridgeContext, now: Date) {
  const value = context.conversation.privacyCheckedAt
  if (!value) return false
  const checkedAt = Date.parse(value)
  const age = now.getTime() - checkedAt
  return Number.isFinite(checkedAt) && age <= 60_000 && age >= -5_000
}

export function bridgeGrantQuery(
  db: Kysely<DB>,
  input: {
    artifactId: string
    email: string
    grantedAt: string
    grantedBy: string
    lease?: {
      authorityId: string
      requestId: string
      generation: string
    }
  },
) {
  const normalizedEmail = input.email.toLowerCase()
  return db
    .insertInto('shareable_grants')
    .columns(['shareable_id', 'granted_email', 'granted_at', 'granted_by'])
    .expression((eb) => {
      let query = eb
        .selectFrom('shareables')
        .select([
          eb.val(input.artifactId).as('shareable_id'),
          eb.val(normalizedEmail).as('granted_email'),
          eb.val(input.grantedAt).as('granted_at'),
          eb.val(input.grantedBy).as('granted_by'),
        ])
        .where('id', '=', input.artifactId)
        .where(
          sql<boolean>`(
            shareables.visibility = 'private'
            OR (
              shareables.visibility = 'project'
              AND EXISTS (
                SELECT 1 FROM artifact_containers project
                WHERE project.id = shareables.container_id
                  AND project.base_visibility = 'private'
              )
            )
          )`,
        )
        .where(bridgeGrantAvailableSql(input.artifactId, normalizedEmail))
        .where(
          sql<boolean>`NOT EXISTS (
            SELECT 1 FROM shareable_grants existing
            WHERE existing.shareable_id = ${input.artifactId}
              AND ${lowerEmail('existing.granted_email')} = ${normalizedEmail}
          )`,
        )
      if (input.lease) query = query.where(bridgeLeaseActiveSql(input.lease))
      return query
    })
    .onConflict((conflict) => conflict.doNothing())
}

export function bridgeGrantAvailableForVisibilitySql<T extends string>(
  visibility: RawBuilder<T>,
  artifactId: string,
  email: string,
) {
  return sql<boolean>`(
    ${visibility} <> 'private'
    OR ${bridgeGrantAvailableSql(artifactId, email)}
  )`
}

export function bridgeLeaseActiveSql(input: {
  authorityId: string
  requestId: string
  generation: string
}) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM bridge_requests active_request
    WHERE active_request.bridge_authority_id = ${input.authorityId}
      AND active_request.request_id = ${input.requestId}
      AND active_request.status = 'leased'
      AND active_request.lease_generation = ${input.generation}
  )`
}

export async function bridgeGrantLimitReached(
  db: Kysely<DB>,
  artifactId: string,
  email: string,
) {
  const normalizedEmail = email.toLowerCase()
  const row = await db
    .selectFrom('shareable_grants')
    .select(({ fn }) => [
      fn.countAll<number>().as('count'),
      fn
        .max<number>(
          sql<number>`CASE WHEN ${lowerEmail('granted_email')} = ${normalizedEmail} THEN 1 ELSE 0 END`,
        )
        .as('has_requester'),
    ])
    .where('shareable_id', '=', artifactId)
    .executeTakeFirst()
  return Number(row?.count ?? 0) >= 50 && Number(row?.has_requester ?? 0) === 0
}
