import { type Kysely, type RawBuilder, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { lowerEmail } from '~/lib/grant-emails.server'
import {
  isActiveShareableOwner,
  isWorkspaceAccessRevoked,
  workspaceAccessRevokedSql,
} from './facts'
import { isPublisherArtifact, publisherArtifactSql } from './publisher'
import { isAgentPublishableDestination, uploadPlacementSql } from './placement'
import {
  activeWorkspaceAdminSql,
  isTeamWorkspaceAdmin,
  workspaceAdminQuery,
} from './workspace-admin'

export async function isBotOwnedArtifactAdmin(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  ownerUserId: string,
): Promise<boolean> {
  const owner = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', ownerUserId)
    .where('kind', '=', 'bot')
    .where('workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
  if (!owner) return false
  const admin = await workspaceAdminQuery(
    db,
    user.id,
    user.workspaceId,
  ).executeTakeFirst()
  return Boolean(admin)
}

export async function hasShareableOwnerAuthority(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareable: { owner_user_id: string; workspace_id: string },
): Promise<boolean> {
  return (
    (await isActiveShareableOwner(db, shareable, user.id)) ||
    (await isBotOwnedArtifactAdmin(db, user, shareable.owner_user_id))
  )
}

async function lookupWritableShareable(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    email?: string | null
    emailVerified?: boolean
  },
  shareableId: string,
  authority: CliAuthority | null,
  access: 'collaboration' | 'version' = 'collaboration',
) {
  const shareable = await db
    .selectFrom('shareables')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.workspace_id',
      'shareables.owner_user_id',
      'shareables.current_version_id',
      'shareables.artifact_kind',
      'shareables.visibility',
      'shareables.container_id',
      'c.kind as container_kind',
      'c.base_visibility as container_base_visibility',
      'c.created_by_id as container_created_by_id',
      'c.archived_at as container_archived_at',
    ])
    .where('shareables.id', '=', shareableId)
    .$if(authority?.kind === 'agent', (q) =>
      q.where(writableShareableSql(user, authority, access)),
    )
    .executeTakeFirst()
  if (!shareable) return null
  if (authority?.kind === 'publisher')
    return access === 'version' &&
      (await isPublisherArtifact(db, user.id, authority, shareableId))
      ? shareable
      : null
  const writeAuthority = cliWriteAuthority(authority)
  if (writeAuthority === 'denied') return null
  if (writeAuthority) {
    if (
      !['workspace', 'project'].includes(shareable.visibility) ||
      shareable.container_kind !== 'project' ||
      shareable.container_archived_at !== null ||
      !(await isAgentPublishableDestination(
        db,
        { id: user.id, workspaceId: user.workspaceId, email: user.email ?? '' },
        writeAuthority,
        shareable.container_id,
      ))
    ) {
      return null
    }
    return shareable
  }
  if (await isActiveShareableOwner(db, shareable, user.id)) {
    return shareable
  }
  if (user.workspaceId !== shareable.workspace_id) {
    if (access !== 'version' || !user.email || !user.emailVerified) return null
    const externalGrant = await db
      .selectFrom('shareable_grants as external_grant')
      .innerJoin('users as external_user', (join) =>
        join
          .on('external_user.id', '=', user.id)
          .on('external_user.kind', '=', 'human')
          .on('external_user.email_verified', '=', 1),
      )
      .select('external_grant.shareable_id')
      .where('external_grant.shareable_id', '=', shareableId)
      .where(
        lowerEmail('external_grant.granted_email'),
        '=',
        user.email.toLowerCase(),
      )
      .where(lowerEmail('external_user.email'), '=', user.email.toLowerCase())
      .executeTakeFirst()
    return externalGrant ? shareable : null
  }

  const member = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('workspace_members.user_id')
    .where('workspace_members.workspace_id', '=', shareable.workspace_id)
    .where('workspace_members.user_id', '=', user.id)
    .where('workspace_members.status', '=', 'active')
    .where('users.kind', '=', 'human')
    .executeTakeFirst()
  if (!member) return null
  const workspaceAccessRevoked = await isWorkspaceAccessRevoked(
    db,
    shareable.workspace_id,
    user.id,
  )
  if (
    shareable.visibility === 'workspace' &&
    !workspaceAccessRevoked &&
    (shareable.container_kind !== 'project' ||
      shareable.container_archived_at === null)
  )
    return shareable
  if (
    shareable.visibility !== 'project' ||
    shareable.container_kind !== 'project' ||
    shareable.container_archived_at !== null
  ) {
    return null
  }
  if (
    (!workspaceAccessRevoked &&
      (shareable.container_base_visibility === 'workspace' ||
        shareable.container_created_by_id === user.id)) ||
    (await isTeamWorkspaceAdmin(db, user, shareable.workspace_id))
  ) {
    return shareable
  }
  if (!user.email || !user.emailVerified) return null
  const projectMember = await db
    .selectFrom('project_share_defaults')
    .select('id')
    .where('project_container_id', '=', shareable.container_id!)
    .where(lowerEmail('email'), '=', user.email.toLowerCase())
    .executeTakeFirst()
  return projectMember ? shareable : null
}

