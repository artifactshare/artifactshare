import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { type Kysely, type Compilable, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  type BridgeAuthority,
  type ExecuteBridgeRequestResult,
  PROJECT_NAME_ATTEMPTS,
  resolveFinalDestination,
  publicContextFresh,
  type PreparedBridgeArtifact,
  bridgeGrantQuery,
  VERSION_FILE_INSERT_CHUNK_SIZE,
} from './bridge-publish-support.server'
import type {
  TrustedBridgeContext,
  BridgeIntent,
} from './bridge-request-validation.server'
import {
  type BoundBridgeRequest,
  resolveConversation,
  conversationProjectName,
  activeProjectCountAtLimit,
  deleteEmptyProject,
} from './bridge-conversation-binding.server'
import type {
  VerifiedBridgeFile,
  BridgeRequestSuccess,
} from './bridge-publish-types.server'
import {
  generateUniqueShareableId,
  notifyArtifactVersionChanged,
} from '../shareable/shareables.server'
import {
  prepareUpload,
  reserveQuota,
  releaseQuota,
} from '../upload/upload-quota.server'
import { putArtifact, deleteArtifact } from '../storage.server'
import { env } from 'cloudflare:workers'
import { scheduleWorkspaceSearch } from '../search-index/schedule.server'
import { readBridgeResult } from './bridge-request-lease.server'
import { nanoid } from 'nanoid'
import { projectLimitForPlan } from '~/lib/billing-plan.server'
import { chunkArray } from '~/lib/chunk-array'
import { artifactCreatedEventQuery } from '../events.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import { projectPlacementSql } from '~/modules/access'

export async function publishBridgeFile(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  intent: BridgeIntent,
  initialBinding: BoundBridgeRequest,
  leaseGeneration: string,
  file: VerifiedBridgeFile,
  origin: string,
): Promise<ExecuteBridgeRequestResult> {
  const generated = await generateUniqueShareableId(db)
  if (generated.kind !== 'ok') return { kind: 'upload-failed' }
  const shareableId = generated.id
  const prepared = await prepareUpload(
    db,
    authority.workspaceId,
    shareableId,
    file.file,
    { name: file.path, type: file.mediaType },
  )
  if (prepared.kind !== 'ok') {
    if (prepared.kind === 'too-large') return { kind: 'payload-too-large' }
    return prepared.kind === 'quota-exceeded'
      ? { kind: 'upload-failed' }
      : { kind: 'invalid-context' }
  }
  const reserved = await reserveQuota(
    db,
    authority.workspaceId,
    prepared.sizeBytes,
    prepared.now,
  )
  if (reserved !== 'ok') return { kind: 'upload-failed' }
  try {
    await putArtifact(env.BUCKET, prepared.r2Key, prepared.body, {
      contentType: prepared.contentType,
    })
  } catch {
    await releaseQuota(
      db,
      authority.workspaceId,
      prepared.sizeBytes,
      prepared.now,
    )
    return { kind: 'upload-failed' }
  }

  let lastFailure: ExecuteBridgeRequestResult = { kind: 'upload-failed' }
  let replay: { kind: 'ok'; result: BridgeRequestSuccess } | null = null
  let retained = false
  try {
    let binding = initialBinding
    for (let attempt = 0; attempt < PROJECT_NAME_ATTEMPTS; attempt += 1) {
      const final = await resolveFinalDestination(
        db,
        authority,
        context,
        binding,
      )
      if (final.kind !== 'ok') {
        lastFailure = final
        break
      }
      binding = final.binding
      if (
        context.conversation.kind === 'public_channel' &&
        !publicContextFresh(context, new Date())
      ) {
        lastFailure = { kind: 'stale-context' }
        break
      }
      const committed = await commitBridgePublish(db, {
        authority,
        context,
        intent,
        binding,
        leaseGeneration,
        prepared,
        shareableId,
      })
      if (committed.kind === 'ok') {
        retained = true
        scheduleWorkspaceSearch(authority.workspaceId)
        await notifyArtifactVersionChanged(shareableId, prepared.versionId)
        const result = await readBridgeResult(db, {
          authorityId: authority.bridgeAuthorityId,
          requestId: context.requestId,
          requesterEmail: context.requester.verifiedEmail,
          origin,
          replayed: false,
        })
        if (result) return result
        return { kind: 'upload-failed' }
      }
      lastFailure = committed
      if (committed.kind === 'project-name-conflict') continue
      if (committed.kind !== 'conversation-identity-conflict') break
      const rebound = await resolveConversation(
        db,
        authority.bridgeAuthorityId,
        context.conversation.ids,
      )
      if (rebound.kind !== 'ok' || rebound.mapping === null) break
      binding = {
        ...binding,
        mapping: rebound.mapping,
        mappingCreated: false,
        projectCreated: false,
      }
    }
    replay = await readBridgeResult(db, {
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      requesterEmail: context.requester.verifiedEmail,
      origin,
      replayed: true,
    })
  } catch (error) {
    logErrorDiagnostic('bridge_publish_post_stage_failed', error, {
      request_id: context.requestId,
    })
    lastFailure = { kind: 'internal-error' }
  }
  if (!retained) {
    await Promise.all([
      deleteArtifact(env.BUCKET, prepared.r2Key).catch(() => undefined),
      releaseQuota(db, authority.workspaceId, prepared.sizeBytes, prepared.now),
    ])
  }
  if (replay) return replay
  return lastFailure
}

