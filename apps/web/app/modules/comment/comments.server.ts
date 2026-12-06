import {
  loadCommentThreadViews,
  loadCommentThreadRow,
} from './comment-threads.server'
import {
  buildQuoteAnchor,
  type CommentAnchorInput,
  canUseQuoteAnchors,
  MAX_QUOTED_TEXT_LENGTH,
  MAX_CONTEXT_TEXT_LENGTH,
  validTextHash,
  isStaticSiteLocationServed,
  type PdfPageAnchorInput,
  type CommentThreadAnchorInput,
} from './comment-anchors.server'
import { loadCommentAccess, type CommentAccess } from './comment-access.server'
import { parseTextLocus } from '~/lib/csp-reporter'
import { COMMENT_THREAD_MESSAGE_LIMIT } from '~/lib/comment-limits'
import { loadMessageWindow } from './comment-message-window.server'
import {
  admitCommentPost,
  commentInsertFailure,
  type CommentPostRefusal,
} from './comment-post-admission.server'
import {
  boundArtifactLive,
  notifyArtifactLive,
  type ArtifactLiveRooms,
} from '~/services/artifact/artifact-live.server'
import { nanoid } from 'nanoid'
import type { Compilable, Kysely } from 'kysely'
import { sql } from 'kysely'
import { nowIso } from '~/lib/datetime'
import { parseCommentLocation } from '@artifactshare/viewer-kit/reporter/comment-location'
import { runD1Batch } from '~/lib/d1-batch.server'
import {
  isPdfPageNumber,
  MAX_COMMENT_BODY_LENGTH,
  type CommentMessageView,
  type CommentThreadView,
} from '~/lib/comments'
import type { Visibility } from '~/lib/shareable-types'
import type { SessionUser } from '~/lib/user'
import { isActiveShareableOwner } from '~/modules/access'
import { commentPostedEventQuery } from '~/services/events.server'
import type { DB } from '~/types/db'
import type { AgentReadAuthorization } from '~/modules/access'

export { COMMENT_THREAD_LIST_LIMIT } from './comment-thread-window.server'
const MAX_CSS_PATH_LENGTH = 1000
type ArtifactLiveBinding = ArtifactLiveRooms<{
  notifyCommentsChanged(
    originMutationId?: string,
    originUserId?: string,
    threadId?: string,
  ): Promise<void> | void
}>

export interface CommentMutationOptions {
  agentProfileId?: string | null
  agentReadAuthorization?: AgentReadAuthorization
  live?: ArtifactLiveBinding
  originMutationId?: string
  originUserId?: string
  clientMutationId?: string
  waitUntil?: (promise: Promise<unknown>) => void
}

function isPdfPageAnchorInput(
  anchor: CommentThreadAnchorInput,
): anchor is PdfPageAnchorInput {
  return 'kind' in anchor && anchor.kind === 'pdf-page'
}

export type CommentMutationResult =
  | CommentPostRefusal
  | {
      kind: 'ok'
      threadId: string
      threads: CommentThreadView[]
      refreshRequired?: boolean
      changedMessage?: CommentMessageView
      deletedMessageId?: string
      deletedThreadId?: string
    }
  | { kind: 'not-found' }
  | { kind: 'forbidden' }
  | { kind: 'invalid-body' }
  | { kind: 'invalid-anchor' }
  | { kind: 'invalid-thread' }
  | { kind: 'invalid-message' }
  | { kind: 'closed-thread' }
  | { kind: 'commit-failed' }

export type CreateCommentThreadResult =
  | (Extract<CommentMutationResult, { kind: 'ok' }> & { threadId: string })
  | { kind: 'version-conflict' }
  | Exclude<CommentMutationResult, { kind: 'ok' }>

export type ChangeCommentInput =
  | {
      kind: 'update'
      messageId: string
      body: string
      threadId?: string
      resolved?: boolean
    }
  | {
      kind: 'update'
      threadId: string
      resolved: boolean
      messageId?: never
      body?: never
    }
  | { kind: 'delete'; messageId: string; threadId?: string }
  | { kind: 'delete'; threadId: string; messageId?: undefined }