const WRITABLE: unique symbol = Symbol('writable shareable')

type WritableShareableRow = NonNullable<
  Awaited<ReturnType<typeof lookupWritableShareable>>
>

export type WritableShareable = WritableShareableRow & {
  readonly [WRITABLE]: true
}

export async function findWritableShareable(
  ...args: Parameters<typeof lookupWritableShareable>
): Promise<WritableShareable | null> {
  const row = await lookupWritableShareable(...args)
  return row ? Object.assign(row, { [WRITABLE]: true as const }) : null
}

export function writableShareableSql(
  user: {
    id: string
    workspaceId: string
    email?: string | null
    emailVerified?: boolean
  },
  authority: CliAuthority | null,
  access: 'collaboration' | 'version' = 'collaboration',
): RawBuilder<boolean> {
  if (authority?.kind === 'publisher')
    return access === 'version'
      ? publisherArtifactSql(user.id, authority)
      : sql<boolean>`0 = 1`
  const writeAuthority = cliWriteAuthority(authority)
  if (writeAuthority === 'denied') return sql<boolean>`0 = 1`
  if (writeAuthority) {
    return sql<boolean>`shareables.workspace_id = ${writeAuthority.workspaceId}
      AND shareables.visibility IN ('workspace', 'project')
      AND ${uploadPlacementSql(user, sql.ref('shareables.container_id'), authority)}`
  }
  const verifiedEmail = user.emailVerified
    ? (user.email?.toLowerCase() ?? '')
    : ''
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    sql.ref('shareables.workspace_id'),
    user.id,
  )
  const externalGrant =
    access === 'version'
      ? sql<boolean>`
      OR (
        shareables.workspace_id != ${user.workspaceId}
        AND ${verifiedEmail} <> ''
        AND EXISTS (
          SELECT 1 FROM users writable_external_user
          WHERE writable_external_user.id = ${user.id}
            AND writable_external_user.kind = 'human'
            AND writable_external_user.email_verified = 1
            AND lower(writable_external_user.email) = ${verifiedEmail}
        )
        AND EXISTS (
          SELECT 1 FROM shareable_grants writable_external_grant
          WHERE writable_external_grant.shareable_id = shareables.id
            AND lower(writable_external_grant.granted_email) = ${verifiedEmail}
        )
        AND EXISTS (
          SELECT 1 FROM workspaces writable_external_workspace
          WHERE writable_external_workspace.id = shareables.workspace_id
            AND writable_external_workspace.plan != 'free'
            AND writable_external_workspace.external_posting_enabled = 1
        )
      )`
      : sql<boolean>``
  return sql<boolean>`
    ((shareables.owner_user_id = ${user.id}
      AND NOT ${workspaceAccessRevoked})
    OR (
      shareables.workspace_id = ${user.workspaceId}
      AND EXISTS (
        SELECT 1 FROM workspace_members writable_member
        JOIN users writable_user ON writable_user.id = writable_member.user_id
        WHERE writable_member.workspace_id = shareables.workspace_id
          AND writable_member.user_id = ${user.id}
          AND writable_member.status = 'active'
          AND writable_user.kind = 'human'
      )
      AND (
        (
          shareables.visibility = 'workspace'
          AND NOT ${workspaceAccessRevoked}
          AND NOT EXISTS (
            SELECT 1 FROM artifact_containers archived_project
            WHERE archived_project.id = shareables.container_id
              AND archived_project.kind = 'project'
              AND archived_project.archived_at IS NOT NULL
          )
        )
        OR (
          shareables.visibility = 'project'
          AND EXISTS (
            SELECT 1 FROM artifact_containers writable_project
            WHERE writable_project.id = shareables.container_id
              AND writable_project.kind = 'project'
              AND writable_project.archived_at IS NULL
              AND (
                (
                  NOT ${workspaceAccessRevoked}
                  AND (
                    writable_project.base_visibility = 'workspace'
                    OR writable_project.created_by_id = ${user.id}
                  )
                )
                OR ${activeWorkspaceAdminSql({
                  workspaceId: sql.ref('shareables.workspace_id'),
                  userId: user.id,
                  teamPlanOnly: true,
                })}
                OR EXISTS (
                  SELECT 1 FROM project_share_defaults writable_grant
                  WHERE writable_grant.project_container_id = writable_project.id
                    AND lower(writable_grant.email) = ${verifiedEmail}
                    AND ${verifiedEmail} <> ''
                )
              )
          )
        )
      )
    )${externalGrant})`
}

export function ownedShareables(db: Kysely<DB>, userId: string) {
  return db
    .selectFrom('shareables')
    .where('shareables.owner_user_id', '=', userId)
    .where(
      sql<boolean>`NOT ${workspaceAccessRevokedSql(
        sql.ref('shareables.workspace_id'),
        userId,
      )}`,
    )
}

export function writableShareables(
  db: Kysely<DB>,
  user: Parameters<typeof writableShareableSql>[0],
  authority: CliAuthority | null,
  access: 'collaboration' | 'version' = 'collaboration',
) {
  return db
    .selectFrom('shareables')
    .where(writableShareableSql(user, authority, access))
}
