import { dropSlackNotificationQuery } from '~/services/slack/slack-notifications.server'
import { type Kysely, sql, type Compilable, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import {
  type Visibility,
  type EditableVisibility,
  allowsVisibility,
  visibilityForContainer,
} from '~/lib/shareable-types'
import {
  type LinkSharingWriteFailure,
  resolveLinkSharingWrite,
  linkPublicationAttemptValues,
  isLinkPublicationError,
  buildLinkPublishRateLimitFailure,
} from './link-sharing.server'
import { resolveGrantUsersByEmail } from '~/services/grant-users.server'
import { nowIso } from '~/lib/datetime'
import { isOrgWorkspace } from '~/lib/user'
import {
  MAX_GRANT_EMAILS,
  normalizedEmail,
  normalizeGrantEmail,
} from '~/lib/grant-emails'
import {
  projectSharedEventQuery,
  visibilityChangePredicate,
  visibilityChangedEvent,
} from '~/services/events.server'
import {
  ownedShareables,
  workspaceAccessRevokedSql,
  uploadPlacementSql,
  projectPlacementSql,
  projectAudienceManageableSql,
} from '~/modules/access'
import { clipTitleOverride } from '~/lib/title-override'
import { lowerEmail } from '~/lib/grant-emails.server'
import { runD1Batch, runD1BatchWithResults } from '~/lib/d1-batch.server'
import { batchMutationCount } from '~/services/shareable/shareables.server'
import { scheduleWorkspaceSearch } from '~/services/search-index/schedule.server'

export function hasConstraintConflictMessage(
  err: unknown,
  pattern: RegExp,
): boolean {
  if (!(err instanceof Error)) return false
  const messages = [err.message]
  if (err.cause instanceof Error) messages.push(err.cause.message)
  return messages.some((message) => pattern.test(message))
}

export function deleteUnconsumedLinkPublicationAttemptQuery(
  db: Kysely<DB>,
  workspaceId: string,
  shareableId: string,
) {
  return db
    .deleteFrom('link_publication_attempts')
    .where('workspace_id', '=', workspaceId)
    .where('shareable_id', '=', shareableId)
    .where('consumed', '=', 0)
}

export function deleteLinkPublicationAttemptQuery(
  db: Kysely<DB>,
  workspaceId: string,
  shareableId: string,
) {
  return db
    .deleteFrom('link_publication_attempts')
    .where('workspace_id', '=', workspaceId)
    .where('shareable_id', '=', shareableId)
}

export interface GrantEntry {
  email: string
  grantedAt: string
  user: {
    id: string
    name: string | null
    image: string | null
    kind?: 'human' | 'bot'
  } | null
}

export type GrantListResult =
  | { kind: 'ok'; grants: GrantEntry[] }
  | { kind: 'not-found' }

interface GrantLookupEntry {
  email: string
  user: { id: string; name: string | null; image: string | null } | null
}

export type GrantLookupResult =
  | { kind: 'ok'; entries: GrantLookupEntry[] }
  | { kind: 'not-found' }

export type CommitDialogChangesResult =
  | {
      kind: 'ok'
      visibility: Visibility
      grants: GrantEntry[]
      linkExpiresAt: string | null
    }
  | { kind: 'not-found' }
  | { kind: 'workspace-unavailable' }
  | { kind: 'too-many-grants'; limit: number }
  | { kind: 'bot-artifact-grant-unsupported' }
  | { kind: 'commit-failed' }
  | LinkSharingWriteFailure

type CompanyVisibility = Extract<EditableVisibility, 'project' | 'workspace'>

type ChangeProjectAudienceResult =
  | { kind: 'ok'; visibility: CompanyVisibility }
  | { kind: 'not-found' }
  | { kind: 'workspace-unavailable' }

export interface CommitDialogChangesPayload {
  visibility?: EditableVisibility
  linkExpiresAt?: string | null
  addEmails?: ReadonlyArray<string>
  removeEmails?: ReadonlyArray<string>
  slackNotify?: boolean
}

export async function listGrants(
  db: Kysely<DB>,
  user: { id: string; email: string; workspaceId: string },
  shareableId: string,
): Promise<GrantListResult> {
  const owned = await findOwnedShareableForGrants(db, user, shareableId)
  if (!owned) return { kind: 'not-found' }
  return {
    kind: 'ok',
    grants: await loadGrantEntries(db, shareableId, user.email),
  }
}

export async function lookupGrantUsers(
  db: Kysely<DB>,
  user: { id: string; email: string; workspaceId: string },
  shareableId: string,
  emails: ReadonlyArray<string>,
): Promise<GrantLookupResult> {
  const owned = await findOwnedShareableForGrants(db, user, shareableId)
  if (!owned) return { kind: 'not-found' }

  const normalized = normalizeGrantEmails(emails, user.email)
  if (normalized.length === 0) return { kind: 'ok', entries: [] }

  return {
    kind: 'ok',
    entries: await resolveGrantUsersByEmail(db, normalized),
  }
}

export async function commitDialogChanges(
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
  payload: CommitDialogChangesPayload,
): Promise<CommitDialogChangesResult> {
  const result = await commitSharingChanges(db, user, shareableId, payload)
  if (result.kind === 'not-found') {
    const changed = await changeProjectAudience(db, user, shareableId, payload)
    return changed.kind === 'ok'
      ? {
          kind: 'ok',
          visibility: changed.visibility,
          grants: [],
          linkExpiresAt: null,
        }
      : changed
  }
  if (
    result.kind === 'invalid-visibility' ||
    result.kind === 'invalid-destination' ||
    result.kind === 'skill-link-unavailable'
  )
    return { kind: 'commit-failed' }
  return result
}

function companyAudience(
  payload: CommitDialogChangesPayload,
): CompanyVisibility | null {
  const { visibility, slackNotify: _slackNotify, ...others } = payload
  if (visibility !== 'project' && visibility !== 'workspace') return null
  return Object.values(others).every((value) => value === undefined)
    ? visibility
    : null
}

export async function changeProjectAudience(
  db: Kysely<DB>,
  user: Parameters<typeof commitDialogChanges>[1],
  shareableId: string,
  payload: CommitDialogChangesPayload,
): Promise<ChangeProjectAudienceResult> {
  const visibility = companyAudience(payload)
  if (!visibility) return { kind: 'not-found' }
  if (visibility === 'workspace' && !isOrgWorkspace(user))
    return { kind: 'workspace-unavailable' }
  const now = nowIso()
  const manageable = visibilityChangePredicate(
    sql<boolean>`shareables.id = ${shareableId}`,
    sql<boolean>`shareables.artifact_kind <> 'skill'`,
    projectAudienceManageableSql(user),
  )
  const results = await runD1BatchWithResults(
    db,
    visibilityChangedEvent(db, {
      actorUserId: user.id,
      to: visibility,
      changedAt: now,
      predicate: manageable,
    }).query,
    db
      .updateTable('shareables')
      .set({ visibility, link_expires_at: null, updated_at: now })
      .where(manageable),
  )
  if (batchMutationCount(results[1]) === 0) return { kind: 'not-found' }
  scheduleWorkspaceSearch(user.workspaceId)
  return { kind: 'ok', visibility }
}

export async function commitSharingChanges(
  db: Kysely<DB>,
  user: Parameters<typeof commitDialogChanges>[1],
  shareableId: string,
  payload: CommitDialogChangesPayload,
  projectEdit?: {
    title?: string
    projectId?: string
    inbox?: boolean
    adoptProjectAudience?: RawBuilder<boolean>
  },
): Promise<
  | CommitDialogChangesResult
  | { kind: 'invalid-visibility' }
  | { kind: 'invalid-destination' }
  | { kind: 'skill-link-unavailable' }
> {
  const owned = await findOwnedShareableForGrants(db, user, shareableId)
  if (!owned) return { kind: 'not-found' }

  let containerKind = owned.container_kind
  if (projectEdit?.projectId !== undefined) {
    if (owned.workspace_id !== user.workspaceId) return { kind: 'not-found' }
    const project = await db
      .selectFrom('artifact_containers')
      .select('kind')
      .where('id', '=', projectEdit.projectId)
      .where(
        projectEdit.inbox
          ? uploadPlacementSql(user, projectEdit.projectId)
          : projectPlacementSql(user, projectEdit.projectId),
      )
      .where('workspace_id', '=', owned.workspace_id)
      .where('kind', '=', projectEdit.inbox ? 'inbox' : 'project')
      .where('archived_at', 'is', null)
      .executeTakeFirst()
    if (!project) return { kind: 'invalid-destination' }
    containerKind = project.kind
  }
  if (
    projectEdit !== undefined &&
    payload.visibility === 'project' &&
    containerKind !== 'project'
  )
    return { kind: 'invalid-visibility' }

  const now = nowIso()

  const preserveVisibility =
    projectEdit !== undefined &&
    payload.visibility === undefined &&
    payload.linkExpiresAt === undefined
  let newVisibility = payload.visibility ?? owned.visibility
  if (
    !preserveVisibility &&
    newVisibility === 'workspace' &&
    !isOrgWorkspace(user)
  ) {
    return { kind: 'workspace-unavailable' }
  }
  newVisibility = visibilityForContainer(newVisibility, containerKind)
  if (!allowsVisibility(owned.artifact_kind, newVisibility))
    return { kind: 'skill-link-unavailable' }
  const linkWrite = preserveVisibility
    ? {
        kind: 'ok' as const,
        linkExpiresAt:
          containerKind === 'inbox' && owned.visibility === 'project'
            ? null
            : owned.link_expires_at,
      }
    : await resolveLinkSharingWrite(db, {
        workspaceId: owned.workspace_id,
        shareableId,
        currentVisibility: owned.visibility,
        currentLinkExpiresAt: owned.link_expires_at,
        nextVisibility: newVisibility,
        requestedLinkExpiresAt: payload.linkExpiresAt,
        now,
      })
  if (linkWrite.kind !== 'ok') return linkWrite

  const addEmails = normalizeGrantEmails(payload.addEmails ?? [], user.email)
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
    if (nextGrantEmails.size > allowedGrantCount) {
      return { kind: 'too-many-grants', limit: MAX_GRANT_EMAILS }
    }
  }
  if (await containsBotGrantEmail(db, addEmails)) {
    return { kind: 'bot-artifact-grant-unsupported' }
  }
  const ownerGrantEmail = normalizedEmail(user.email)
  const writesLinkVisibility =
    newVisibility === 'link' &&
    (newVisibility !== owned.visibility ||
      linkWrite.linkExpiresAt !== owned.link_expires_at)
  const projectMutationPredicate =
    projectEdit === undefined
      ? null
      : visibilityChangePredicate(
          sql<boolean>`shareables.id = ${shareableId}`,
          sql<boolean>`shareables.owner_user_id = ${user.id}`,
          sql<boolean>`shareables.workspace_id = ${owned.workspace_id}`,
          projectEdit.projectId === undefined
            ? sql<boolean>`1 = 1`
            : sql<boolean>`shareables.workspace_id = ${user.workspaceId}`,
          sql<boolean>`NOT ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), user.id)}`,
          projectEdit.projectId === undefined
            ? sql<boolean>`EXISTS (SELECT 1 FROM artifact_containers WHERE id = shareables.container_id AND kind = 'project')`
            : sql<boolean>`${projectEdit.inbox ? uploadPlacementSql(user, projectEdit.projectId) : projectPlacementSql(user, projectEdit.projectId)} AND EXISTS (SELECT 1 FROM artifact_containers WHERE id = ${projectEdit.projectId} AND workspace_id = shareables.workspace_id)`,
        )
  const attemptValues =
    writesLinkVisibility || addEmails.length > 0 || projectMutationPredicate
      ? await linkPublicationAttemptValues(db, {
          workspaceId: owned.workspace_id,
          shareableId,
          now,
        })
      : null
  const queries: Compilable<unknown>[] = []
  if (attemptValues) {
    queries.push(
      db.insertInto('link_publication_attempts').values({
        ...attemptValues,
        limit_applies: writesLinkVisibility ? attemptValues.limit_applies : 0,
        consumed: projectMutationPredicate
          ? sql<number>`EXISTS (SELECT 1 FROM shareables WHERE ${projectMutationPredicate})`
          : writesLinkVisibility
            ? 0
            : 1,
      }),
    )
    if (projectMutationPredicate) {
      // The existing sharing-batch assertion aborts and rolls back when final
      // placement or ownership no longer permits this edit. Run it before any
      // settings, placement, pins, events, or grants change in the same batch.
      queries.push(
        deleteUnconsumedLinkPublicationAttemptQuery(
          db,
          owned.workspace_id,
          shareableId,
        ),
      )
    }
  }
  if (projectEdit?.projectId !== undefined) {
    queries.push(
      db
        .deleteFrom('project_pins')
        .where('shareable_id', '=', shareableId)
        .where(
          sql<boolean>`EXISTS (SELECT 1 FROM shareables WHERE id = ${shareableId} AND container_id IS NOT ${projectEdit.projectId})`,
        ),
    )
  }
  if (
    projectMutationPredicate ||
    newVisibility !== owned.visibility ||
    linkWrite.linkExpiresAt !== owned.link_expires_at
  ) {
    const visibilityPredicate =
      projectMutationPredicate ??
      visibilityChangePredicate(sql<boolean>`id = ${shareableId}`)
    const adoption =
      preserveVisibility && !projectEdit?.inbox
        ? projectEdit?.adoptProjectAudience
        : undefined
    const visibilityEvent = visibilityChangedEvent(db, {
      actorUserId: user.id,
      to: preserveVisibility && projectEdit?.inbox ? 'private' : newVisibility,
      changedAt: now,
      predicate:
        preserveVisibility && projectEdit?.inbox
          ? sql<boolean>`${visibilityPredicate} AND visibility = 'project'`
          : visibilityPredicate,
    })
    queries.push(
      ...(!preserveVisibility || projectEdit?.inbox
        ? [visibilityEvent.query]
        : []),
      ...(adoption
        ? [
            visibilityChangedEvent(db, {
              actorUserId: user.id,
              to: 'project',
              changedAt: now,
              predicate: sql<boolean>`${visibilityPredicate} AND ${adoption}`,
            }).query,
          ]
        : []),
      db
        .updateTable('shareables')
        .set({
          visibility: preserveVisibility
            ? projectEdit?.inbox
              ? sql<Visibility>`CASE WHEN visibility = 'project' THEN 'private' ELSE visibility END`
              : adoption
                ? sql<Visibility>`CASE WHEN ${adoption} THEN 'project' ELSE visibility END`
                : sql<Visibility>`visibility`
            : newVisibility,
          link_expires_at: preserveVisibility
            ? projectEdit?.inbox
              ? sql<
                  string | null
                >`CASE WHEN visibility = 'project' THEN NULL ELSE link_expires_at END`
              : sql<string | null>`link_expires_at`
            : linkWrite.linkExpiresAt,
          updated_at: now,
          ...(projectEdit?.projectId !== undefined
            ? { container_id: projectEdit.projectId }
            : {}),
          ...(projectEdit?.title !== undefined
            ? {
                title_override: clipTitleOverride(projectEdit.title),
              }
            : {}),
        })
        .where(visibilityPredicate),
      projectSharedEventQuery(db, { shareableId, actorUserId: user.id }),
      ...(payload.slackNotify === false
        ? [dropSlackNotificationQuery(db, shareableId)]
        : []),
    )
    if (attemptValues && writesLinkVisibility) {
      queries.push(
        deleteUnconsumedLinkPublicationAttemptQuery(
          db,
          owned.workspace_id,
          shareableId,
        ),
      )
    }
  }
  if (removeEmails.length > 0) {
    queries.push(
      db
        .deleteFrom('shareable_grants')
        .where('shareable_id', '=', shareableId)
        .where(lowerEmail('granted_email'), 'in', removeEmails),
    )
  }
  if (
    ownerGrantEmail &&
    (!preserveVisibility ||
      payload.addEmails !== undefined ||
      payload.removeEmails !== undefined)
  ) {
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
        workspaceId: owned.workspace_id,
        shareableId,
        emails: addEmails,
      }),
    )
  }
  if (attemptValues) {
    queries.push(
      deleteLinkPublicationAttemptQuery(db, owned.workspace_id, shareableId),
    )
  }

  if (queries.length > 0) {
    try {
      await runD1Batch(db, ...queries)
    } catch (err) {
      if (isLinkPublicationError(err, 'link publication quota exceeded')) {
        return await buildLinkPublishRateLimitFailure(db, {
          workspaceId: owned.workspace_id,
          refusedShareableId: shareableId,
          now,
        })
      }
      if (isLinkPublicationError(err, 'link publication mutation missing')) {
        if (projectEdit) {
          if (!(await findOwnedShareableForGrants(db, user, shareableId)))
            return { kind: 'not-found' }
          return projectEdit.projectId === undefined
            ? { kind: 'invalid-visibility' }
            : { kind: 'invalid-destination' }
        }
        return { kind: 'commit-failed' }
      }
      if (
        addEmails.length > 0 &&
        hasConstraintConflictMessage(
          err,
          /link_publication_all_requested_grants_present/i,
        )
      ) {
        return { kind: 'too-many-grants', limit: MAX_GRANT_EMAILS }
      }
      return { kind: 'commit-failed' }
    }
  }
  scheduleWorkspaceSearch(owned.workspace_id)
  return {
    kind: 'ok',
    visibility: newVisibility,
    grants: await loadGrantEntries(db, shareableId, user.email),
    linkExpiresAt: linkWrite.linkExpiresAt,
  }
}