export type ChangeCommentResult =
  | {
      kind: 'ok'
      threadId: string
      thread?: CommentThreadView
      refreshRequired?: boolean
      changedMessage?: CommentMessageView
      threads: CommentThreadView[]
    }
  | {
      kind: 'ok'
      threadId: string
      deleted: true
      refreshRequired?: boolean
      threadDeleted: boolean
      deletedMessageId?: string
      deletedThreadId?: string
      thread?: CommentThreadView
      threads: CommentThreadView[]
    }
  | Exclude<CommentMutationResult, { kind: 'ok' }>

type CommentMutationStepResult =
  | { kind: 'ok' }
  | Exclude<CommentMutationResult, { kind: 'ok' }>

async function loadCommentAccessForThread(
  db: Kysely<DB>,
  user: SessionUser,
  threadId: string,
): Promise<CommentAccess | null> {
  const row = await db
    .selectFrom('comment_threads')
    .select('shareable_id')
    .where('id', '=', threadId)
    .executeTakeFirst()
  if (!row) return null
  return loadCommentAccess(db, user, row.shareable_id)
}

async function loadCommentThread(
  db: Kysely<DB>,
  access: CommentAccess,
  user: Pick<SessionUser, 'id'>,
  threadId: string,
): Promise<CommentThreadView | null> {
  const row = await loadCommentThreadRow(db, access.shareableId, threadId)
  if (!row) return null
  const threads = await loadCommentThreadViews(db, access, user, [row])
  return threads[0] ?? null
}

async function replayedCommentPost(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  clientMutationId: string | undefined,
) {
  if (!clientMutationId) return null
  const message = await db
    .selectFrom('comment_messages')
    .innerJoin(
      'comment_threads',
      'comment_threads.id',
      'comment_messages.thread_id',
    )
    .select([
      'comment_messages.id as messageId',
      'comment_threads.id as threadId',
    ])
    .where('comment_messages.created_by_id', '=', user.id)
    .where('comment_messages.client_mutation_id', '=', clientMutationId)
    .where('comment_threads.shareable_id', '=', access.shareableId)
    .executeTakeFirst()
  if (!message) return null
  return {
    kind: 'ok' as const,
    threadId: message.threadId,
    ...(await changedThreadWindow(
      db,
      access,
      user,
      message.threadId,
      message.messageId,
    )),
  }
}

