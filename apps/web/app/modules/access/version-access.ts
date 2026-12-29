import { sql, type RawBuilder } from 'kysely'
import { lowerEmail } from '~/lib/grant-emails.server'
import { projectActionAllowedSql } from './roles'

export function visibleVersionSql(
  viewerUserId: string | null,
  versionAlias = 'versions',
): RawBuilder<boolean> {
  const version = (column: string) => sql.ref(`${versionAlias}.${column}`)
  const number = sql`COALESCE(${version('number')}, 0)`
  return sql<boolean>`EXISTS (
    SELECT 1
    FROM shareables version_file
    LEFT JOIN users version_viewer ON version_viewer.id = ${viewerUserId}
    LEFT JOIN artifact_containers version_container
      ON version_container.id = version_file.container_id
      AND version_container.kind = 'project'
    WHERE version_file.id = ${version('shareable_id')}
      AND (
        version_file.current_version_id = ${version('id')}
        OR version_file.owner_user_id = version_viewer.id
        OR ${number} >= version_file.link_from_version
        OR (
          version_viewer.workspace_id = version_file.workspace_id
          AND ${number} >= version_file.workspace_from_version
        )
        OR (
          ${number} >= version_file.project_from_version
          AND ${projectActionAllowedSql(
            'version_container',
            { row: 'version_viewer' },
            'project.view',
          )}
        )
        OR (
          version_viewer.email_verified = 1
          AND EXISTS (
            SELECT 1 FROM shareable_grants version_grant
            WHERE version_grant.shareable_id = version_file.id
              AND ${lowerEmail('version_grant.granted_email')} = ${lowerEmail('version_viewer.email')}
              AND ${number} >= version_grant.from_version
          )
        )
      )
  )`
}
