import {
  sql,
  type Kysely,
  type QueryCreator,
  type RawBuilder,
  type SelectQueryBuilder,
} from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { DB } from '~/types/db'
import { agentReadableShareableSql } from './agent'
import { anonymousLinkAllowedSql, canListSql, canOpenSql } from './facts'
import { workspaceAccessRevokedSql } from './revocation'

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
  | { kind: 'owned'; viewerUserId: string }
  | {
      kind: 'agent'
      viewerUserId: string
      authority: Extract<CliAuthority, { kind: 'agent' }>
    }
  | { kind: 'projectChannel' }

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
    case 'owned':
      return sql<boolean>`(
        shareables.owner_user_id = ${scope.viewerUserId}
        AND NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          scope.viewerUserId,
        )}
      )`
    case 'agent':
      return sql<boolean>`EXISTS (
        SELECT 1
        FROM users agent_viewer
        WHERE agent_viewer.id = ${scope.viewerUserId}
          AND ${agentReadableShareableSql('agent_viewer', scope.authority)}
      )`
    case 'projectChannel':
      return sql<boolean>`(
        shareables.visibility IN ('workspace', 'project')
        OR ${anonymousLinkAllowedSql(now)}
      )`
  }
}

const fileSql = sql<boolean>`shareables.artifact_kind <> 'skill'`

export function viewedShareables(
  db: Kysely<DB>,
  input: { viewerUserId: string; now: string; shown: RawBuilder<boolean> },
): SelectQueryBuilder<
  DB & { recency: DB['shareable_viewer_recency'] },
  'recency' | 'shareables',
  { visible: boolean }
> {
  return db
    .selectFrom('shareable_viewer_recency as recency')
    .innerJoin('shareables', 'shareables.id', 'recency.shareable_id')
    .where('recency.viewer_user_id', '=', input.viewerUserId)
    .where(fileSql)
    .select(
      sql<boolean>`(
        ${visibleShareableSql(
          { kind: 'viewed', viewerUserId: input.viewerUserId },
          input.now,
        )}
        AND ${input.shown}
      )`.as('visible'),
    )
}

export function visibleShareables<Source extends DB>(
  source: QueryCreator<Source>,
  scope: ShareableScope,
  now: string,
): SelectQueryBuilder<Source, 'shareables', {}> {
  return (source as unknown as QueryCreator<DB>)
    .selectFrom('shareables')
    .where(visibleShareableSql(scope, now)) as unknown as SelectQueryBuilder<
    Source,
    'shareables',
    {}
  >
}

export function visibleFiles<Source extends DB>(
  source: QueryCreator<Source>,
  scope: ShareableScope,
  now: string,
): SelectQueryBuilder<Source, 'shareables', {}> {
  return visibleShareables(source, scope, now).where(fileSql)
}