export async function createCommentThread(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  rawBody: string,
  rawAnchor?: CommentThreadAnchorInput | null,
  options?: CommentMutationOptions,
  agent?: string | null,
): Promise<CreateCommentThreadResult> {
  const body = normalizeCommentBody(rawBody)
  if (!body) return { kind: 'invalid-body' }
  const pageAnchor =
    rawAnchor && isPdfPageAnchorInput(rawAnchor) ? rawAnchor : null
  if (pageAnchor && !isValidPdfPageAnchor(access, pageAnchor))
    return { kind: 'invalid-anchor' }
  if (pageAnchor && pageAnchor.versionId !== access.currentVersionId)
    return { kind: 'version-conflict' }
  const textAnchor = rawAnchor && !pageAnchor ? rawAnchor : null
  const anchor = textAnchor
    ? normalizeCommentAnchor(access, textAnchor as CommentAnchorInput)
    : null
  if (textAnchor && !anchor) return { kind: 'invalid-anchor' }
  if (
    anchor?.selectorFormat === 'normalized-v1' &&
    anchor.versionId !== access.currentVersionId
  ) {
    return { kind: 'version-conflict' }
  }
  if (
    anchor &&
    access.artifactKind === 'static_site' &&
    !(await isStaticSiteLocationServed(
      db,
      access.shareableId,
      access.currentVersionId,
      anchor.targetPath,
    ))
  )
    return { kind: 'invalid-anchor' }

  const replayed = await replayedCommentPost(
    db,
    access,
    user,
    options?.clientMutationId,
  )
  if (replayed) return replayed
  const admission = await admitCommentPost(db, user.id, access.shareableId)
  if (admission.kind !== 'ok') return admission

  const now = nowIso()
  const threadId = nanoid()
  const messageId = nanoid()
  const queries: Compilable<unknown>[] = [
    db.insertInto('comment_threads').values({
      id: threadId,
      shareable_id:
        anchor || pageAnchor
          ? sql<string>`(SELECT id FROM shareables WHERE id = ${access.shareableId} AND current_version_id = ${access.currentVersionId})`
          : access.shareableId,
      status: 'open',
      created_by_id: user.id,
      resolved_by_id: null,
      resolved_at: null,
      created_at: now,
      updated_at: now,
    }),
    db.insertInto('comment_messages').values({
      id: messageId,
      thread_id: threadId,
      body,
      agent: agent || null,
      created_by_id: user.id,
      created_by_agent_profile_id: options?.agentProfileId ?? null,
      client_mutation_id: options?.clientMutationId ?? null,
      created_at: now,
      updated_at: now,
    }),
    commentPostedEventQuery(db, {
      messageId,
      shareableId: access.shareableId,
      actorUserId: user.id,
      createdAt: now,
    }),
  ]
  if (pageAnchor) {
    queries.push(
      db.insertInto('comment_anchors').values({
        id: nanoid(),
        thread_id: threadId,
        version_id: access.currentVersionId,
        target_path: access.entrypointPath ?? '/index.html',
        quoted_text: '',
        prefix_text: '',
        suffix_text: '',
        text_start: 0,
        text_end: 0,
        css_path: null,
        page_number: pageAnchor.pageNumber,
        created_at: now,
      }),
    )
  }
  if (anchor) {
    queries.push(
      db.insertInto('comment_anchors').values({
        id: nanoid(),
        thread_id: threadId,
        version_id: access.currentVersionId,
        target_path: anchor.targetPath,
        quoted_text: anchor.quotedText,
        prefix_text: anchor.prefixText,
        locus_headings: anchor.locus
          ? JSON.stringify(anchor.locus.headings)
          : null,
        locus_block_text: anchor.locus?.block_text ?? null,
        suffix_text: anchor.suffixText,
        text_start: anchor.textStart ?? 0,
        text_end: anchor.textEnd ?? 0,
        selector_format: anchor.selectorFormat ?? null,
        text_hash: anchor.textHash ?? null,
        ambiguous_at_creation:
          anchor.selectorFormat === 'normalized-v1'
            ? Number(anchor.ambiguousAtCreation)
            : null,
        css_path: anchor.cssPath,
        created_at: now,
      }),
    )
  }
  try {
    await runD1Batch(db, ...queries)
  } catch {
    const raced = await replayedCommentPost(
      db,
      access,
      user,
      options?.clientMutationId,
    )
    if (raced) return raced
    if (anchor || pageAnchor) {
      const current = await db
        .selectFrom('shareables')
        .select('current_version_id')
        .where('id', '=', access.shareableId)
        .executeTakeFirst()
      if (current?.current_version_id !== access.currentVersionId)
        return { kind: 'version-conflict' }
    }
    return { kind: 'commit-failed' }
  }

  await scheduleCommentThreadsChanged(access.shareableId, options, threadId)
  return {
    kind: 'ok',
    threadId,
    ...(await changedThreadWindow(db, access, user, threadId, messageId)),
  }
}

export async function replyToCommentThread(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  threadId: string,
  rawBody: string,
  options?: CommentMutationOptions,
  agent?: string | null,
): Promise<CommentMutationResult> {
  const body = normalizeCommentBody(rawBody)
  if (!body) return { kind: 'invalid-body' }

  const thread = await loadCommentThreadRow(db, access.shareableId, threadId)
  if (!thread) return { kind: 'invalid-thread' }
  if (thread.status === 'resolved') return { kind: 'closed-thread' }
  const replayed = await replayedCommentPost(
    db,
    access,
    user,
    options?.clientMutationId,
  )
  if (replayed) return replayed
  if (thread.message_count >= COMMENT_THREAD_MESSAGE_LIMIT)
    return { kind: 'thread-capacity' }
  const admission = await admitCommentPost(db, user.id, access.shareableId)
  if (admission.kind !== 'ok') return admission

  const now = nowIso()
  const messageId = nanoid()
  try {
    await runD1Batch(
      db,
      db.insertInto('comment_messages').values({
        id: messageId,
        thread_id: threadId,
        body,
        agent: agent || null,
        created_by_id: user.id,
        created_by_agent_profile_id: options?.agentProfileId ?? null,
        client_mutation_id: options?.clientMutationId ?? null,
        created_at: now,
        updated_at: now,
      }),
      db
        .updateTable('comment_threads')
        .set({ updated_at: now })
        .where('id', '=', threadId)
        .where('shareable_id', '=', access.shareableId),
      commentPostedEventQuery(db, {
        messageId,
        shareableId: access.shareableId,
        actorUserId: user.id,
        createdAt: now,
      }),
    )
  } catch (error) {
    const raced = await replayedCommentPost(
      db,
      access,
      user,
      options?.clientMutationId,
    )
    if (raced) return raced
    return commentInsertFailure(db, access.shareableId, threadId, error)
  }

  await scheduleCommentThreadsChanged(access.shareableId, options, threadId)
  return {
    kind: 'ok',
    threadId,
    ...(await changedThreadWindow(db, access, user, threadId, messageId)),
  }
}

