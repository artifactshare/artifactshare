import { type Kysely, type RawBuilder, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { isActiveShareableOwner, isWorkspaceAccessRevoked } from './facts'
import { workspaceAccessRevokedSql } from './revocation'
import { isPublisherArtifact, publisherArtifactSql } from './publisher'
import { isAgentPublishableDestination, uploadPlacementSql } from './placement'
import { projectActionAllowedSql } from './roles'
import { activeWorkspaceAdminSql, workspaceAdminQuery } from './workspace-admin'

type Writer = {
  id: string
  workspaceId: string
  email?: string | null
  emailVerified?: boolean
}

function projectWriteSql(containerAlias: string, user: Writer) {
  return projectActionAllowedSql(
    containerAlias,
    {
      id: user.id,
      email: user.email ?? '',
      emailVerified: user.emailVerified ?? false,
    },
    'artifact.write',
  )
}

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

export function skillWriterSql(user: {
  id: string
  workspaceId: string
}): RawBuilder<boolean> {
  return skillAuthoritySql(user, 'write')
}

export function skillMaintainerManagerSql(user: {
  id: string
  workspaceId: string
}): RawBuilder<boolean> {
  return skillAuthoritySql(user, 'manage-maintainers')
}

function skillAuthoritySql(
  user: { id: string; workspaceId: string },
  action: 'write' | 'manage-maintainers',
): RawBuilder<boolean> {
  const maintainer =
    action === 'write'
      ? sql`OR EXISTS (
          SELECT 1 FROM skill_maintainers
          WHERE skill_maintainers.skill_shareable_id = shareables.id
            AND skill_maintainers.user_id = ${user.id}
        )`
      : sql``
  return sql<boolean>`(
    NOT ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), user.id)}
    AND (
      shareables.owner_user_id = ${user.id}
      OR (
        shareables.workspace_id = ${user.workspaceId}
        AND EXISTS (
          SELECT 1 FROM workspace_members skill_writer
          WHERE skill_writer.workspace_id = shareables.workspace_id
            AND skill_writer.user_id = ${user.id}
            AND skill_writer.status = 'active'
            AND (
              skill_writer.role IN ('owner', 'admin')
              ${maintainer}
            )
        )
      )
    )
  )`
}

export async function hasShareableOwnerAuthority(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareable: {
    id: string
    artifact_kind: string
    owner_user_id: string
    workspace_id: string
  },
): Promise<boolean> {
  if (shareable.artifact_kind === 'skill')
    return Boolean(
      await db
        .selectFrom('shareables')
        .select('shareables.id')
        .where('shareables.id', '=', shareable.id)
        .where(skillWriterSql(user))
        .executeTakeFirst(),
    )
  return (
    (await isActiveShareableOwner(db, shareable, user.id)) ||
    (await isBotOwnedArtifactAdmin(db, user, shareable.owner_user_id))
  )
}

async function lookupWritableShareable(
  db: Kysely<DB>,
  user: Writer,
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
      'c.archived_at as container_archived_at',
    ])
    .where('shareables.id', '=', shareableId)
    .where(
      sql<boolean>`(shareables.artifact_kind <> 'skill' OR ${skillWriterSql(user)})`,
    )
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
  if (shareable.artifact_kind === 'skill') return shareable
  if (await isActiveShareableOwner(db, shareable, user.id)) {
    return shareable
  }
  if (user.workspaceId !== shareable.workspace_id) return null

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
  const project = await db
    .selectFrom('artifact_containers as writable_project')
    .select('writable_project.id')
    .where('writable_project.id', '=', shareable.container_id!)
    .where(projectWriteSql('writable_project', user))
    .executeTakeFirst()
  return project ? shareable : null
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
  user: Writer,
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
      AND ${uploadPlacementSql(user, sql.ref('shareables.container_id'), authority)}
      AND (shareables.artifact_kind <> 'skill' OR ${skillWriterSql(user)})`
  }
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    sql.ref('shareables.workspace_id'),
    user.id,
  )
  return sql<boolean>`
    ((shareables.artifact_kind = 'skill' AND ${skillWriterSql(user)})
    OR (shareables.artifact_kind <> 'skill' AND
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
              AND ${projectWriteSql('writable_project', user)}
          )
        )
      )
    ))))`
}

export function heldShareable(
  db: Kysely<DB>,
  held: { id: string; ownerUserId: string; containerId: string },
) {
  return db
    .selectFrom('shareables')
    .select('shareables.id')
    .where('shareables.id', '=', held.id)
    .where('shareables.owner_user_id', '=', held.ownerUserId)
    .where('shareables.container_id', '=', held.containerId)
}

export async function shareableOwnerId(
  db: Kysely<DB>,
  shareableId: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('shareables')
    .select('shareables.owner_user_id')
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  return row?.owner_user_id ?? null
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

export function movableShareableSql(user: Writer): RawBuilder<boolean> {
  return sql<boolean>`(
    ${writableShareableSql(user, null)}
    OR ${activeWorkspaceAdminSql({
      workspaceId: sql.ref('shareables.workspace_id'),
      userId: user.id,
    })}
  )`
}

export function projectAudienceManageableSql(
  user: Writer,
): RawBuilder<boolean> {
  const actor = {
    id: user.id,
    email: user.email ?? '',
    emailVerified: user.emailVerified ?? false,
  }
  return sql<boolean>`(
    shareables.visibility IN ('project', 'workspace') AND EXISTS (
      SELECT 1 FROM artifact_containers audience_project
      WHERE audience_project.id = shareables.container_id
        AND audience_project.kind = 'project'
        AND audience_project.archived_at IS NULL
        AND ${projectActionAllowedSql('audience_project', actor, 'project.changeOthersAudience')}
    )
  )`
}

export async function canManageProjectAudience(
  db: Kysely<DB>,
  user: Writer,
  shareableId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('shareables')
    .select('shareables.id')
    .where('shareables.id', '=', shareableId)
    .where('shareables.artifact_kind', '<>', 'skill')
    .where(projectAudienceManageableSql(user))
    .executeTakeFirst()
  return row !== undefined
}

export function audienceManageableSql(user: Writer): RawBuilder<boolean> {
  return sql<boolean>`(
    (shareables.artifact_kind = 'skill' AND ${skillWriterSql(user)})
    OR (shareables.artifact_kind <> 'skill' AND (
      (shareables.owner_user_id = ${user.id}
        AND NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          user.id,
        )})
      OR ${activeWorkspaceAdminSql({
        workspaceId: sql.ref('shareables.workspace_id'),
        userId: user.id,
      })}
      OR ${projectAudienceManageableSql(user)}
    ))
  )`
}

export function movableShareables(db: Kysely<DB>, user: Writer) {
  return db
    .selectFrom('shareables')
    .where('shareables.workspace_id', '=', user.workspaceId)
    .where(movableShareableSql(user))
}