export async function containsBotGrantEmail(
  db: Kysely<DB>,
  emails: ReadonlyArray<string>,
): Promise<boolean> {
  if (emails.length === 0) return false
  const row = await db
    .selectFrom('users')
    .select('id')
    .where('kind', '=', 'bot')
    .where(
      sql<boolean>`lower(email) IN (${sql.join(emails.map((email) => sql`${email.toLowerCase()}`))})`,
    )
    .executeTakeFirst()
  return row !== undefined
}

async function findOwnedShareableForGrants(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareableId: string,
) {
  return (
    (await ownedShareables(db, user.id)
      .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
      .select([
        'shareables.id',
        'shareables.workspace_id',
        'shareables.artifact_kind',
        'shareables.visibility',
        'shareables.link_expires_at',
        'c.kind as container_kind',
      ])
      .where('shareables.id', '=', shareableId)
      .executeTakeFirst()) ?? null
  )
}

async function loadGrantEntries(
  db: Kysely<DB>,
  shareableId: string,
  ownerEmail?: string | null,
): Promise<GrantEntry[]> {
  const normalizedOwnerEmail = normalizedEmail(ownerEmail)
  const rows = await db
    .selectFrom('shareable_grants as g')
    .leftJoin('users as u', (join) =>
      join.on(
        sql<boolean>`${lowerEmail('u.email')} = ${lowerEmail('g.granted_email')}`,
      ),
    )
    .select([
      'g.granted_email',
      'g.granted_at',
      'u.id as user_id',
      'u.name as user_name',
      'u.image as user_image',
      'u.kind as user_kind',
    ])
    .where('g.shareable_id', '=', shareableId)
    .$if(normalizedOwnerEmail !== null, (qb) =>
      qb.where(lowerEmail('g.granted_email'), '!=', normalizedOwnerEmail!),
    )
    .orderBy('g.granted_at', 'asc')
    .orderBy('g.granted_email', 'asc')
    .execute()

  return rows.map((row) => ({
    email: row.granted_email,
    grantedAt: row.granted_at,
    user: row.user_id
      ? {
          id: row.user_id,
          name: row.user_name,
          image: row.user_image,
          kind: row.user_kind ?? undefined,
        }
      : null,
  }))
}

