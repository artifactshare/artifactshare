import { sql, type Kysely, type RawBuilder } from 'kysely'
import { nowIso } from '~/lib/datetime'
import { workspaceAccessRevokedSql } from './revocation'
import type { DB } from '~/types/db'
import type { CliAuthority } from '~/lib/cli-authority-policy'

export type PublisherAuthority =
  | Extract<CliAuthority, { kind: 'publisher' }>
  | { kind: 'app'; appId: string; workspaceId: string }

export function clientsOfSameAppSql(
  person: { id: string; workspaceId: string },
  clientId: string,
) {
  return sql`(SELECT mate.id FROM publisher_clients self
    JOIN publisher_clients mate ON mate.user_id = self.user_id AND mate.workspace_id = self.workspace_id
      AND (mate.id = self.id OR mate.app_id = self.app_id)
    WHERE self.id = ${clientId} AND self.user_id = ${person.id} AND self.workspace_id = ${person.workspaceId})`
}

function clientsOfAppSql(
  userId: string,
  { appId, workspaceId }: Extract<PublisherAuthority, { kind: 'app' }>,
) {
  return sql`(SELECT app_client.id FROM publisher_clients app_client
    WHERE app_client.user_id = ${userId} AND app_client.workspace_id = ${workspaceId}
      AND app_client.app_id = ${appId})`
}

export function publisherAuthoritySql(
  userId: string,
  authority: PublisherAuthority,
) {
  if (authority.kind === 'app')
    return sql<boolean>`EXISTS (
      SELECT 1 FROM users pu WHERE pu.id = ${userId}
        AND pu.workspace_id = ${authority.workspaceId} AND pu.kind = 'human'
    ) AND NOT ${workspaceAccessRevokedSql(sql.val(authority.workspaceId), userId)}`
  return sql<boolean>`EXISTS (
    SELECT 1 FROM publisher_clients pc
    JOIN users pu ON pu.id = pc.user_id AND pu.workspace_id = pc.workspace_id AND pu.kind = 'human'
    JOIN cli_family_authorities pf ON pf.publisher_client_id = pc.id AND pf.user_id = pu.id
    WHERE pc.id = ${authority.publisherClientId} AND pc.user_id = ${userId}
      AND pc.workspace_id = ${authority.workspaceId}
      AND pf.family_id = ${authority.familyId} AND pf.status = 'active' AND pf.preset = 'publisher'
      AND pf.workspace_id = pc.workspace_id
      AND EXISTS (SELECT 1 FROM cli_refresh_credentials pr WHERE pr.family_id = pf.family_id
        AND pr.user_id = pu.id AND pr.revoked_at IS NULL AND pr.expires_at > ${nowIso()})
  ) AND NOT ${workspaceAccessRevokedSql(sql.val(authority.workspaceId), userId)}`
}

export function publisherArtifactSql(
  userId: string,
  authority: PublisherAuthority,
) {
  const [clients, kinds] =
    authority.kind === 'app'
      ? [
          clientsOfAppSql(userId, authority),
          sql`('html_page', 'markdown_page')`,
        ]
      : [
          sql`(${authority.publisherClientId})`,
          sql`('html_page', 'markdown_page', 'static_site', 'pdf', 'video')`,
        ]
  return sql<boolean>`(${publisherAuthoritySql(userId, authority)})
    AND shareables.workspace_id = ${authority.workspaceId}
    AND shareables.owner_user_id = ${userId}
    AND COALESCE(shareables.assigned_publisher_client_id, shareables.created_by_publisher_client_id) IN ${clients}
    AND shareables.artifact_kind IN ${kinds}`
}

export function publisherArtifacts(
  db: Kysely<DB>,
  userId: string,
  authority: PublisherAuthority,
) {
  return db
    .selectFrom('shareables')
    .where(publisherArtifactSql(userId, authority))
}

export async function isPublisherArtifact(
  db: Kysely<DB>,
  userId: string,
  authority: PublisherAuthority,
  artifactId: string,
) {
  return Boolean(
    await publisherArtifacts(db, userId, authority)
      .select('id')
      .where('id', '=', artifactId)
      .executeTakeFirst(),
  )
}

export function loadPublisherArtifact(
  db: Kysely<DB>,
  userId: string,
  authority: PublisherAuthority,
  id: string,
) {
  return publisherArtifacts(db, userId, authority)
    .leftJoin('versions', 'versions.id', 'shareables.current_version_id')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.name',
      'shareables.derived_title',
      'shareables.title_override',
      'shareables.artifact_kind',
      'shareables.visibility',
      'shareables.current_version_id',
      sql<
        string | null
      >`CASE WHEN c.kind = 'project' THEN shareables.container_id ELSE NULL END`.as(
        'container_id',
      ),
      'shareables.link_expires_at',
      'shareables.retain_versions',
      'versions.r2_key',
    ])
    .where('shareables.id', '=', id)
    .executeTakeFirst()
}

export function publisherDestinationSql(
  userId: string,
  authority: PublisherAuthority,
  containerId: string | RawBuilder<unknown>,
) {
  const clients =
    authority.kind === 'app'
      ? clientsOfAppSql(userId, authority)
      : clientsOfSameAppSql(
          { id: userId, workspaceId: authority.workspaceId },
          authority.publisherClientId,
        )
  return sql<boolean>`EXISTS (
    SELECT 1 FROM publisher_destinations destination
    WHERE destination.publisher_client_id IN ${clients}
      AND destination.project_id = ${containerId}
  )`
}

export function publisherShareableArtifactSql(
  userId: string,
  authority: PublisherAuthority,
) {
  return sql<boolean>`(${publisherArtifactSql(userId, authority)})
    AND shareables.visibility IN ('private', 'project')
    AND (
      ${publisherDestinationSql(userId, authority, sql.ref('shareables.container_id'))}
      OR (shareables.visibility = 'private' AND NOT EXISTS (
        SELECT 1 FROM artifact_containers current_project
        WHERE current_project.id = shareables.container_id
          AND current_project.kind = 'project'
      ))
    )`
}