async function mutateLoadedCommentThreadResolved(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  thread: LoadedCommentThread,
  resolved: boolean,
  options?: CommentMutationOptions,
): Promise<CommentMutationStepResult> {
  const isOwner = await liveOwnerAccess(db, access, user.id)
  if (
    !isOwner &&
    !access.isWorkspaceAdmin &&
    thread.created_by_id !== user.id
  ) {
    return { kind: 'forbidden' }
  }

  if (thread.status === (resolved ? 'resolved' : 'open')) {
    return { kind: 'ok' }
  }

  const now = nowIso()
  await db
    .updateTable('comment_threads')
    .set({
      status: resolved ? 'resolved' : 'open',
      resolved_by_id: resolved ? user.id : null,
      resolved_at: resolved ? now : null,
      updated_at: now,
    })
    .where('id', '=', thread.id)
    .where('shareable_id', '=', access.shareableId)
    .execute()

  await scheduleCommentThreadsChanged(access.shareableId, options, thread.id)
  return { kind: 'ok' }
}

async function mutateLoadedCommentMessage(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  message: LoadedCommentMessage,
  body: string,
  options?: CommentMutationOptions,
): Promise<CommentMutationStepResult> {
  if (message.created_by_id !== user.id) return { kind: 'forbidden' }
  if (message.body === body) return { kind: 'ok' }

  const now = nowIso()
  try {
    await runD1Batch(
      db,
      db
        .updateTable('comment_messages')
        .set({ body, updated_at: now })
        .where('id', '=', message.id),
      db
        .updateTable('comment_threads')
        .set({ updated_at: now })
        .where('id', '=', message.thread_id)
        .where('shareable_id', '=', access.shareableId),
    )
  } catch {
    return { kind: 'commit-failed' }
  }

  await scheduleCommentThreadsChanged(
    access.shareableId,
    options,
    message.thread_id,
  )
  return { kind: 'ok' }
}

async function mutateLoadedCommentMessageDelete(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  message: LoadedCommentMessage,
  expectedThreadId?: string,
  options?: CommentMutationOptions,
): Promise<CommentMutationStepResult> {
  if (
    expectedThreadId !== undefined &&
    message.thread_id !== expectedThreadId
  ) {
    return { kind: 'invalid-message' }
  }
  const isOwner = await liveOwnerAccess(db, access, user.id)
  if (
    message.created_by_id !== user.id &&
    !isOwner &&
    !access.isWorkspaceAdmin
  ) {
    return { kind: 'forbidden' }
  }

  const now = nowIso()
  try {
    await runD1Batch(
      db,
      db.deleteFrom('comment_messages').where('id', '=', message.id),
      db
        .deleteFrom('comment_anchors')
        .where('thread_id', '=', message.thread_id)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('comment_messages')
                .select('id')
                .whereRef('thread_id', '=', 'comment_anchors.thread_id'),
            ),
          ),
        ),
      db
        .deleteFrom('comment_threads')
        .where('id', '=', message.thread_id)
        .where('shareable_id', '=', access.shareableId)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('comment_messages')
                .select('id')
                .whereRef('thread_id', '=', 'comment_threads.id'),
            ),
          ),
        ),
      db
        .updateTable('comment_threads')
        .set({ updated_at: now })
        .where('id', '=', message.thread_id)
        .where('shareable_id', '=', access.shareableId)
        .where(({ exists, selectFrom }) =>
          exists(
            selectFrom('comment_messages')
              .select('id')
              .whereRef('thread_id', '=', 'comment_threads.id'),
          ),
        ),
    )
  } catch {
    return { kind: 'commit-failed' }
  }

  await scheduleCommentThreadsChanged(
    access.shareableId,
    options,
    message.thread_id,
  )
  return { kind: 'ok' }
}