export async function loadGrantEmails(
  db: Kysely<DB>,
  shareableId: string,
  ownerEmail?: string | null,
): Promise<string[]> {
  const normalizedOwnerEmail = normalizedEmail(ownerEmail)
  const rows = await db
    .selectFrom('shareable_grants')
    .select('granted_email')
    .where('shareable_id', '=', shareableId)
    .$if(normalizedOwnerEmail !== null, (qb) =>
      qb.where(lowerEmail('granted_email'), '!=', normalizedOwnerEmail!),
    )
    .execute()

  return rows
    .map((row) => normalizedEmail(row.granted_email))
    .filter((email): email is string => email !== null)
}

export function insertGrantEmailsWithinLimitQuery({
  shareableId,
  emails,
  grantedBy,
  grantedAt,
  ownerEmail,
  limit,
}: {
  shareableId: string
  emails: ReadonlyArray<string>
  grantedBy: string
  grantedAt: string
  ownerEmail?: string | null
  limit: number
}): Compilable<unknown> {
  const normalizedOwnerEmail = normalizedEmail(ownerEmail)
  const ownerFilter = normalizedOwnerEmail
    ? 'AND lower(granted_email) != ?'
    : ''
  const parameters: unknown[] = [
    ...emails,
    shareableId,
    ...(normalizedOwnerEmail ? [normalizedOwnerEmail] : []),
    shareableId,
    limit,
    shareableId,
    grantedAt,
    grantedBy,
    shareableId,
    shareableId,
    grantedAt,
    grantedBy,
  ]
  return {
    compile: () =>
      ({
        sql: `
    WITH proposed(granted_email) AS (
      VALUES ${emails.map(() => '(?)').join(', ')}
    ),
    current_count(c) AS (
      SELECT COUNT(*)
      FROM shareable_grants
      WHERE shareable_id = ?
      ${ownerFilter}
    ),
    new_count(c) AS (
      SELECT COUNT(*)
      FROM proposed AS p
      WHERE NOT EXISTS (
        SELECT 1
        FROM shareable_grants AS g
        WHERE g.shareable_id = ?
          AND lower(g.granted_email) = p.granted_email
      )
    ),
    limit_check(ok) AS (
      SELECT (SELECT c FROM current_count) + (SELECT c FROM new_count) <= ?
    )
    INSERT OR IGNORE INTO shareable_grants (
      shareable_id,
      granted_email,
      granted_at,
      granted_by
    )
    SELECT ?, p.granted_email, ?, ?
    FROM proposed AS p
    WHERE (SELECT ok FROM limit_check)
      AND NOT EXISTS (
        SELECT 1
        FROM shareable_grants AS existing_grant
        WHERE existing_grant.shareable_id = ?
          AND lower(existing_grant.granted_email) = p.granted_email
      )
    UNION ALL
    SELECT ?, NULL, ?, ?
    WHERE NOT (SELECT ok FROM limit_check)
  `,
        parameters,
      }) as unknown as ReturnType<Compilable<unknown>['compile']>,
  }
}

