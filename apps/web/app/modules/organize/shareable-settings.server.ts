import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  type LinkSharingWriteFailure,
  resolveLinkSharingWrite,
  linkPublicationAttemptValues,
  isLinkPublicationError,
  buildLinkPublishRateLimitFailure,
  deleteUnconsumedLinkPublicationAttemptQuery,
  deleteLinkPublicationAttemptQuery,
  normalizeGrantEmails,
  loadGrantEmails,
  containsBotGrantEmail,
  insertGrantEmailsWithinLimitQuery,
  assertRequestedGrantEmailsQuery,
  hasConstraintConflictMessage,
  commitSharingChanges,
  changeProjectAudience,
} from '~/modules/sharing'
import {
  allowsVisibility,
  type EditableVisibility,
  visibilityForContainer,
  type Visibility,
} from '~/lib/shareable-types'
import {
  type MoveDestination,
  adoptsProjectAudienceSql,
  moveShareableContainer,
  projectAudienceFacts,
} from './shareable-move.server'
import {
  type MoveAudienceOutcome,
  moveAudienceOutcome,
} from '~/lib/move-audience'
import { batchMutationCount } from '~/services/shareable/shareables.server'
import {
  type OwnedShareableSummary,
  toOwnedShareableSummary,
  getOwnedShareableSummary,
} from '~/services/owned-shareables.server'
import { type Kysely, sql, type Compilable, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import {
  type CliAuthority,
  cliWriteAuthority,
  allowsHumanCliMutation,
} from '~/lib/cli-authority-policy'
import {
  workspaceAccessRevokedSql,
  hasShareableOwnerAuthority,
  findWritableShareable,
  writableShareableSql,
  projectPlacementSql,
  uploadPlacementSql,
} from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import {
  projectSharedEventQuery,
  visibilityChangePredicate,
  visibilityChangedEvent,
} from '~/services/events.server'
import { runD1BatchWithResults, runD1Batch } from '~/lib/d1-batch.server'
import { scheduleWorkspaceSearch } from '~/services/search-index/schedule.server'
import { getOrCreateInboxContainerId } from './projects.server'
import { isOrgWorkspace } from '~/lib/user'
import { MAX_GRANT_EMAILS, normalizedEmail } from '~/lib/grant-emails'
import { clipTitleOverride } from '~/lib/title-override'
import { lowerEmail } from '~/lib/grant-emails.server'

export type UpdateShareableMetadataResult =
  | { kind: 'ok'; linkExpiresAt?: string | null }
  | { kind: 'not-found' }
  | { kind: 'skill-link-unavailable' }
  | LinkSharingWriteFailure

export interface EditShareableSettingsPayload {
  title?: string
  visibility?: EditableVisibility
  linkExpiresAt?: string | null
  addEmails?: ReadonlyArray<string>
  removeEmails?: ReadonlyArray<string>
  destination?: MoveDestination
}

export type EditShareableSettingsResult =
  | {
      kind: 'ok'
      shareable: OwnedShareableSummary
      audience?: MoveAudienceOutcome
    }
  | { kind: 'not-found' }
  | { kind: 'invalid-destination' }
  | { kind: 'invalid-visibility' }
  | { kind: 'skill-link-unavailable' }
  | { kind: 'audience-change-not-allowed' }
  | { kind: 'bot-home-unavailable' }
  | { kind: 'workspace-unavailable' }
  | { kind: 'too-many-grants'; limit: number }
  | { kind: 'bot-artifact-grant-unsupported' }
  | { kind: 'commit-failed' }
  | LinkSharingWriteFailure

export async function updateShareableMetadata(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    email?: string | null
    emailVerified?: boolean
  },
  shareableId: string,
  patch: {
    visibility?: EditableVisibility
    linkExpiresAt?: string | null
    titleOverride?: string | null
  },
  authority: CliAuthority | null = null,
): Promise<UpdateShareableMetadataResult> {
  if (cliWriteAuthority(authority) === 'denied') return { kind: 'not-found' }
  if (
    patch.visibility === undefined &&
    patch.linkExpiresAt === undefined &&
    patch.titleOverride === undefined
  ) {
    return { kind: 'ok' }
  }
  if (!allowsHumanCliMutation(authority, true)) return { kind: 'not-found' }
  const shareable = await db
    .selectFrom('shareables')
    .select([
      'id',
      'artifact_kind',
      'workspace_id',
      'visibility',
      'link_expires_at',
      'owner_user_id',
    ])
    .where('id', '=', shareableId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }
  const ownerAuthorized = await hasShareableOwnerAuthority(db, user, shareable)
  const collaborativeRename =
    patch.titleOverride !== undefined &&
    patch.visibility === undefined &&
    patch.linkExpiresAt === undefined &&
    (await findWritableShareable(db, user, shareableId, null)) !== null
  if (!ownerAuthorized && !collaborativeRename) return { kind: 'not-found' }
  if (
    patch.visibility !== undefined &&
    !allowsVisibility(shareable.artifact_kind, patch.visibility)
  )
    return { kind: 'skill-link-unavailable' }
  const guardedByWriteRule =
    !ownerAuthorized || shareable.artifact_kind === 'skill'
  const changesLinkSettings =
    patch.visibility !== undefined || patch.linkExpiresAt !== undefined
  const now = nowIso()
  const linkWrite = changesLinkSettings
    ? await resolveLinkSharingWrite(db, {
        workspaceId: shareable.workspace_id,
        shareableId,
        currentVisibility: shareable.visibility,
        currentLinkExpiresAt: shareable.link_expires_at,
        nextVisibility: patch.visibility ?? shareable.visibility,
        requestedLinkExpiresAt: patch.linkExpiresAt,
        now,
      })
    : { kind: 'ok' as const, linkExpiresAt: shareable.link_expires_at }
  if (linkWrite.kind !== 'ok') return linkWrite
  const set: {
    visibility?: EditableVisibility
    link_expires_at?: string | null
    title_override?: string | null
    updated_at: string
  } = { updated_at: now }
  if (patch.visibility !== undefined) set.visibility = patch.visibility
  if (
    patch.visibility !== undefined ||
    patch.linkExpiresAt !== undefined ||
    shareable.visibility !== 'link'
  ) {
    set.link_expires_at = linkWrite.linkExpiresAt
  }
  if (patch.titleOverride !== undefined)
    set.title_override = patch.titleOverride

  if (patch.visibility !== undefined) {
    const visibilityPredicate = visibilityChangePredicate(
      sql<boolean>`id = ${shareableId}`,
      sql<boolean>`owner_user_id = ${shareable.owner_user_id}`,
      ...(guardedByWriteRule ? [writableShareableSql(user, null)] : []),
    )
    const visibilityEvent = visibilityChangedEvent(db, {
      actorUserId: user.id,
      to: patch.visibility,
      changedAt: set.updated_at,
      predicate: visibilityPredicate,
    })
    const update = db
      .updateTable('shareables')
      .set(set)
      .where(visibilityPredicate)
    const writesLinkVisibility = patch.visibility === 'link'
    const attemptValues = writesLinkVisibility
      ? await linkPublicationAttemptValues(db, {
          workspaceId: shareable.workspace_id,
          shareableId,
          now,
        })
      : null
    const queries: Compilable<unknown>[] = []
    if (attemptValues) {
      queries.push(
        db.insertInto('link_publication_attempts').values(attemptValues),
      )
    }
    queries.push(visibilityEvent.query, update)
    const updateIndex = queries.length - 1
    queries.push(
      projectSharedEventQuery(db, { shareableId, actorUserId: user.id }),
    )
    if (attemptValues) {
      queries.push(
        deleteUnconsumedLinkPublicationAttemptQuery(
          db,
          shareable.workspace_id,
          shareableId,
        ),
        deleteLinkPublicationAttemptQuery(
          db,
          shareable.workspace_id,
          shareableId,
        ),
      )
    }
    try {
      const results = await runD1BatchWithResults(db, ...queries)
      if (batchMutationCount(results[updateIndex]) === 0)
        return { kind: 'not-found' }
    } catch (err) {
      if (isLinkPublicationError(err, 'link publication quota exceeded')) {
        return await buildLinkPublishRateLimitFailure(db, {
          workspaceId: shareable.workspace_id,
          refusedShareableId: shareableId,
          now,
        })
      }
      if (isLinkPublicationError(err, 'link publication mutation missing'))
        return { kind: 'not-found' }
      throw err
    }
  } else {
    const update = db
      .updateTable('shareables')
      .set(set)
      .where('id', '=', shareableId)
      .where('owner_user_id', '=', shareable.owner_user_id)
      .$if(guardedByWriteRule, (q) => q.where(writableShareableSql(user, null)))
    const [result] = await runD1BatchWithResults(db, update)
    if (batchMutationCount(result) === 0) return { kind: 'not-found' }
  }
  scheduleWorkspaceSearch(shareable.workspace_id)
  return { kind: 'ok', linkExpiresAt: linkWrite.linkExpiresAt }
}

