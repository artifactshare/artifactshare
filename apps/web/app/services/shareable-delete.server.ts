import {
  type PublisherAuthority,
  isPublisherArtifact,
  publisherArtifactSql,
} from '~/services/publisher-scope.server'
import { type Kysely, type Compilable, sql, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import {
  isWorkspaceAccessRevoked,
  workspaceAccessRevokedSql,
} from '~/modules/access'
import { isBotOwnedArtifactAdmin } from './shareable-write-access.server'
import { nowIso } from '~/lib/datetime'
import {
  releasedObjectBytes,
  OBJECT_REFERENCE_CHUNK,
  unreferencedObjectKeys,
} from './physical-storage.server'
import { nanoid } from 'nanoid'
import { runD1BatchWithResults } from '~/lib/d1-batch.server'
import { scheduleWorkspaceSearch } from './search-index/schedule.server'
import { chunkArray } from '~/lib/chunk-array'
import { deleteArtifacts } from './storage.server'
import { env } from 'cloudflare:workers'
import { normalizedEmail } from '~/lib/grant-emails'
import {
  projectContainerEditAuthoritySql,
  canEditProjectContainer,
} from './projects.server'
import { lowerEmail } from '~/lib/grant-emails.server'
import { isExternalPostingEnabledForWorkspace } from '~/services/project-external-posting.server'

export type DeleteShareableResult =
  | { kind: 'ok' }
  | { kind: 'not-found' }
  | { kind: 'delete-failed' }

type ShareableDeleteActor = {
  id: string
  email?: string | null
  emailVerified: boolean
  workspaceId: string
}

/**
 * What the caller is allowed to delete. A publisher client can only reach its
 * own artifacts, so it never also carries the project-manager fallback; the
 * pair of optional flags this replaces could say otherwise, and the body then
 * quietly forced the manager flag off.
 */
type ShareableDeleteAuthority =
  | { kind: 'owner' }
  | { kind: 'owner-or-project-manager' }
  | { kind: 'publisher'; publisher: PublisherAuthority }

/** Delete as the artifact's owner, or as the admin of a bot that owns it. */
export function deleteShareable(
  db: Kysely<DB>,
  user: ShareableDeleteActor,
  shareableId: string,
  options?: { publisherAuthority?: PublisherAuthority },
): Promise<DeleteShareableResult> {
  return deleteShareableWithAuthority(
    db,
    user,
    shareableId,
    options?.publisherAuthority
      ? { kind: 'publisher', publisher: options.publisherAuthority }
      : { kind: 'owner' },
  )
}

/**
 * Delete from a surface that lets a manager of the project the artifact sits
 * in remove a member's artifact. The owner and a bot admin still delete
 * through this path; it only adds the manager as a fallback when they are
 * neither.
 */
export function deleteShareableAllowingProjectManager(
  db: Kysely<DB>,
  user: ShareableDeleteActor,
  shareableId: string,
): Promise<DeleteShareableResult> {
  return deleteShareableWithAuthority(db, user, shareableId, {
    kind: 'owner-or-project-manager',
  })
}

async function deleteShareableWithAuthority(
  db: Kysely<DB>,
  user: ShareableDeleteActor,
  shareableId: string,
  authority: ShareableDeleteAuthority,
): Promise<DeleteShareableResult> {
  const publisherAuthority =
    authority.kind === 'publisher' ? authority.publisher : undefined
  const allowManagerDelete = authority.kind === 'owner-or-project-manager'
  const shareable = await db
    .selectFrom('shareables')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id as id',
      'shareables.workspace_id as workspace_id',
      'shareables.owner_user_id as owner_user_id',
      'shareables.container_id as container_id',
      'shareables.visibility as visibility',
      'shareables.name as name',
      'c.kind as container_kind',
    ])
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }

  if (
    publisherAuthority &&
    !(await isPublisherArtifact(db, user.id, publisherAuthority, shareableId))
  )
    return { kind: 'not-found' }
  const isOwner =
    shareable.owner_user_id === user.id &&
    !(await isWorkspaceAccessRevoked(db, shareable.workspace_id, user.id))
  let authorized = isOwner
  if (!authorized) {
    authorized = await isBotOwnedArtifactAdmin(
      db,
      user,
      shareable.owner_user_id,
    )
  }
  if (
    !authorized &&
    allowManagerDelete &&
    shareable.container_kind === 'project' &&
    shareable.container_id !== null
  ) {
    authorized = await canManagerDeleteProjectShareable(db, user, {
      shareableId: shareable.id,
      projectContainerId: shareable.container_id,
      projectWorkspaceId: shareable.workspace_id,
      visibility: shareable.visibility,
    })
  }
  if (!authorized) return { kind: 'not-found' }

  const [versions, versionFiles] = await Promise.all([
    db
      .selectFrom('versions')
      .select(['r2_key', 'size_bytes'])
      .where('shareable_id', '=', shareableId)
      .execute(),
    db
      .selectFrom('versions')
      .innerJoin('version_files', 'version_files.version_id', 'versions.id')
      .select('version_files.r2_key')
      .where('versions.shareable_id', '=', shareableId)
      .execute(),
  ])

  // Commit D1 first. If R2 cleanup fails afterwards we leak orphan keys, but
  // the user-visible state (DB) stays consistent. Reversing the order would
  // either leave a row pointing at deleted R2 content, or — when the DB batch
  // fails after R2 succeeds — surface a delete-failed error while content is
  // already gone.
  //
  // Compute newly unreferenced object bytes in the deletion batch
  // rather than the pre-fetched totalSize, so concurrent deletes for the
  // same shareable can't double-debit: the second batch sees no rows (cascade
  // already cleared versions) and subtracts nothing. The delete-event insert is
  // likewise gated on the shareable still existing (INSERT ... SELECT WHERE
  // id = X), so a concurrent delete that already removed the row yields no
  // duplicate audit row.
  const now = nowIso()
  const deleteGuard = shareableDeleteAuthoritySql(user, {
    shareableId,
    ownerUserId: shareable.owner_user_id,
    workspaceId: shareable.workspace_id,
    containerId: shareable.container_id,
    allowManagerDelete,
    publisherAuthority,
  })
  const batch: Compilable<unknown>[] = [
    db
      .updateTable('workspaces')
      .set({
        storage_used_bytes: sql<number>`MAX(storage_used_bytes - ${releasedObjectBytes(db.selectFrom('versions').select('id').where('shareable_id', '=', shareableId))}, 0)`,
        storage_updated_at: now,
      })
      .where(
        'id',
        '=',
        db
          .selectFrom('shareables')
          .select('shareables.workspace_id')
          .where(deleteGuard),
      ),
  ]
  if (
    shareable.container_kind === 'project' &&
    shareable.container_id !== null
  ) {
    batch.push(
      db
        .insertInto('audit_events')
        .columns([
          'id',
          'workspace_id',
          'actor_user_id',
          'action',
          'subject_type',
          'subject_id',
          'detail',
          'created_at',
        ])
        .expression((eb) =>
          eb
            .selectFrom('shareables')
            .where(deleteGuard)
            .select([
              eb.val(nanoid(16)).as('id'),
              'shareables.workspace_id',
              eb.val(user.id).as('actor_user_id'),
              eb.val('artifact.delete').as('action'),
              eb.val('shareable').as('subject_type'),
              'shareables.id as subject_id',
              sql<string>`json_object(
                'name', shareables.name,
                'project_container_id', shareables.container_id,
                'owner_user_id', shareables.owner_user_id
              )`.as('detail'),
              eb.val(now).as('created_at'),
            ]),
        ),
    )
  }
  const deleteIndex = batch.length
  batch.push(db.deleteFrom('shareables').where(deleteGuard).returning('id'))
  let batchResults: unknown[]
  try {
    batchResults = await runD1BatchWithResults(db, ...batch)
  } catch {
    return { kind: 'delete-failed' }
  }
  const receipt = deleteMutationReceipt(batchResults[deleteIndex], shareableId)
  if (receipt === 'missing') return { kind: 'not-found' }
  if (receipt === 'invalid') return { kind: 'delete-failed' }

  scheduleWorkspaceSearch(shareable.workspace_id)
  const allKeys = Array.from(
    new Set([
      ...versions.map((v) => v.r2_key),
      ...versionFiles.map((f) => f.r2_key),
    ]),
  )
  for (const keys of chunkArray(allKeys, OBJECT_REFERENCE_CHUNK)) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- chunks run one at a time to bound D1 query parameters and R2 delete load
      const unreferenced = await unreferencedObjectKeys(db, keys)
      await deleteArtifacts(env.BUCKET, unreferenced)
    } catch (err) {
      for (const key of keys) {
        console.error('r2_orphan_after_delete', {
          shareable_id: shareableId,
          r2_key: key,
          err,
        })
      }
    }
  }

  return { kind: 'ok' }
}

