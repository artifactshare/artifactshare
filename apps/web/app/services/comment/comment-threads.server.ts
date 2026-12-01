import { type Kysely, sql, type Selectable } from 'kysely'
import type { DB } from '~/types/db'
import type { CommentAccess } from './comment-access.server'
import type { SessionUser } from '~/lib/user'
import type {
  CommentThreadView,
  CommentThreadStatus,
  CommentThreadSubject,
} from '~/lib/comments'
import {
  commentThreadWindowExpression,
  COMMENT_THREAD_LIST_LIMIT,
} from './comment-thread-window.server'
import type { CommentPageRequest } from '~/lib/comment-page'
import {
  loadMessageWindow,
  loadInitialMessageWindows,
} from './comment-message-window.server'
import { type TextLocus, parseTextLocus } from '~/lib/csp-reporter'

export async function latestOtherCommentCreatedAt(
  db: Kysely<DB>,
  shareableId: string,
  viewerUserId: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('comment_messages')
    .innerJoin(
      'comment_threads',
      'comment_threads.id',
      'comment_messages.thread_id',
    )
    .select((eb) =>
      eb.fn.max<string | null>('comment_messages.created_at').as('created_at'),
    )
    .where('comment_threads.shareable_id', '=', shareableId)
    .where('comment_messages.created_by_id', '<>', viewerUserId)
    .executeTakeFirst()
  return row?.created_at ?? null
}

export async function loadCommentThreads(
  db: Kysely<DB>,
  access: CommentAccess,
  user: Pick<SessionUser, 'id'>,
): Promise<CommentThreadView[]> {
  const rows = await loadCommentThreadRows(db, access.shareableId)
  return await loadCommentThreadViews(db, access, user, rows)
}

const COMMENT_THREAD_COLUMNS = [
  'id',
  'status',
  'created_by_id',
  'resolved_at',
  'message_count',
  'created_at',
  'updated_at',
] as const

function loadCommentThreadRows(
  db: Kysely<DB>,
  shareableId: string,
): Promise<CommentThreadRow[]> {
  return db
    .selectFrom('comment_threads')
    .select(COMMENT_THREAD_COLUMNS)
    .where('shareable_id', '=', shareableId)
    .where(
      commentThreadWindowExpression(sql.val(shareableId), 'comment_threads'),
    )
    .orderBy(sql<boolean>`(status = 'open')`, 'desc')
    .orderBy('updated_at', 'desc')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'asc')
    .limit(COMMENT_THREAD_LIST_LIMIT)
    .execute()
}