export async function deleteCommentThread(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  threadId: string,
  options?: CommentMutationOptions,
): Promise<CommentMutationResult> {
  const thread = await loadCommentThreadRow(db, access.shareableId, threadId)
  if (!thread) return { kind: 'invalid-thread' }
  const isOwner = await liveOwnerAccess(db, access, user.id)
  if (
    !isOwner &&
    !access.isWorkspaceAdmin &&
    thread.created_by_id !== user.id
  ) {
    return { kind: 'forbidden' }
  }

  try {
    await runD1Batch(
      db,
      db.deleteFrom('comment_anchors').where('thread_id', '=', threadId),
      db.deleteFrom('comment_messages').where('thread_id', '=', threadId),
      db
        .deleteFrom('comment_threads')
        .where('id', '=', threadId)
        .where('shareable_id', '=', access.shareableId),
    )
  } catch {
    return { kind: 'commit-failed' }
  }

  await scheduleCommentThreadsChanged(access.shareableId, options, threadId)
  return { kind: 'ok', threadId, deletedThreadId: threadId, threads: [] }
}

export function changeComment(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  input: ChangeCommentInput,
  options?: CommentMutationOptions,
): Promise<ChangeCommentResult> {
  switch (input.kind) {
    case 'update':
      return updateExistingComment(db, access, user, input, options)
    case 'delete':
      return deleteExistingComment(db, access, user, input, options)
  }
}

async function updateExistingComment(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  input: Extract<ChangeCommentInput, { kind: 'update' }>,
  options?: CommentMutationOptions,
): Promise<ChangeCommentResult> {
  let threadId: string | null | undefined = input.threadId

  if (input.messageId !== undefined && input.body !== undefined) {
    const body = normalizeCommentBody(input.body)
    if (!body) return { kind: 'invalid-body' }

    const message = await loadMessage(db, access.shareableId, input.messageId)
    if (!message || (threadId !== undefined && threadId !== message.thread_id))
      return { kind: 'invalid-message' }
    threadId ??= message.thread_id

    const result = await mutateLoadedCommentMessage(
      db,
      access,
      user,
      message,
      body,
      options,
    )
    if (result.kind !== 'ok') return result
  }

  if (input.resolved !== undefined) {
    if (!threadId) return { kind: 'invalid-thread' }
    const thread = await loadCommentThreadRow(db, access.shareableId, threadId)
    if (!thread) return { kind: 'invalid-thread' }
    const result = await mutateLoadedCommentThreadResolved(
      db,
      access,
      user,
      thread,
      input.resolved,
      options,
    )
    if (result.kind !== 'ok') return result
  }

  if (!threadId) return { kind: 'invalid-thread' }

  const { threads, changedMessage, refreshRequired } =
    await changedThreadWindow(db, access, user, threadId, input.messageId)
  const thread = threads[0]
  return {
    kind: 'ok',
    threadId,
    thread,
    threads,
    changedMessage,
    ...(refreshRequired ? { refreshRequired } : {}),
  }
}

async function deleteExistingComment(
  db: Kysely<DB>,
  access: CommentAccess,
  user: SessionUser,
  input: Extract<ChangeCommentInput, { kind: 'delete' }>,
  options?: CommentMutationOptions,
): Promise<ChangeCommentResult> {
  if (input.messageId) {
    const message = await loadMessage(db, access.shareableId, input.messageId)
    if (!message) return { kind: 'invalid-message' }
    const threadId = input.threadId ?? message.thread_id

    const result = await mutateLoadedCommentMessageDelete(
      db,
      access,
      user,
      message,
      input.threadId,
      options,
    )
    if (result.kind !== 'ok') return result

    const { threads, refreshRequired } = await changedThreadWindow(
      db,
      access,
      user,
      threadId,
    )
    const thread = threads[0]
    return {
      kind: 'ok',
      threadId,
      deleted: true,
      threadDeleted: !thread && !refreshRequired,
      ...(refreshRequired ? { refreshRequired } : {}),
      deletedMessageId: input.messageId,
      ...(!thread && !refreshRequired ? { deletedThreadId: threadId } : {}),
      threads,
      ...(thread ? { thread } : {}),
    }
  }

  if (!input.threadId) return { kind: 'invalid-thread' }
  const result = await deleteCommentThread(
    db,
    access,
    user,
    input.threadId,
    options,
  )
  if (result.kind !== 'ok') return result
  return {
    kind: 'ok',
    threadId: input.threadId,
    deleted: true,
    threadDeleted: true,
    deletedThreadId: input.threadId,
    threads: result.threads,
  }
}