export async function commitBridgePublish(
  db: Kysely<DB>,
  input: {
    authority: BridgeAuthority
    context: TrustedBridgeContext
    intent: BridgeIntent
    binding: BoundBridgeRequest
    leaseGeneration: string
    prepared: PreparedBridgeArtifact
    shareableId: string
  },
): Promise<
  | { kind: 'ok' }
  | {
      kind:
        | 'conversation-identity-conflict'
        | 'project-limit-reached'
        | 'project-name-conflict'
        | 'upload-failed'
    }
> {
  const { authority, context, intent, prepared } = input
  const createMapping =
    input.binding.routingClass === 'channel' && input.binding.mapping === null
  const mappingId = createMapping
    ? nanoid()
    : (input.binding.mapping?.id ?? null)
  const projectId = createMapping
    ? nanoid()
    : (input.binding.mapping?.projectId ??
      input.binding.authority.fallbackProjectId)
  const projectName = createMapping
    ? conversationProjectName(context.conversation.name, projectId)
    : (input.binding.mapping?.projectName ??
      input.binding.authority.fallbackName)
  const operationId = nanoid()
  const queries: Compilable<unknown>[] = []
  if (createMapping) {
    const workspace = await db
      .selectFrom('workspaces')
      .select('plan')
      .where('id', '=', authority.workspaceId)
      .executeTakeFirst()
    if (!workspace) return { kind: 'upload-failed' }
    const limit = projectLimitForPlan(workspace.plan)
    queries.push(
      guardedProjectInsert(
        db,
        authority,
        context,
        projectId,
        projectName,
        prepared.now,
        limit,
      ),
      db.insertInto('bridge_conversations').values({
        id: mappingId!,
        bridge_authority_id: authority.bridgeAuthorityId,
        project_id: projectId,
        conversation_kind: 'public_channel',
        conversation_name: context.conversation.name,
        privacy_ceiling: 'workspace',
        privacy_epoch: 0,
        created_at: prepared.now,
        updated_at: prepared.now,
      }),
      db.insertInto('bridge_conversation_ids').values(
        context.conversation.ids.map((id) => ({
          mapping_id: mappingId!,
          bridge_authority_id: authority.bridgeAuthorityId,
          external_conversation_id: id,
          created_at: prepared.now,
        })),
      ),
    )
  }
  queries.push(
    guardedShareableInsert(db, {
      authority,
      context,
      intent,
      binding: input.binding,
      mappingId,
      projectId,
      shareableId: input.shareableId,
      prepared,
      leaseGeneration: input.leaseGeneration,
    }),
    db.insertInto('versions').values({
      id: prepared.versionId,
      shareable_id: input.shareableId,
      artifact_kind: prepared.artifactKind,
      status: 'published',
      entrypoint_path: prepared.entrypointPath,
      r2_key: prepared.r2Key,
      size_bytes: prepared.sizeBytes,
      sha256: prepared.sha256,
      fallback_to_index: prepared.fallbackToIndex ?? 0,
      created_by_id: input.binding.authority.botUserId,
      created_at: prepared.now,
      published_at: prepared.now,
    }),
    bridgeGrantQuery(db, {
      artifactId: input.shareableId,
      email: context.requester.verifiedEmail,
      grantedAt: prepared.now,
      grantedBy: input.binding.authority.botUserId,
    }),
    db.insertInto('bridge_operations').values({
      id: operationId,
      bridge_authority_id: authority.bridgeAuthorityId,
      request_id: context.requestId,
      lease_generation: input.leaseGeneration,
      operation: 'publish',
      requester_stable_id: context.requester.stableId,
      requester_verified_email: context.requester.verifiedEmail,
      requester_display_name: context.requester.displayName,
      artifact_id: input.shareableId,
      version_id: prepared.versionId,
      created_at: prepared.now,
    }),
  )
  if (prepared.versionFiles?.length) {
    queries.push(
      ...chunkArray(prepared.versionFiles, VERSION_FILE_INSERT_CHUNK_SIZE).map(
        (rows) => db.insertInto('version_files').values(rows),
      ),
    )
  }
  if (input.binding.routingClass === 'dm') {
    queries.push(
      db.insertInto('bridge_dm_artifacts').values({
        artifact_id: input.shareableId,
        bridge_authority_id: authority.bridgeAuthorityId,
        requester_stable_id: context.requester.stableId,
        created_at: prepared.now,
      }),
    )
  }
  queries.push(
    artifactCreatedEventQuery(db, { versionId: prepared.versionId }),
    db
      .updateTable('bridge_requests')
      .set({
        status: 'completed',
        mapping_id: mappingId,
        result_artifact_id: input.shareableId,
        result_version_id: prepared.versionId,
        mapping_created: sql<number>`CASE
          WHEN mapping_created = 1 OR ${createMapping || input.binding.mappingCreated ? 1 : 0} = 1
          THEN 1 ELSE 0 END`,
        project_created: sql<number>`CASE
          WHEN project_created = 1 OR ${createMapping || input.binding.projectCreated ? 1 : 0} = 1
          THEN 1 ELSE 0 END`,
        updated_at: prepared.now,
      })
      .where('bridge_authority_id', '=', authority.bridgeAuthorityId)
      .where('request_id', '=', context.requestId)
      .where('status', '=', 'leased')
      .where('lease_generation', '=', input.leaseGeneration),
  )
  try {
    await runD1Batch(db, ...queries)
    return { kind: 'ok' }
  } catch (error) {
    logErrorDiagnostic('bridge_publish_commit_failed', error, {
      authority_id: authority.bridgeAuthorityId,
      request_id: context.requestId,
      shareable_id: input.shareableId,
    })
    await cleanupFailedShareable(
      db,
      input.shareableId,
      input.prepared.versionId,
    )
    if (createMapping) {
      await cleanupFailedMapping(db, mappingId!, projectId)
      const concurrent = await resolveConversation(
        db,
        authority.bridgeAuthorityId,
        context.conversation.ids,
      )
      if (concurrent.kind === 'ok' && concurrent.mapping !== null) {
        return { kind: 'conversation-identity-conflict' }
      }
      const workspace = await db
        .selectFrom('workspaces')
        .select('plan')
        .where('id', '=', authority.workspaceId)
        .executeTakeFirst()
      if (
        workspace &&
        (await activeProjectCountAtLimit(
          db,
          authority.workspaceId,
          projectLimitForPlan(workspace.plan),
        ))
      ) {
        return { kind: 'project-limit-reached' }
      }
      const nameTaken = await db
        .selectFrom('artifact_containers')
        .select('id')
        .where('workspace_id', '=', authority.workspaceId)
        .where(sql<boolean>`name = ${projectName} COLLATE NOCASE`)
        .where('archived_at', 'is', null)
        .executeTakeFirst()
      if (nameTaken) return { kind: 'project-name-conflict' }
    }
    return { kind: 'upload-failed' }
  }
}