export function shareableDeleteAuthoritySql(
  user: {
    id: string
    email?: string | null
    emailVerified: boolean
    workspaceId: string
  },
  target: {
    shareableId: string
    ownerUserId: string
    workspaceId: string
    containerId: string | null
    allowManagerDelete: boolean
    publisherAuthority?: PublisherAuthority
  },
): RawBuilder<boolean> {
  if (target.publisherAuthority)
    return sql<boolean>`shareables.id = ${target.shareableId} AND shareables.container_id IS ${target.containerId} AND ${publisherArtifactSql(user.id, target.publisherAuthority)}`
  const managerEmail = user.emailVerified
    ? normalizedEmail(user.email ?? '')
    : null
  const managerAuthority = target.allowManagerDelete
    ? sql<boolean>`
      EXISTS (
        SELECT 1
        FROM workspaces delete_manager_workspace
        WHERE delete_manager_workspace.id = shareables.workspace_id
          AND delete_manager_workspace.plan != 'free'
          AND delete_manager_workspace.external_posting_enabled = 1
      )
      AND ${projectContainerEditAuthoritySql(
        target.workspaceId,
        target.containerId ?? '',
        {
          id: user.id,
          email: user.email ?? '',
          emailVerified: user.emailVerified,
        },
        { managerRoleEnabled: true },
      )}
      AND (
        shareables.visibility = 'project'
        OR (
          ${managerEmail} IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM shareable_grants delete_manager_grant
            WHERE delete_manager_grant.shareable_id = shareables.id
              AND ${lowerEmail('delete_manager_grant.granted_email')} = ${managerEmail}
          )
        )
      )`
    : sql<boolean>`0 = 1`
  return sql<boolean>`
    shareables.id = ${target.shareableId}
    AND shareables.owner_user_id = ${target.ownerUserId}
    AND shareables.workspace_id = ${target.workspaceId}
    AND shareables.container_id IS ${target.containerId}
    AND (
      (
        shareables.owner_user_id = ${user.id}
        AND NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          user.id,
        )}
      )
      OR (
        EXISTS (
          SELECT 1
          FROM users delete_owner_bot
          WHERE delete_owner_bot.id = shareables.owner_user_id
            AND delete_owner_bot.kind = 'bot'
            AND delete_owner_bot.workspace_id = ${user.workspaceId}
        )
        AND EXISTS (
          SELECT 1
          FROM workspace_members delete_bot_admin
          WHERE delete_bot_admin.workspace_id = ${user.workspaceId}
            AND delete_bot_admin.user_id = ${user.id}
            AND delete_bot_admin.role IN ('owner', 'admin')
            AND delete_bot_admin.status = 'active'
        )
      )
      OR (${managerAuthority})
    )`
}