async function changedThreadWindow(
  db: Kysely<DB>,
  access: CommentAccess,
  user: Pick<SessionUser, 'id'>,
  threadId: string,
  messageId?: string,
) {
  try {
    const thread = await loadCommentThread(db, access, user, threadId)
    let changedMessage = thread?.messages.find(
      (message) => message.id === messageId,
    )
    if (messageId && thread && !changedMessage) {
      const window = await loadMessageWindow(
        db,
        threadId,
        user.id,
        access.isOwner || access.isWorkspaceAdmin,
        { aroundMessageId: messageId, limit: 1 },
      )
      if (window.kind === 'ok')
        changedMessage = window.messages.find(
          (message) => message.id === messageId,
        )
    }
    return {
      threads: thread ? [thread] : [],
      ...(changedMessage ? { changedMessage } : {}),
    }
  } catch {
    return {
      threads: [] as CommentThreadView[],
      changedMessage: undefined,
      refreshRequired: true,
    }
  }
}

async function scheduleCommentThreadsChanged(
  shareableId: string,
  options?: CommentMutationOptions,
  threadId?: string,
): Promise<void> {
  const promise = notifyCommentThreadsChanged(
    shareableId,
    options?.live,
    options?.originMutationId,
    options?.originUserId,
    threadId,
  )
  if (options?.waitUntil) {
    try {
      options.waitUntil(promise)
    } catch {}
    return
  }
  await promise
}

async function notifyCommentThreadsChanged(
  shareableId: string,
  live: ArtifactLiveBinding | undefined = boundArtifactLive(),
  originMutationId?: string,
  originUserId?: string,
  threadId?: string,
): Promise<void> {
  await notifyArtifactLive(live, shareableId, 'comments_changed', (room) =>
    room.notifyCommentsChanged(originMutationId, originUserId, threadId),
  )
}

async function liveOwnerAccess(
  db: Kysely<DB>,
  access: CommentAccess,
  userId: string,
): Promise<boolean> {
  return await isActiveShareableOwner(
    db,
    { owner_user_id: access.ownerUserId, workspace_id: access.workspaceId },
    userId,
  )
}

function normalizeCommentBody(rawBody: string): string | null {
  const body = rawBody.trim()
  if (!body) return null
  if (body.length > MAX_COMMENT_BODY_LENGTH) return null
  return body
}