function guardedProjectInsert(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  projectId: string,
  projectName: string,
  now: string,
  limit: number | null,
) {
  let query = db
    .selectFrom('bridge_requests as request')
    .innerJoin(
      'bridge_authorities as bridge',
      'bridge.id',
      'request.bridge_authority_id',
    )
    .innerJoin('users as bot', 'bot.id', 'bridge.bot_user_id')
    .innerJoin(
      'artifact_containers as fallback',
      'fallback.id',
      'bridge.fallback_project_id',
    )
    .select((eb) => [
      eb.val(projectId).as('id'),
      eb.val(authority.workspaceId).as('workspace_id'),
      eb.val('project' as const).as('kind'),
      eb.val(null).as('owner_user_id'),
      eb.ref('bridge.bot_user_id').as('created_by_id'),
      eb.val(projectName).as('name'),
      eb.val(null).as('description'),
      eb.val(null).as('archived_at'),
      eb.val(now).as('created_at'),
      eb.val(now).as('updated_at'),
      eb.val('workspace' as const).as('base_visibility'),
    ])
    .where('request.bridge_authority_id', '=', authority.bridgeAuthorityId)
    .where('request.request_id', '=', context.requestId)
    .where('request.status', '=', 'leased')
    .where('bridge.workspace_id', '=', authority.workspaceId)
    .where('bridge.agent_profile_id', '=', authority.agentProfileId)
    .where('bridge.source_kind', '=', authority.sourceKind)
    .where('bridge.source_installation_id', '=', authority.sourceInstallationId)
    .where('bridge.external_workspace_id', '=', authority.externalWorkspaceId)
    .where('bot.bot_stopped_at', 'is', null)
    .where('fallback.workspace_id', '=', authority.workspaceId)
    .where('fallback.kind', '=', 'project')
    .where('fallback.archived_at', 'is', null)
  if (limit !== null) {
    query = query.where(
      sql<boolean>`(
        SELECT COUNT(*) FROM artifact_containers
        WHERE workspace_id = ${authority.workspaceId}
          AND kind = 'project'
          AND archived_at IS NULL
      ) < ${limit}`,
    )
  }
  return db
    .insertInto('artifact_containers')
    .columns([
      'id',
      'workspace_id',
      'kind',
      'owner_user_id',
      'created_by_id',
      'name',
      'description',
      'archived_at',
      'created_at',
      'updated_at',
      'base_visibility',
    ])
    .expression(query)
}

