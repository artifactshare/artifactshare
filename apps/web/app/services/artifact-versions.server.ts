import { sql, type Kysely } from 'kysely'
import type { ArtifactVersionsResponse } from '@artifactshare/contract'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'
import type { AgentReadAuthorization } from '~/modules/access'
import { loadCommentAccess } from './comments.server'
import { loadArtifactVersionSummaries } from './artifact-version-summary.server'

type Cursor = { artifact: string; created_at: string; id: string }
function decodeCursor(value: string, artifact: string): Cursor | null {
  try {
    if (value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null
    const parsed = JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/')))
    if (
      parsed.artifact !== artifact ||
      typeof parsed.id !== 'string' ||
      !parsed.id ||
      typeof parsed.created_at !== 'string' ||
      !Number.isFinite(Date.parse(parsed.created_at))
    )
      return null
    return parsed
  } catch {
    return null
  }
}
function encodeCursor(cursor: Cursor) {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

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
      { maySeeEmail },
    ),
    loadArtifactVersionSummaries(db, [access.versionSummarySource]),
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

export interface ArtifactVersionSummary {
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

export const OWNED_VERSION_LIST_LIMIT = 50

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
  options: { maySeeEmail?: boolean } = {},
): Promise<OwnedArtifactVersions> {
  let query = db
    .selectFrom('versions')
    .leftJoin('users', 'users.id', 'versions.created_by_id')
    .select([
      'versions.id',
      'versions.label',
      'versions.status',
      'versions.size_bytes',
      'versions.created_at',
      'versions.published_at',
      'versions.created_by_agent_profile_id',
      'versions.created_by_publisher_client_id',
      'users.name as creator_name',
      'users.email as creator_email',
    ])
    .where('shareable_id', '=', shareableId)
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