function normalizeCommentAnchor(
  access: CommentAccess,
  rawAnchor: CommentAnchorInput,
):
  | (CommentAnchorInput & {
      targetPath: string
    })
  | null {
  if (!canUseTextAnchors(access)) return null
  if (
    typeof rawAnchor.quotedText !== 'string' ||
    typeof rawAnchor.prefixText !== 'string' ||
    typeof rawAnchor.suffixText !== 'string'
  )
    return null
  const quotedText = rawAnchor.quotedText
  if (!quotedText.trim() || quotedText.length > MAX_QUOTED_TEXT_LENGTH)
    return null
  if (
    rawAnchor.prefixText.length > MAX_CONTEXT_TEXT_LENGTH ||
    rawAnchor.suffixText.length > MAX_CONTEXT_TEXT_LENGTH
  )
    return null
  if (
    rawAnchor.selectorFormat !== undefined &&
    rawAnchor.selectorFormat !== 'normalized-v1' &&
    rawAnchor.selectorFormat !== 'quote-v1'
  )
    return null
  if (
    rawAnchor.selectorFormat === undefined &&
    (!Number.isSafeInteger(rawAnchor.textStart) ||
      !Number.isSafeInteger(rawAnchor.textEnd) ||
      rawAnchor.textStart! < 0 ||
      rawAnchor.textEnd! <= rawAnchor.textStart! ||
      rawAnchor.textHash !== undefined ||
      rawAnchor.ambiguousAtCreation !== undefined ||
      rawAnchor.versionId !== undefined)
  )
    return null
  if (rawAnchor.selectorFormat === 'normalized-v1') {
    if (
      quotedText !== quotedText.replace(/\s+/g, ' ').trim() ||
      rawAnchor.prefixText !== rawAnchor.prefixText.replace(/\s+/g, ' ') ||
      rawAnchor.suffixText !== rawAnchor.suffixText.replace(/\s+/g, ' ')
    )
      return null
    if (
      !Number.isSafeInteger(rawAnchor.textStart) ||
      !Number.isSafeInteger(rawAnchor.textEnd) ||
      rawAnchor.textStart! < 0 ||
      rawAnchor.textEnd! - rawAnchor.textStart! !== quotedText.length ||
      !validTextHash(rawAnchor.textHash) ||
      typeof rawAnchor.ambiguousAtCreation !== 'boolean' ||
      typeof rawAnchor.versionId !== 'string' ||
      !rawAnchor.versionId ||
      rawAnchor.versionId.length > 128
    )
      return null
  } else if (
    rawAnchor.selectorFormat === 'quote-v1' &&
    (rawAnchor.textStart !== null ||
      rawAnchor.textEnd !== null ||
      rawAnchor.textHash != null)
  )
    return null
  if (
    rawAnchor.cssPath !== null &&
    (typeof rawAnchor.cssPath !== 'string' ||
      rawAnchor.cssPath.length > MAX_CSS_PATH_LENGTH)
  )
    return null
  let targetPath = access.entrypointPath ?? '/index.html'
  if (access.artifactKind === 'static_site') {
    const canonical = [false, true].some(
      (fallbackToIndex) =>
        parseCommentLocation(rawAnchor.targetPath, fallbackToIndex)
          ?.location === rawAnchor.targetPath,
    )
    if (
      rawAnchor.selectorFormat !== 'normalized-v1' ||
      typeof rawAnchor.targetPath !== 'string' ||
      !canonical
    )
      return null
    targetPath = rawAnchor.targetPath
  }
  return {
    ...rawAnchor,
    locus:
      rawAnchor.selectorFormat === 'quote-v1'
        ? undefined
        : parseTextLocus(rawAnchor.locus),
    quotedText,
    targetPath,
  }
}

function isValidPdfPageAnchor(
  access: CommentAccess,
  anchor: PdfPageAnchorInput,
): boolean {
  return (
    access.artifactKind === 'pdf' &&
    Boolean(access.currentVersionId) &&
    isPdfPageNumber(anchor.pageNumber) &&
    typeof anchor.versionId === 'string' &&
    anchor.versionId.length > 0 &&
    anchor.versionId.length <= 128
  )
}

function canUseTextAnchors(access: CommentAccess): boolean {
  if (access.artifactKind === 'static_site')
    return Boolean(access.currentVersionId)
  return canUseQuoteAnchors(access)
}

type LoadedCommentThread = NonNullable<
  Awaited<ReturnType<typeof loadCommentThreadRow>>
>

function loadMessage(db: Kysely<DB>, shareableId: string, messageId: string) {
  return db
    .selectFrom('comment_messages')
    .innerJoin(
      'comment_threads',
      'comment_threads.id',
      'comment_messages.thread_id',
    )
    .select([
      'comment_messages.id',
      'comment_messages.thread_id',
      'comment_messages.created_by_id',
      'comment_messages.body',
    ])
    .where('comment_messages.id', '=', messageId)
    .where('comment_threads.shareable_id', '=', shareableId)
    .executeTakeFirst()
}

type LoadedCommentMessage = NonNullable<Awaited<ReturnType<typeof loadMessage>>>

export interface PostArtifactCommentInput {
  body: string
  replyTo?: string | undefined
  quote?: string | undefined
  quoteBefore?: string | undefined
  quoteAfter?: string | undefined
  agent?: string | undefined
  clientMutationId?: string | undefined
}

export type PostArtifactCommentResult =
  | {
      kind: 'ok'
      threadId: string
      reply: boolean
      changedMessage?: CommentMessageView
      thread?: CommentThreadView
      refreshRequired?: boolean
      visibility: Visibility
    }
  | { kind: 'quote-on-reply' }
  | { kind: 'quote-unsupported' }
  | { kind: 'quote-not-found' }
  | Exclude<CommentMutationResult, { kind: 'ok' }>