function guardedShareableInsert(
  db: Kysely<DB>,
  input: {
    authority: BridgeAuthority
    context: TrustedBridgeContext
    intent: BridgeIntent
    binding: BoundBridgeRequest
    mappingId: string | null
    projectId: string
    shareableId: string
    prepared: PreparedBridgeArtifact
    leaseGeneration: string
  },
) {
  const common = [
    sql<string>`${input.shareableId}`.as('id'),
    sql<string>`${input.authority.workspaceId}`.as('workspace_id'),
    sql<string>`${input.binding.authority.botUserId}`.as('owner_user_id'),
    sql<null>`NULL`.as('slug'),
    sql<string>`${input.prepared.entrypointPath.slice(1)}`.as('name'),
    sql<string | null>`${input.prepared.derivedTitle}`.as('derived_title'),
    sql<string | null>`${input.intent.title}`.as('title_override'),
    sql<null>`NULL`.as('description'),
    sql<string>`${input.prepared.artifactKind}`.as('artifact_kind'),
  ]
  const tail = [
    sql<null>`NULL`.as('link_expires_at'),
    sql<string>`${input.prepared.versionId}`.as('current_version_id'),
    sql<string>`${input.prepared.now}`.as('created_at'),
    sql<string>`${input.prepared.now}`.as('updated_at'),
    sql<string>`${input.projectId}`.as('container_id'),
    sql<null>`NULL`.as('last_accessed_at'),
    sql<string>`${input.authority.agentProfileId}`.as(
      'created_by_agent_profile_id',
    ),
  ]
  const columns = [
    'id',
    'workspace_id',
    'owner_user_id',
    'slug',
    'name',
    'derived_title',
    'title_override',
    'description',
    'artifact_kind',
    'visibility',
    'link_expires_at',
    'current_version_id',
    'created_at',
    'updated_at',
    'container_id',
    'last_accessed_at',
    'created_by_agent_profile_id',
  ] as const

  if (input.binding.routingClass === 'dm') {
    return db
      .insertInto('shareables')
      .columns(columns)
      .expression((eb) =>
        eb
          .selectFrom('bridge_requests as request')
          .innerJoin(
            'bridge_authorities as bridge',
            'bridge.id',
            'request.bridge_authority_id',
          )
          .innerJoin('users as bot', 'bot.id', 'bridge.bot_user_id')
          .innerJoin(
            'artifact_containers as fallback',
            'fallback.id',
            'bridge.fallback_project_id',
          )
          .select([
            ...common,
            eb.val('private' as const).as('visibility'),
            ...tail,
          ])
          .where(
            'request.bridge_authority_id',
            '=',
            input.authority.bridgeAuthorityId,
          )
          .where('request.request_id', '=', input.context.requestId)
          .where('request.status', '=', 'leased')
          .where('request.lease_generation', '=', input.leaseGeneration)
          .where('bridge.fallback_project_id', '=', input.projectId)
          .where('bridge.workspace_id', '=', input.authority.workspaceId)
          .where('bot.bot_stopped_at', 'is', null)
          .where('fallback.workspace_id', '=', input.authority.workspaceId)
          .where('fallback.kind', '=', 'project')
          .where('fallback.archived_at', 'is', null)
          .where(
            projectPlacementSql(
              {
                id: input.binding.authority.botUserId,
                workspaceId: input.authority.workspaceId,
              },
              input.projectId,
              true,
            ),
          ),
      )
  }
  return db
    .insertInto('shareables')
    .columns(columns)
    .expression((eb) =>
      eb
        .selectFrom('bridge_requests as request')
        .innerJoin(
          'bridge_authorities as bridge',
          'bridge.id',
          'request.bridge_authority_id',
        )
        .innerJoin('users as bot', 'bot.id', 'bridge.bot_user_id')
        .innerJoin('bridge_conversations as mapping', (join) =>
          join
            .on('mapping.id', '=', input.mappingId!)
            .onRef(
              'mapping.bridge_authority_id',
              '=',
              'request.bridge_authority_id',
            ),
        )
        .innerJoin(
          'artifact_containers as project',
          'project.id',
          'mapping.project_id',
        )
        .select([
          ...common,
          sql<'private' | 'project'>`CASE
            WHEN ${input.intent.requestedAudience} = 'private'
              OR mapping.privacy_ceiling = 'private'
              OR project.base_visibility = 'private'
            THEN 'private'
            ELSE 'project'
          END`.as('visibility'),
          ...tail,
        ])
        .where(
          'request.bridge_authority_id',
          '=',
          input.authority.bridgeAuthorityId,
        )
        .where('request.request_id', '=', input.context.requestId)
        .where('request.status', '=', 'leased')
        .where('request.lease_generation', '=', input.leaseGeneration)
        .where('mapping.id', '=', input.mappingId!)
        .where('mapping.project_id', '=', input.projectId)
        .where('bridge.workspace_id', '=', input.authority.workspaceId)
        .where('bot.bot_stopped_at', 'is', null)
        .where('project.workspace_id', '=', input.authority.workspaceId)
        .where('project.kind', '=', 'project')
        .where('project.archived_at', 'is', null)
        .where(
          projectPlacementSql(
            {
              id: input.binding.authority.botUserId,
              workspaceId: input.authority.workspaceId,
            },
            input.projectId,
            true,
          ),
        ),
    )
}

async function cleanupFailedShareable(
  db: Kysely<DB>,
  shareableId: string,
  versionId: string,
) {
  try {
    await db
      .deleteFrom('shareables')
      .where('id', '=', shareableId)
      .where('current_version_id', '=', versionId)
      .execute()
  } catch {}
}

async function cleanupFailedMapping(
  db: Kysely<DB>,
  mappingId: string,
  projectId: string,
) {
  try {
    await db
      .deleteFrom('bridge_conversation_ids')
      .where('mapping_id', '=', mappingId)
      .execute()
    await db
      .deleteFrom('bridge_conversations')
      .where('id', '=', mappingId)
      .execute()
  } catch {}
  await deleteEmptyProject(db, projectId)
}
