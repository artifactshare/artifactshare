import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import { canListSql, canOpenSql } from './facts'

declare const projectAccessBrand: unique symbol
export type ProjectAccess = {
  readonly projectId: string
  readonly viewerUserId: string
  readonly [projectAccessBrand]: true
}

export type ShareableScope =
  | { kind: 'project'; project: ProjectAccess }
  | {
      kind: 'listedProject'
      viewerUserId: string
      container: `${string}.id`
    }
  | { kind: 'workspace'; viewerUserId: string; workspaceId: string }
  | { kind: 'everywhere'; viewerUserId: string }
  | { kind: 'viewed'; viewerUserId: string }
  | { kind: 'discoverable'; viewerUserId: string }

export function visibleShareableSql(
  scope: ShareableScope,
  now: string,
): RawBuilder<boolean> {
  switch (scope.kind) {
    case 'project':
      return sql<boolean>`(
        shareables.container_id = ${scope.project.projectId}
        AND ${canListSql({ viewerUserId: scope.project.viewerUserId, now })}
      )`
    case 'listedProject':
      return sql<boolean>`(
        shareables.container_id = ${sql.ref(scope.container)}
        AND ${canListSql({ viewerUserId: scope.viewerUserId, now })}
      )`
    case 'workspace':
      return sql<boolean>`(
        shareables.workspace_id = ${scope.workspaceId}
        AND ${canListSql({ viewerUserId: scope.viewerUserId, now })}
      )`
    case 'everywhere':
      return canListSql({ viewerUserId: scope.viewerUserId, now })
    case 'viewed':
      return sql<boolean>`(
        EXISTS (
          SELECT 1
          FROM shareable_viewer_recency viewed
          WHERE viewed.shareable_id = shareables.id
            AND viewed.viewer_user_id = ${scope.viewerUserId}
        )
        AND ${canOpenSql({ viewerUserId: scope.viewerUserId, now })}
      )`
    case 'discoverable':
      return sql<boolean>`(
        ${canListSql({ viewerUserId: scope.viewerUserId, now })}
        OR ${visibleShareableSql({ ...scope, kind: 'viewed' }, now)}
      )`
  }
}

export function visibleShareables(
  db: Kysely<DB>,
  scope: ShareableScope,
  now: string,
) {
  return db.selectFrom('shareables').where(visibleShareableSql(scope, now))
}