export async function postArtifactComment(
  db: Kysely<DB>,
  user: SessionUser,
  artifactId: string,
  input: PostArtifactCommentInput,
  options?: CommentMutationOptions,
): Promise<PostArtifactCommentResult> {
  if (input.quote !== undefined && input.replyTo !== undefined) {
    return { kind: 'quote-on-reply' }
  }

  const access = await loadCommentAccess(
    db,
    user,
    artifactId,
    options?.agentReadAuthorization,
  )
  if (!access) return { kind: 'not-found' }

  let anchor: CommentAnchorInput | undefined
  if (input.quote !== undefined) {
    const built = await buildQuoteAnchor(access, {
      quote: input.quote,
      before: input.quoteBefore,
      after: input.quoteAfter,
    })
    if (built.kind === 'unsupported') return { kind: 'quote-unsupported' }
    if (built.kind === 'invalid') return { kind: 'invalid-anchor' }
    anchor = built.anchor
  }

  let threadId: string
  let threads: CommentThreadView[]
  let changedMessage: CommentMessageView | undefined
  let refreshRequired: boolean | undefined
  const normalizedAgent =
    input.agent && input.agent.trim() ? input.agent.trim() : null
  const mutationOptions = input.clientMutationId
    ? { ...options, clientMutationId: input.clientMutationId }
    : options

  if (input.replyTo !== undefined) {
    const result = await replyToCommentThread(
      db,
      access,
      user,
      input.replyTo,
      input.body,
      mutationOptions,
      normalizedAgent,
    )
    if (result.kind !== 'ok') return result
    threadId = input.replyTo
    threads = result.threads
    changedMessage = result.changedMessage
    refreshRequired = result.refreshRequired
  } else {
    const result = await createCommentThread(
      db,
      access,
      user,
      input.body,
      anchor,
      mutationOptions,
      normalizedAgent,
    )
    if (result.kind === 'version-conflict') return { kind: 'commit-failed' }
    if (result.kind !== 'ok') return result
    threadId = result.threadId
    threads = result.threads
    changedMessage = result.changedMessage
    refreshRequired = result.refreshRequired
  }

  const thread = threads.find((candidate) => candidate.id === threadId)
  return {
    kind: 'ok',
    threadId,
    reply: input.replyTo !== undefined,
    thread,
    changedMessage,
    ...(refreshRequired ? { refreshRequired } : {}),
    visibility: access.visibility,
  }
}

export type CommentTarget = { artifactId: string } | { threadId: string }

export async function startCommentThread(
  db: Kysely<DB>,
  user: SessionUser,
  input: {
    artifactId: string
    body: string
    anchor?: CommentThreadAnchorInput | null
  },
  options?: CommentMutationOptions,
): Promise<CreateCommentThreadResult> {
  const access = await loadCommentAccess(db, user, input.artifactId)
  if (!access) return { kind: 'not-found' }
  return createCommentThread(
    db,
    access,
    user,
    input.body,
    input.anchor,
    options,
  )
}

export async function replyToComment(
  db: Kysely<DB>,
  user: SessionUser,
  input: { artifactId: string; threadId: string; body: string },
  options?: CommentMutationOptions,
): Promise<CommentMutationResult> {
  const access = await loadCommentAccess(db, user, input.artifactId)
  if (!access) return { kind: 'not-found' }
  return replyToCommentThread(
    db,
    access,
    user,
    input.threadId,
    input.body,
    options,
  )
}

type EditCommentResult =
  | (Extract<ChangeCommentResult, { kind: 'ok' }> & { visibility: Visibility })
  | Exclude<ChangeCommentResult, { kind: 'ok' }>

export async function editComment(
  db: Kysely<DB>,
  user: SessionUser,
  target: CommentTarget,
  input: ChangeCommentInput,
  options?: CommentMutationOptions,
): Promise<EditCommentResult> {
  const access =
    'artifactId' in target
      ? await loadCommentAccess(db, user, target.artifactId)
      : await loadCommentAccessForThread(db, user, target.threadId)
  if (!access) return { kind: 'not-found' }
  const result = await changeComment(db, access, user, input, options)
  if (result.kind !== 'ok') return result
  return { ...result, visibility: access.visibility }
}