type CommentThreadRow = {
  message_count: number
  id: string
  status: CommentThreadStatus
  created_by_id: string
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export function loadCommentThreadRow(
  db: Kysely<DB>,
  shareableId: string,
  threadId: string,
) {
  return db
    .selectFrom('comment_threads')
    .select(COMMENT_THREAD_COLUMNS)
    .where('shareable_id', '=', shareableId)
    .where('id', '=', threadId)
    .executeTakeFirst()
}

export async function loadCommentThreadPage(
  db: Kysely<DB>,
  access: CommentAccess,
  user: Pick<SessionUser, 'id'>,
  threadId: string,
  request: CommentPageRequest = {},
) {
  const row = await loadCommentThreadRow(db, access.shareableId, threadId)
  if (!row) return { kind: 'not-found' } as const
  const window = await loadMessageWindow(
    db,
    threadId,
    user.id,
    access.isOwner || access.isTeamWorkspaceAdmin,
    request,
  )
  if (window.kind !== 'ok') return window
  const [thread] = await loadCommentThreadViews(
    db,
    access,
    user,
    [row],
    [window],
  )
  if (!thread) return { kind: 'not-found' } as const
  return { kind: 'ok', thread, page: window.page } as const
}

export async function loadCommentThreadViews(
  db: Kysely<DB>,
  access: CommentAccess,
  user: Pick<SessionUser, 'id'>,
  rows: CommentThreadRow[],
  loadedWindows?: Awaited<ReturnType<typeof loadMessageWindow>>[],
): Promise<CommentThreadView[]> {
  if (rows.length === 0) return []

  const threadIds = rows.map((row) => row.id)
  const [windows, anchors] = await Promise.all([
    loadedWindows ??
      loadInitialMessageWindows(
        db,
        threadIds,
        user.id,
        access.isOwner || access.isTeamWorkspaceAdmin,
      ),
    db
      .selectFrom('comment_anchors')
      .select([
        'id',
        'selector_format',
        'text_hash',
        'ambiguous_at_creation',
        'page_number',
        'thread_id',
        'version_id',
        'target_path',
        'quoted_text',
        'prefix_text',
        'locus_headings',
        'locus_block_text',
        'suffix_text',
        'text_start',
        'text_end',
        'css_path',
      ])
      .where('thread_id', 'in', threadIds)
      .execute(),
  ])

  const subjectsByThread = await resolveCommentSubjects(db, access, anchors)

  return rows.map((row, index) => {
    const loaded = windows[index]
    const loadedWindow = loaded?.kind === 'ok' ? loaded : null
    return {
      id: row.id,
      status: row.status,
      subject: subjectsByThread.get(row.id) ?? { kind: 'artifact' },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      resolvedAt: row.resolved_at,
      canResolve: canResolveCommentThread(access, user.id, row.created_by_id),
      messageCount: row.message_count,
      replyCount: Math.max(0, row.message_count - 1),
      olderCursor: loadedWindow?.olderCursor ?? null,
      messages: loadedWindow?.messages ?? [],
    }
  })
}

function canResolveCommentThread(
  access: CommentAccess,
  userId: string,
  threadCreatedById: string,
): boolean {
  return (
    (access.isOwner && access.ownerUserId === userId) ||
    access.isTeamWorkspaceAdmin ||
    threadCreatedById === userId
  )
}

type AnchorRow = {
  page_number: number | null
  locus_headings: string | null
  locus_block_text: string | null
  id: string
  thread_id: string
  version_id: string | null
  target_path: string
  quoted_text: string
  prefix_text: string
  suffix_text: string
  text_start: number
  text_end: number
  css_path: string | null
  selector_format: 'normalized-v1' | 'quote-v1' | null
  text_hash: string | null
  ambiguous_at_creation: number | null
}

async function resolveCommentSubjects(
  db: Kysely<DB>,
  access: CommentAccess,
  allAnchors: AnchorRow[],
): Promise<Map<string, CommentThreadSubject>> {
  const subjects = await resolvePdfPageSubjects(
    db,
    access,
    allAnchors.filter((anchor) => anchor.page_number !== null),
  )
  const anchors = allAnchors.filter((anchor) => anchor.page_number === null)
  type Result = Selectable<DB['comment_anchor_results']>
  const resultsByAnchor = new Map<string, Result[]>()
  // Two additional bindings scope the shareable and displayed version.
  for (let offset = 0; offset < anchors.length; offset += 98) {
    const rows = await db
      .selectFrom('comment_anchor_results')
      .innerJoin('versions', 'versions.id', 'comment_anchor_results.version_id')
      .selectAll('comment_anchor_results')
      .where(
        'anchor_id',
        'in',
        anchors.slice(offset, offset + 98).map((anchor) => anchor.id),
      )
      .where('versions.shareable_id', '=', access.shareableId)
      .where('versions.created_at', '<=', (eb) =>
        eb
          .selectFrom('versions as displayed')
          .select('displayed.created_at')
          .where('displayed.id', '=', access.currentVersionId ?? ''),
      )
      .orderBy('comment_anchor_results.updated_at', 'desc')
      .orderBy('versions.created_at', 'desc')
      .execute()
    for (const row of rows) {
      const results = resultsByAnchor.get(row.anchor_id) ?? []
      results.push(row)
      resultsByAnchor.set(row.anchor_id, results)
    }
  }
  for (const anchor of anchors) {
    const results = resultsByAnchor.get(anchor.id) ?? []
    const resultPath =
      access.artifactKind === 'static_site'
        ? anchor.target_path
        : (access.entrypointPath ?? '/index.html')
    const current = results.find(
      (result) =>
        result.version_id === access.currentVersionId &&
        result.target_path === resultPath,
    )
    const latest =
      current ??
      results.find(
        (result) =>
          result.target_path === resultPath && result.text_hash !== null,
      )
    const positionState = current?.state ?? 'unchecked'
    subjects.set(anchor.thread_id, {
      kind: 'text',
      state: positionState === 'attached' ? 'attached' : 'orphaned',
      positionState,
      quotedText: anchor.quoted_text,
      ...storedLocus(anchor),
      prefixText: anchor.prefix_text,
      suffixText: anchor.suffix_text,
      targetPath: anchor.target_path,
      versionId: anchor.version_id,
      selectorFormat: anchor.selector_format,
      textHash: latest?.text_hash ?? anchor.text_hash,
      ambiguousAtCreation: anchor.ambiguous_at_creation === 1,
      textStart:
        latest?.hint_start ??
        (anchor.selector_format === 'normalized-v1' ? anchor.text_start : null),
      textEnd:
        latest?.hint_end ??
        (anchor.selector_format === 'normalized-v1' ? anchor.text_end : null),
      cssPath: anchor.css_path,
    })
  }
  return subjects
}

async function resolvePdfPageSubjects(
  db: Kysely<DB>,
  access: CommentAccess,
  anchors: AnchorRow[],
): Promise<Map<string, CommentThreadSubject>> {
  const subjects = new Map<string, CommentThreadSubject>()
  if (anchors.length === 0) return subjects
  const versionIds = new Set(
    anchors.flatMap((anchor) =>
      anchor.version_id === null ? [] : [anchor.version_id],
    ),
  )
  if (access.currentVersionId) versionIds.add(access.currentVersionId)
  const ids = [...versionIds]
  const versions = new Map<
    string,
    { number: number | null; sha256: string; artifact_kind: string }
  >()
  // One binding scopes the shareable.
  for (let offset = 0; offset < ids.length; offset += 99) {
    const rows = await db
      .selectFrom('versions')
      .select(['id', 'number', 'sha256', 'artifact_kind'])
      .where('id', 'in', ids.slice(offset, offset + 99))
      .where('shareable_id', '=', access.shareableId)
      .execute()
    for (const row of rows) versions.set(row.id, row)
  }
  const current = access.currentVersionId
    ? versions.get(access.currentVersionId)
    : undefined
  for (const anchor of anchors) {
    const origin =
      anchor.version_id === null ? undefined : versions.get(anchor.version_id)
    const canNavigate =
      access.artifactKind === 'pdf' &&
      current?.artifact_kind === 'pdf' &&
      origin?.artifact_kind === 'pdf' &&
      (anchor.version_id === access.currentVersionId ||
        origin.sha256 === current.sha256)
    subjects.set(anchor.thread_id, {
      kind: 'pdf-page',
      pageNumber: anchor.page_number!,
      versionId: origin ? anchor.version_id : null,
      versionNumber: origin?.number ?? null,
      canNavigate,
      navigableVersionId: canNavigate ? access.currentVersionId : null,
    })
  }
  return subjects
}

function storedLocus(anchor: AnchorRow): { locus?: TextLocus } {
  try {
    const locus = parseTextLocus({
      headings: JSON.parse(anchor.locus_headings ?? 'null'),
      block_text: anchor.locus_block_text,
    })
    return locus ? { locus } : {}
  } catch {
    return {}
  }
}