export function assertRequestedGrantEmailsQuery({
  workspaceId,
  shareableId,
  emails,
}: {
  workspaceId: string
  shareableId: string
  emails: ReadonlyArray<string>
}): Compilable<unknown> {
  return {
    compile: () =>
      ({
        sql: `
      WITH requested(granted_email) AS (
        VALUES ${emails.map(() => '(?)').join(', ')}
      )
      UPDATE link_publication_attempts
      SET requested_grants_present = NOT EXISTS (
        SELECT 1
        FROM requested
        WHERE NOT EXISTS (
          SELECT 1
          FROM shareable_grants AS grant_row
          WHERE grant_row.shareable_id = link_publication_attempts.shareable_id
            AND lower(grant_row.granted_email) = requested.granted_email
        )
      )
      WHERE workspace_id = ?
        AND shareable_id = ?
    `,
        parameters: [...emails, workspaceId, shareableId],
      }) as unknown as ReturnType<Compilable<unknown>['compile']>,
  }
}

export function normalizeGrantEmails(
  emails: ReadonlyArray<string>,
  ownerEmail?: string | null,
): string[] {
  const normalizedOwnerEmail = normalizedEmail(ownerEmail)
  const result = new Set<string>()
  for (const email of emails) {
    const normalized = normalizeGrantEmail(email)
    if (normalized.length > 0 && normalized !== normalizedOwnerEmail) {
      result.add(normalized)
    }
  }
  return Array.from(result)
}