function deleteMutationReceipt(
  result: unknown,
  expectedId: string,
): 'deleted' | 'missing' | 'invalid' {
  if (Array.isArray(result)) {
    return result.some(
      (row) =>
        row !== null &&
        typeof row === 'object' &&
        (row as { id?: unknown }).id === expectedId,
    )
      ? 'deleted'
      : 'missing'
  }
  if (!result || typeof result !== 'object') return 'invalid'
  const d1 = result as {
    success?: unknown
    results?: unknown
    meta?: { changes?: unknown }
  }
  if (d1.success !== true || !Array.isArray(d1.results)) return 'invalid'
  const changed = Number(d1.meta?.changes)
  const returned = d1.results.some(
    (row) =>
      row !== null &&
      typeof row === 'object' &&
      (row as { id?: unknown }).id === expectedId,
  )
  if (changed > 0 && returned) return 'deleted'
  if (changed === 0 && !returned) return 'missing'
  return 'invalid'
}

async function canManagerDeleteProjectShareable(
  db: Kysely<DB>,
  user: { id: string; email?: string | null; emailVerified: boolean },
  target: {
    shareableId: string
    projectContainerId: string
    projectWorkspaceId: string
    visibility: string
  },
): Promise<boolean> {
  if (
    !(await isExternalPostingEnabledForWorkspace(db, target.projectWorkspaceId))
  ) {
    return false
  }

  const email = user.email ?? ''
  const canManage = await canEditProjectContainer(
    db,
    target.projectWorkspaceId,
    target.projectContainerId,
    { id: user.id, email, emailVerified: user.emailVerified },
    { managerRoleEnabled: true },
  )
  if (!canManage) return false

  if (target.visibility === 'project') return true

  const normalized = normalizedEmail(email)
  if (!normalized) return false
  const granted = await db
    .selectFrom('shareable_grants')
    .select('shareable_id')
    .where('shareable_id', '=', target.shareableId)
    .where(lowerEmail('granted_email'), '=', normalized)
    .executeTakeFirst()
  return granted !== undefined
}
