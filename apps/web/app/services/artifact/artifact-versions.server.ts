import { visibleVersionSql } from '~/modules/access'
import { sql, type Kysely } from 'kysely'
import { versionLogicalBytesSql } from '~/services/physical-storage.server'
import { z } from 'zod'
import type { ArtifactVersionsResponse } from '@artifactshare/contract'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'
import type { AgentReadAuthorization } from '~/modules/access'
import { loadCommentAccess } from '~/modules/comment'
import { loadArtifactVersionSummaries } from './artifact-version-summary.server'
import { decodeJsonCursor, encodeJsonCursor } from '~/lib/json-cursor'

const CursorSchema = z.strictObject({
  artifact: z.string(),
  created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  id: z.string().min(1),
})
type Cursor = z.infer<typeof CursorSchema>
function decodeCursor(value: string, artifact: string): Cursor | null {
  const parsed = decodeJsonCursor(value, CursorSchema)
  return parsed && parsed.artifact === artifact ? parsed : null
}
const encodeCursor = (cursor: Cursor) => encodeJsonCursor(cursor)

export async function getArtifactVersions(
  db: Kysely<DB>,
  user: SessionUser,
  args: {
    id: string
    cursor?: string
    agentReadAuthorization?: AgentReadAuthorization
  },
): Promise<
  | { kind: 'ok'; data: ArtifactVersionsResponse }
  | { kind: 'not-found' | 'invalid-cursor' }
> {
  const access = await loadCommentAccess(
    db,
    user,
    args.id,
    args.agentReadAuthorization,
  )
  if (!access) return { kind: 'not-found' }
  const cursor =
    args.cursor === undefined ? undefined : decodeCursor(args.cursor, args.id)
  if (cursor === null) return { kind: 'invalid-cursor' }
  const maySeeEmail =
    access.workspaceId ===
    (args.agentReadAuthorization?.viewerWorkspaceId ?? user.workspaceId)
  const [history, summaries] = await Promise.all([
    listArtifactVersions(
      db,
      args.id,
      access.currentVersionId,
      cursor,
      access.artifactKind === 'static_site',
      { maySeeEmail, viewerUserId: user.id },
    ),
    loadArtifactVersionSummaries(db, user.id, [access.versionSummarySource]),
  ])
  const last = history.versions.at(-1)
  return {
    kind: 'ok',
    data: {
      id: args.id,
      ...summaries.get(args.id)!,
      versions: history.versions.map((version) => ({
        version_id: version.versionId,
        ...(version.label != null ? { label: version.label } : {}),
        status: version.status,
        size_bytes: version.sizeBytes,
        created_at: version.createdAt,
        published_at: version.publishedAt,
        is_current: version.isCurrent,
        creator: version.creator
          ? {
              kind: version.creator.kind,
              name: version.creator.name,
              email: maySeeEmail ? version.creator.email : null,
              agent_profile_id: version.creator.agentProfileId,
            }
          : null,
      })),
      limit: OWNED_VERSION_LIST_LIMIT,
      has_more: history.hasMore,
      next_cursor:
        history.hasMore && last
          ? encodeCursor({
              artifact: args.id,
              created_at: last.createdAt,
              id: last.versionId,
            })
          : null,
    },
  }
}

interface ArtifactVersionSummary {
  label?: string | null
  versionId: string
  status: string
  sizeBytes: number
  createdAt: string
  publishedAt: string | null
  isCurrent: boolean
  creator: {
    kind: 'human' | 'agent'
    name: string
    email: string | null
    agentProfileId: string | null
  } | null
}

const OWNED_VERSION_LIST_LIMIT = 50

export interface OwnedArtifactVersions {
  versions: ArtifactVersionSummary[]
  hasMore: boolean
}

export async function listArtifactVersions(
  db: Kysely<DB>,
  shareableId: string,
  currentVersionId: string | null,
  before?: { created_at: string; id: string },
  staticHistory = false,
  options: { maySeeEmail?: boolean; viewerUserId?: string } = {},
): Promise<OwnedArtifactVersions> {
  let query = db
    .selectFrom('versions')
    .leftJoin('users', 'users.id', 'versions.created_by_id')
    .select([
      'versions.id',
      'versions.label',
      'versions.status',
      versionLogicalBytesSql('versions').as('size_bytes'),
      'versions.created_at',
      'versions.published_at',
      'versions.created_by_agent_profile_id',
      'versions.created_by_publisher_client_id',
      'users.name as creator_name',
      'users.email as creator_email',
    ])
    .where('shareable_id', '=', shareableId)
  if (options.viewerUserId !== undefined)
    query = query.where(visibleVersionSql(options.viewerUserId))
  if (staticHistory)
    query = query
      .where('versions.status', '=', 'published')
      .where('versions.published_at', 'is not', null)
  if (before)
    query = query.where(
      sql<boolean>`(versions.created_at < ${before.created_at} OR (versions.created_at = ${before.created_at} AND versions.id < ${before.id}))`,
    )
  const rows = await query
    .orderBy('versions.created_at', 'desc')
    .orderBy('versions.id', 'desc')
    .limit(OWNED_VERSION_LIST_LIMIT + 1)
    .execute()
  const hasMore = rows.length > OWNED_VERSION_LIST_LIMIT
  const shown = hasMore ? rows.slice(0, OWNED_VERSION_LIST_LIMIT) : rows
  return {
    hasMore,
    versions: shown.map((row) => ({
      versionId: row.id,
      label: row.label,
      status: row.status,
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      publishedAt: row.published_at ?? null,
      isCurrent: row.id === currentVersionId,
      creator:
        staticHistory && row.created_by_publisher_client_id != null
          ? null
          : row.created_by_agent_profile_id
            ? {
                kind: 'agent' as const,
                name: 'Agent',
                email: null,
                agentProfileId: row.created_by_agent_profile_id,
              }
            : row.creator_name || row.creator_email
              ? {
                  kind: 'human' as const,
                  name:
                    row.creator_name ??
                    (options.maySeeEmail !== false
                      ? row.creator_email
                      : null) ??
                    'User',
                  email: row.creator_email ?? null,
                  agentProfileId: null,
                }
              : null,
    })),
  }
}