async function getShareableSummaryById(
  db: Kysely<DB>,
  shareableId: string,
): Promise<OwnedShareableSummary | null> {
  const row = await db
    .selectFrom('shareables')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.name',
      'shareables.derived_title',
      'shareables.title_override',
      'shareables.visibility',
      'shareables.artifact_kind',
      'shareables.retain_versions',
      'shareables.link_expires_at',
      'shareables.updated_at',
      'shareables.activity_at',
      'shareables.container_id',
      'c.kind as container_kind',
    ])
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  return row ? toOwnedShareableSummary(row) : null
}

export async function editShareableSettings(
  db: Kysely<DB>,
  user: {
    id: string
    email: string
    emailVerified?: boolean
    workspaceId: string
    hd: string | null
    msTenantId?: string | null
  },
  shareableId: string,
  payload: EditShareableSettingsPayload,
  authority: CliAuthority | null = null,
): Promise<EditShareableSettingsResult> {
  if (!allowsHumanCliMutation(authority, true)) return { kind: 'not-found' }
  let before = await getOwnedShareableSummary(db, user, shareableId)
  let isCollaborativeEdit = false
  if (
    !before &&
    payload.visibility !== undefined &&
    payload.title === undefined &&
    payload.destination === undefined
  ) {
    const changed = await changeProjectAudience(db, user, shareableId, payload)
    if (changed.kind !== 'ok') return changed
    const shareable = await getShareableSummaryById(db, shareableId)
    return shareable ? { kind: 'ok', shareable } : { kind: 'not-found' }
  }
  if (!before && (await findWritableShareable(db, user, shareableId, null))) {
    before = await getShareableSummaryById(db, shareableId)
    isCollaborativeEdit = true
  }
  if (!before) return { kind: 'not-found' }

  const wantsShareChange =
    payload.visibility !== undefined ||
    payload.linkExpiresAt !== undefined ||
    payload.addEmails !== undefined ||
    payload.removeEmails !== undefined
  if (
    isCollaborativeEdit &&
    (wantsShareChange ||
      (payload.destination !== undefined && payload.title !== undefined))
  )
    return { kind: 'not-found' }

  const hasExplicitLinkSettings =
    payload.visibility !== undefined || payload.linkExpiresAt !== undefined
  const ownerMoveAudience = async (
    after: OwnedShareableSummary | null,
  ): Promise<MoveAudienceOutcome | undefined> => {
    if (payload.destination?.type !== 'project') return undefined
    if (
      isCollaborativeEdit ||
      before.visibility !== 'private' ||
      before.projectId === payload.destination.projectId
    )
      return { kind: 'unchanged' }
    return moveAudienceOutcome({
      eligible: true,
      callerSetVisibility: hasExplicitLinkSettings,
      after: (after ?? before).visibility,
      destination: await projectAudienceFacts(
        db,
        payload.destination.projectId,
      ),
    })
  }
  if (hasExplicitLinkSettings) {
    const current = await db
      .selectFrom('shareables')
      .leftJoin(
        'artifact_containers as current_container',
        'current_container.id',
        'shareables.container_id',
      )
      .select([
        'shareables.owner_user_id',
        'shareables.workspace_id',
        'shareables.container_id',
        'shareables.artifact_kind',
        'shareables.visibility',
        'shareables.link_expires_at',
        'current_container.kind as container_kind',
      ])
      .where('shareables.id', '=', shareableId)
      .where('shareables.owner_user_id', '=', user.id)
      .where(
        sql<boolean>`NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          user.id,
        )}`,
      )
      .executeTakeFirst()
    if (!current) return { kind: 'not-found' }
    if (
      payload.destination !== undefined &&
      current.workspace_id !== user.workspaceId
    )
      return { kind: 'not-found' }

    const now = nowIso()
    let targetContainerId = current.container_id
    let targetContainerKind = current.container_kind
    if (payload.destination?.type === 'inbox') {
      const owner = await db
        .selectFrom('users')
        .select('kind')
        .where('id', '=', current.owner_user_id)
        .executeTakeFirst()
      if (owner?.kind === 'bot') return { kind: 'bot-home-unavailable' }
      if (payload.visibility === 'project')
        return { kind: 'invalid-visibility' }
      targetContainerId = await getOrCreateInboxContainerId(
        db,
        current.workspace_id,
        current.owner_user_id,
        now,
      )
      targetContainerKind = 'inbox'
    } else if (payload.destination?.type === 'project') {
      const project = await db
        .selectFrom('artifact_containers')
        .select(['id', 'kind'])
        .where('id', '=', payload.destination.projectId)
        .where(projectPlacementSql(user, payload.destination.projectId))
        .where('workspace_id', '=', current.workspace_id)
        .where('kind', '=', 'project')
        .where('archived_at', 'is', null)
        .executeTakeFirst()
      if (!project) return { kind: 'invalid-destination' }
      targetContainerId = project.id
      targetContainerKind = project.kind
    }

    if (payload.visibility === 'project' && targetContainerKind !== 'project')
      return { kind: 'invalid-visibility' }

    let finalVisibility = current.visibility
    if (
      payload.destination?.type === 'inbox' &&
      targetContainerId !== current.container_id &&
      finalVisibility === 'project'
    )
      finalVisibility = 'private'
    if (payload.visibility !== undefined) {
      if (payload.visibility === 'workspace' && !isOrgWorkspace(user))
        return { kind: 'workspace-unavailable' }
      finalVisibility = visibilityForContainer(
        payload.visibility,
        targetContainerKind,
      )
    }
    if (!allowsVisibility(current.artifact_kind, finalVisibility))
      return { kind: 'skill-link-unavailable' }
    const linkWrite = await resolveLinkSharingWrite(db, {
      workspaceId: current.workspace_id,
      shareableId,
      currentVisibility: current.visibility,
      currentLinkExpiresAt: current.link_expires_at,
      nextVisibility: finalVisibility,
      requestedLinkExpiresAt: payload.linkExpiresAt,
      now,
    })
    if (linkWrite.kind !== 'ok') return linkWrite

    if (finalVisibility === 'link') {
      const addEmails = normalizeGrantEmails(
        payload.addEmails ?? [],
        user.email,
      )
      const removeEmails = normalizeGrantEmails(
        payload.removeEmails ?? [],
        user.email,
      ).filter((email) => !addEmails.includes(email))
      let allowedGrantCount = MAX_GRANT_EMAILS
      if (addEmails.length > 0) {
        const currentGrantEmails = new Set(
          await loadGrantEmails(db, shareableId, user.email),
        )
        allowedGrantCount = Math.max(MAX_GRANT_EMAILS, currentGrantEmails.size)
        const nextGrantEmails = new Set(currentGrantEmails)
        for (const email of removeEmails) nextGrantEmails.delete(email)
        for (const email of addEmails) nextGrantEmails.add(email)
        if (nextGrantEmails.size > allowedGrantCount)
          return { kind: 'too-many-grants', limit: MAX_GRANT_EMAILS }
      }
      if (await containsBotGrantEmail(db, addEmails))
        return { kind: 'bot-artifact-grant-unsupported' }

      const attemptValues = await linkPublicationAttemptValues(db, {
        workspaceId: current.workspace_id,
        shareableId,
        now,
      })
      const conditions: RawBuilder<boolean>[] = [
        sql<boolean>`id = ${shareableId}`,
        sql<boolean>`workspace_id = ${current.workspace_id}`,
        sql<boolean>`owner_user_id = ${current.owner_user_id}`,
      ]
      if (payload.destination !== undefined) {
        conditions.push(uploadPlacementSql(user, targetContainerId))
      }
      const mutationPredicate = visibilityChangePredicate(...conditions)
      const visibilityEvent = visibilityChangedEvent(db, {
        actorUserId: user.id,
        to: finalVisibility,
        changedAt: now,
        predicate: mutationPredicate,
      })
      const set: {
        container_id?: string
        title_override?: string | null
        visibility: Visibility
        link_expires_at: string | null
        updated_at: string
      } = {
        visibility: finalVisibility,
        link_expires_at: linkWrite.linkExpiresAt,
        updated_at: now,
      }
      if (payload.destination !== undefined)
        set.container_id = targetContainerId
      if (payload.title !== undefined)
        set.title_override = clipTitleOverride(payload.title)

      const queries: Compilable<unknown>[] = [
        db.insertInto('link_publication_attempts').values(attemptValues),
        visibilityEvent.query,
        db.updateTable('shareables').set(set).where(mutationPredicate),
        projectSharedEventQuery(db, { shareableId, actorUserId: user.id }),
        deleteUnconsumedLinkPublicationAttemptQuery(
          db,
          current.workspace_id,
          shareableId,
        ),
      ]
      const ownerGrantEmail = normalizedEmail(user.email)
      if (removeEmails.length > 0) {
        queries.push(
          db
            .deleteFrom('shareable_grants')
            .where('shareable_id', '=', shareableId)
            .where(lowerEmail('granted_email'), 'in', removeEmails),
        )
      }
      if (ownerGrantEmail) {
        queries.push(
          db
            .deleteFrom('shareable_grants')
            .where('shareable_id', '=', shareableId)
            .where(lowerEmail('granted_email'), '=', ownerGrantEmail),
        )
      }
      if (addEmails.length > 0) {
        queries.push(
          insertGrantEmailsWithinLimitQuery({
            shareableId,
            emails: addEmails,
            grantedBy: user.id,
            grantedAt: now,
            ownerEmail: user.email,
            limit: allowedGrantCount,
          }),
          assertRequestedGrantEmailsQuery({
            workspaceId: current.workspace_id,
            shareableId,
            emails: addEmails,
          }),
        )
      }
      if (
        payload.destination !== undefined &&
        targetContainerId !== current.container_id
      ) {
        queries.push(
          db
            .deleteFrom('project_pins')
            .where('shareable_id', '=', shareableId)
            .where(
              sql<boolean>`EXISTS (SELECT 1 FROM shareables WHERE id = ${shareableId} AND container_id = ${targetContainerId})`,
            ),
        )
      }
      queries.push(
        deleteLinkPublicationAttemptQuery(
          db,
          current.workspace_id,
          shareableId,
        ),
      )
      try {
        await runD1Batch(db, ...queries)
      } catch (err) {
        if (isLinkPublicationError(err, 'link publication quota exceeded')) {
          return await buildLinkPublishRateLimitFailure(db, {
            workspaceId: current.workspace_id,
            refusedShareableId: shareableId,
            now,
          })
        }
        if (isLinkPublicationError(err, 'link publication mutation missing'))
          return payload.destination !== undefined
            ? { kind: 'invalid-destination' }
            : { kind: 'not-found' }
        if (
          addEmails.length > 0 &&
          hasConstraintConflictMessage(
            err,
            /link_publication_all_requested_grants_present/i,
          )
        )
          return { kind: 'too-many-grants', limit: MAX_GRANT_EMAILS }
        return { kind: 'commit-failed' }
      }
      scheduleWorkspaceSearch(current.workspace_id)
      try {
        const after = await getOwnedShareableSummary(db, user, shareableId)
        return {
          kind: 'ok',
          shareable: after ?? before,
          audience: await ownerMoveAudience(after),
        }
      } catch (err) {
        logErrorDiagnostic('shareable_edit_summary_failed', err, {
          shareableId,
        })
        return { kind: 'ok', shareable: before }
      }
    }
  }

  if (payload.destination !== undefined && !isCollaborativeEdit) {
    const source = await db
      .selectFrom('shareables')
      .select('workspace_id')
      .where('id', '=', shareableId)
      .executeTakeFirst()
    if (source?.workspace_id !== user.workspaceId) return { kind: 'not-found' }
    if (!wantsShareChange && payload.title === undefined) {
      const moved = await moveShareableContainer(
        db,
        user,
        shareableId,
        payload.destination,
        authority,
      )
      if (moved.kind !== 'ok') return moved
      return {
        kind: 'ok',
        shareable:
          (await getOwnedShareableSummary(db, user, shareableId)) ?? before,
        ...(payload.destination.type === 'project'
          ? { audience: moved.audience }
          : {}),
      }
    }
    let containerId: string
    const inbox = payload.destination.type === 'inbox'
    if (payload.destination.type === 'inbox') {
      const owner = await db
        .selectFrom('users')
        .select('kind')
        .where('id', '=', user.id)
        .executeTakeFirst()
      if (owner?.kind === 'bot') return { kind: 'bot-home-unavailable' }
      containerId = await getOrCreateInboxContainerId(
        db,
        user.workspaceId,
        user.id,
        nowIso(),
      )
    } else {
      containerId = payload.destination.projectId
    }
    const result = await commitSharingChanges(
      db,
      user,
      shareableId,
      {
        visibility: payload.visibility,
        linkExpiresAt: payload.linkExpiresAt,
        addEmails: payload.addEmails,
        removeEmails: payload.removeEmails,
      },
      {
        projectId: containerId,
        inbox,
        title: payload.title,
        ...(inbox || before.visibility !== 'private'
          ? {}
          : {
              adoptProjectAudience: adoptsProjectAudienceSql(user, containerId),
            }),
      },
    )
    if (result.kind !== 'ok') return result
    const after = await getOwnedShareableSummary(db, user, shareableId)
    return {
      kind: 'ok',
      shareable: after ?? before,
      audience: await ownerMoveAudience(after),
    }
  }

  const projectEdit = payload.visibility === 'project'
  let collaborativeAudience: MoveAudienceOutcome | undefined
  if (!projectEdit && payload.destination !== undefined) {
    const moved = await moveShareableContainer(
      db,
      user,
      shareableId,
      payload.destination,
      authority,
    )
    if (moved.kind !== 'ok') return moved
    if (payload.destination.type === 'project')
      collaborativeAudience = moved.audience
  }

  if (!projectEdit && payload.title !== undefined) {
    const titleOverride = clipTitleOverride(payload.title)
    const renamed = await updateShareableMetadata(
      db,
      user,
      shareableId,
      {
        titleOverride,
      },
      authority,
    )
    if (renamed.kind !== 'ok') return renamed
  }

  if (wantsShareChange) {
    const shared = await commitSharingChanges(
      db,
      user,
      shareableId,
      {
        visibility: payload.visibility,
        linkExpiresAt: payload.linkExpiresAt,
        addEmails: payload.addEmails,
        removeEmails: payload.removeEmails,
      },
      projectEdit
        ? {
            title: payload.title,
            projectId:
              payload.destination?.type === 'project'
                ? payload.destination.projectId
                : undefined,
          }
        : undefined,
    )
    if (shared.kind !== 'ok') return shared
  }

  let after: OwnedShareableSummary | null = null
  try {
    after = await getOwnedShareableSummary(db, user, shareableId)
    if (!after && (await findWritableShareable(db, user, shareableId, null))) {
      after = await getShareableSummaryById(db, shareableId)
    }
  } catch (err) {
    logErrorDiagnostic('shareable_edit_summary_failed', err, { shareableId })
  }

  return {
    kind: 'ok',
    shareable: after ?? before,
    ...(collaborativeAudience ? { audience: collaborativeAudience } : {}),
  }
}
