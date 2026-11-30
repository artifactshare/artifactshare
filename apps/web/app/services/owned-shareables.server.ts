import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { workspaceAccessRevokedSql, visibleShareables } from '~/modules/access'
import { writableShareableSql } from './shareable-write-access.server'
import {
  type Visibility,
  type ArtifactKind,
  isArtifactKind,
} from '~/lib/shareable-types'
import { nowIso } from '~/lib/datetime'
import { displayTitle } from '~/lib/display-title'
import type { VersionSummaryArtifact } from './artifact-version-summary.server'
import {
  type OwnedArtifactVersions,
  listArtifactVersions,
} from './artifact-versions.server'
import { displayTitleSql } from '~/lib/display-title-sql.server'

async function findOwnedShareable(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareableId: string,
) {
  return (
    (await db
      .selectFrom('shareables')
      .select(['id', 'workspace_id', 'current_version_id', 'artifact_kind'])
      .where('id', '=', shareableId)
      .where('owner_user_id', '=', user.id)
      .where(
        sql<boolean>`NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          user.id,
        )}`,
      )
      .executeTakeFirst()) ?? null
  )
}

export async function canUpdateShareableVersion(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    email?: string | null
    emailVerified?: boolean
  },
  shareableId: string,
): Promise<boolean> {
  const writable = await db
    .selectFrom('shareables')
    .select(['shareables.id', 'shareables.workspace_id'])
    .where('shareables.id', '=', shareableId)
    .where(writableShareableSql(user, null, 'version'))
    .executeTakeFirst()
  if (writable === undefined) return false
  return true
}

export interface OwnedShareableSummary {
  activityAt: string
  id: string
  title: string
  visibility: Visibility
  linkExpiresAt: string | null
  updatedAt: string
  projectId: string | null
  /**
   * null when the stored `artifact_kind` is not one this build knows. The CLI
   * list response already declares the field optional, so an unreadable kind
   * is left out rather than failing the whole page.
   */
  artifactKind: ArtifactKind | null
}

const OWNED_SHAREABLE_LIST_LIMIT = 50

function ownedShareableSummaryQuery(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
) {
  return visibleShareables(
    db,
    { kind: 'owned', viewerUserId: user.id },
    nowIso(),
  )
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id as id',
      'shareables.name as name',
      'shareables.derived_title as derived_title',
      'shareables.title_override as title_override',
      'shareables.visibility as visibility',
      'shareables.artifact_kind as artifact_kind',
      'shareables.retain_versions as retain_versions',
      'shareables.link_expires_at as link_expires_at',
      'shareables.updated_at as updated_at',
      'shareables.activity_at',
      'shareables.container_id as container_id',
      'c.kind as container_kind',
    ])
}

export function toOwnedShareableSummary(row: {
  id: string
  name: string
  derived_title: string | null
  title_override: string | null
  visibility: Visibility
  artifact_kind: string
  retain_versions: number | null
  link_expires_at: string | null
  updated_at: string
  activity_at: string
  container_id: string | null
  container_kind: string | null
}): OwnedShareableSummary {
  return {
    id: row.id,
    title: displayTitle({
      name: row.name,
      derivedTitle: row.derived_title,
      titleOverride: row.title_override,
    }),
    visibility: row.visibility,
    linkExpiresAt: row.link_expires_at,
    updatedAt: row.updated_at,
    activityAt: row.activity_at,
    projectId: row.container_kind === 'project' ? row.container_id : null,
    artifactKind: isArtifactKind(row.artifact_kind) ? row.artifact_kind : null,
  }
}

export async function listOwnedShareables(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  opts: {
    limit?: number
    projectId?: string
    query?: string
    cursor?: { updatedAt: string; id: string }
  } = {},
): Promise<
  Array<
    OwnedShareableSummary & { versionSummarySource: VersionSummaryArtifact }
  >
> {
  let qb = ownedShareableSummaryQuery(db, user)
  if (opts.projectId !== undefined) {
    qb = opts.projectId
      ? qb
          .where('shareables.container_id', '=', opts.projectId)
          .where('c.kind', '=', 'project')
      : qb.where('c.kind', '=', 'inbox')
  }
  if (opts.query) {
    const term = opts.query.toLowerCase()
    qb = qb.where(
      sql<boolean>`instr(lower(${displayTitleSql('shareables')}), ${term}) > 0`,
    )
  }
  if (opts.cursor) {
    qb = qb.where(
      sql<boolean>`(shareables.activity_at < ${opts.cursor.updatedAt} OR (shareables.activity_at = ${opts.cursor.updatedAt} AND shareables.id < ${opts.cursor.id}))`,
    )
  }
  const rows = await qb
    .orderBy('shareables.activity_at', 'desc')
    .orderBy('shareables.id', 'desc')
    .limit(opts.limit ?? OWNED_SHAREABLE_LIST_LIMIT)
    .execute()
  return rows.map((row) => ({
    ...toOwnedShareableSummary(row),
    versionSummarySource: {
      id: row.id,
      artifact_kind: row.artifact_kind,
      retain_versions: row.retain_versions,
    },
  }))
}

export async function getOwnedShareableSummary(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareableId: string,
): Promise<OwnedShareableSummary | null> {
  const row = await ownedShareableSummaryQuery(db, user)
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  return row ? toOwnedShareableSummary(row) : null
}

export async function listOwnedArtifactVersions(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareableId: string,
): Promise<OwnedArtifactVersions | null> {
  const owned = await findOwnedShareable(db, user, shareableId)
  if (!owned) return null
  return await listArtifactVersions(db, shareableId, owned.current_version_id)
}
