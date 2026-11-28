import { sql, type Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { canOpenSql } from './facts'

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

function scopeViewer(scope: ShareableScope) {
  return scope.kind === 'project'
    ? scope.project.viewerUserId
    : scope.viewerUserId
}

function scopeContainer(scope: ShareableScope) {
  return scope.kind === 'project'
    ? sql`${scope.project.projectId}`
    : sql.ref(scope.container)
}

export function visibleShareableSql(scope: ShareableScope, now: string) {
  return sql<boolean>`(
    shareables.container_id = ${scopeContainer(scope)}
    AND ${canOpenSql({ viewerUserId: scopeViewer(scope), now })}
  )`
}

export function visibleShareables(
  db: Kysely<DB>,
  scope: ShareableScope,
  now: string,
) {
  return db.selectFrom('shareables').where(visibleShareableSql(scope, now))
}
