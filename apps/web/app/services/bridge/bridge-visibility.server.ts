import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  type BridgeAuthority,
  bridgeTargetVisibilitySql,
  type ExecuteBridgeRequestResult,
  resolveBridgeTarget,
  resolveFinalDestination,
  publicContextFresh,
  bridgeTargetScopeSql,
  bridgeGrantAvailableForVisibilitySql,
  bridgeLeaseActiveSql,
  bridgeGrantQuery,
  bridgeGrantLimitReached,
} from './bridge-publish-support.server'
import type {
  BridgeIntent,
  TrustedBridgeContext,
} from './bridge-request-validation.server'
import type { BoundBridgeRequest } from './bridge-conversation-binding.server'
import { sql, type Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import {
  visibilityChangePredicate,
  visibilityChangedEvent,
} from '../events.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import { readBridgeResult } from './bridge-request-lease.server'

function bridgeSetVisibilitySql(
  input: {
    authority: BridgeAuthority
    intent: BridgeIntent
    binding: BoundBridgeRequest
  },
  artifactAlias = 'shareables',
) {
  if (
    input.binding.routingClass === 'dm' &&
    input.intent.requestedAudience === 'workspace'
  ) {
    return sql<'private' | 'workspace'>`CASE WHEN EXISTS (
      SELECT 1 FROM artifact_containers fallback
      WHERE fallback.id = ${input.binding.authority.fallbackProjectId}
        AND fallback.workspace_id = ${input.authority.workspaceId}
        AND fallback.kind = 'project'
        AND fallback.archived_at IS NULL
        AND fallback.base_visibility = 'workspace'
    ) THEN 'workspace' ELSE 'private' END`
  }
  return bridgeTargetVisibilitySql(input, artifactAlias)
}

export async function setBridgeVisibility(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  intent: BridgeIntent,
  binding: BoundBridgeRequest,
  leaseGeneration: string,
  origin: string,
): Promise<ExecuteBridgeRequestResult> {
  if (!intent.targetArtifactId) return { kind: 'forbidden-target' }
  const target = await resolveBridgeTarget(
    db,
    authority,
    context,
    binding,
    intent.targetArtifactId,
  )
  if (!target) return { kind: 'forbidden-target' }
  const final = await resolveFinalDestination(db, authority, context, binding)
  if (final.kind !== 'ok') return final
  if (
    context.conversation.kind === 'public_channel' &&
    !publicContextFresh(context, new Date())
  ) {
    return { kind: 'stale-context' }
  }
  const operationId = nanoid()
  const now = nowIso()
  const scope = bridgeTargetScopeSql(
    { authority, context, binding: final.binding, target },
    'shareables',
  )
  const visibility = bridgeSetVisibilitySql({
    authority,
    intent,
    binding: final.binding,
  })
  const visibilityPredicate = visibilityChangePredicate(
    sql<boolean>`id = ${target.id}`,
    scope,
    bridgeGrantAvailableForVisibilitySql(
      visibility,
      target.id,
      context.requester.verifiedEmail,
    ),
    bridgeLeaseActiveSql({
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      generation: leaseGeneration,
    }),
  )
  const visibilityEvent = visibilityChangedEvent(db, {
    actorUserId: final.binding.authority.botUserId,
    to: visibility,
    changedAt: now,
    predicate: visibilityPredicate,
  })
  const operationInsert = db
    .insertInto('bridge_operations')
    .columns([
      'id',
      'bridge_authority_id',
      'request_id',
      'lease_generation',
      'operation',
      'requester_stable_id',
      'requester_verified_email',
      'requester_display_name',
      'artifact_id',
      'version_id',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('shareables as artifact')
        .innerJoin('bridge_requests as request', (join) =>
          join
            .on('request.bridge_authority_id', '=', authority.bridgeAuthorityId)
            .on('request.request_id', '=', context.requestId),
        )
        .select([
          eb.val(operationId).as('id'),
          eb.val(authority.bridgeAuthorityId).as('bridge_authority_id'),
          eb.val(context.requestId).as('request_id'),
          eb.val(leaseGeneration).as('lease_generation'),
          eb.val('set_visibility' as const).as('operation'),
          eb.val(context.requester.stableId).as('requester_stable_id'),
          eb
            .val(context.requester.verifiedEmail)
            .as('requester_verified_email'),
          eb.val(context.requester.displayName).as('requester_display_name'),
          eb.val(target.id).as('artifact_id'),
          eb.val(null).as('version_id'),
          eb.val(now).as('created_at'),
        ])
        .where('artifact.id', '=', target.id)
        .where('request.status', '=', 'leased')
        .where('request.lease_generation', '=', leaseGeneration)
        .where(
          bridgeGrantAvailableForVisibilitySql(
            bridgeSetVisibilitySql(
              { authority, intent, binding: final.binding },
              'artifact',
            ),
            target.id,
            context.requester.verifiedEmail,
          ),
        )
        .where(
          bridgeTargetScopeSql(
            { authority, context, binding: final.binding, target },
            'artifact',
          ),
        ),
    )
  try {
    await runD1Batch(
      db,
      visibilityEvent.query,
      db
        .updateTable('shareables')
        .set({ visibility, link_expires_at: null, updated_at: now })
        .where(visibilityPredicate),
      bridgeGrantQuery(db, {
        artifactId: target.id,
        email: context.requester.verifiedEmail,
        grantedAt: now,
        grantedBy: final.binding.authority.botUserId,
        lease: {
          authorityId: authority.bridgeAuthorityId,
          requestId: context.requestId,
          generation: leaseGeneration,
        },
      }),
      operationInsert,
      db
        .updateTable('bridge_requests')
        .set({
          status: 'completed',
          result_artifact_id: target.id,
          result_version_id: null,
          updated_at: now,
        })
        .where('bridge_authority_id', '=', authority.bridgeAuthorityId)
        .where('request_id', '=', context.requestId)
        .where('status', '=', 'leased')
        .where('lease_generation', '=', leaseGeneration)
        .where(
          sql<boolean>`EXISTS (
            SELECT 1 FROM bridge_operations
            WHERE id = ${operationId}
          )`,
        ),
    )
  } catch (error) {
    logErrorDiagnostic('bridge_visibility_commit_failed', error, {
      request_id: context.requestId,
      artifact_id: target.id,
    })
    return (await bridgeGrantLimitReached(
      db,
      target.id,
      context.requester.verifiedEmail,
    ))
      ? { kind: 'artifact-viewer-limit-reached' }
      : { kind: 'upload-failed' }
  }
  const result = await readBridgeResult(db, {
    authorityId: authority.bridgeAuthorityId,
    requestId: context.requestId,
    requesterEmail: context.requester.verifiedEmail,
    origin,
    replayed: false,
  })
  if (result) return result
  return (await bridgeGrantLimitReached(
    db,
    target.id,
    context.requester.verifiedEmail,
  ))
    ? { kind: 'artifact-viewer-limit-reached' }
    : { kind: 'upload-failed' }
}
