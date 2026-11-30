import { parseTextLocus } from '~/lib/csp-reporter'
import { parseCommentPageQuery } from '~/services/comment-message-window.server'
import { errorResponse, commentPostRefusalResponse } from '~/lib/api-errors'
import { isPdfPageNumber, MAX_COMMENT_BODY_LENGTH } from '~/lib/comments'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { ctxContext, requireUser } from '~/middleware/context'
import {
  changeComment,
  createCommentThread,
  replyToCommentThread,
} from '~/services/comments.server'
import {
  storeAnchorResolutions,
  type CommentAnchorInput,
  type PdfPageAnchorInput,
} from '~/services/comment-anchors.server'
import { loadCommentAccess } from '~/services/comment-access.server'
import {
  loadCommentThreads,
  loadCommentThreadPage,
} from '~/services/comment-threads.server'
import { createDb } from '~/services/db.server'
import type { Route } from './+types/api.shareables.$id.comments'
import { assertNever } from '~/lib/assert-never'

export const middleware = [requireUserApiMiddleware]

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const access = await loadCommentAccess(db, user, params.id)
  if (!access) return errorResponse('not-found', 'Shareable not found.', 404)
  const page = parseCommentPageQuery(url.searchParams)
  switch (page.kind) {
    case 'invalid-page':
      return errorResponse('invalid-page', 'Invalid comment page.', 400)
    case 'thread': {
      const result = await loadCommentThreadPage(
        db,
        access,
        user,
        page.threadId,
        page.request,
      )
      if (result.kind === 'not-found')
        return errorResponse('not-found', 'Comment not found.', 404)
      if (result.kind === 'invalid-page')
        return errorResponse('invalid-page', 'Invalid comment page.', 400)
      return Response.json({ threads: [result.thread], page: result.page })
    }
    case 'panel':
      return Response.json({
        threads: await loadCommentThreads(db, access, user),
      })
    default:
      return assertNever(page)
  }
}

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const user = requireUser(context)

  const rawPayload = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null
  if (rawPayload?.intent === 'anchor-resolutions') {
    if (
      typeof rawPayload.versionId !== 'string' ||
      typeof rawPayload.targetPath !== 'string' ||
      typeof rawPayload.frameToken !== 'string' ||
      typeof rawPayload.generation !== 'number' ||
      !Number.isSafeInteger(rawPayload.generation) ||
      !Array.isArray(rawPayload.results)
    ) {
      return errorResponse(
        'invalid-comment-anchor',
        'Invalid anchor results.',
        400,
      )
    }
    const db = createDb()
    const access = await loadCommentAccess(db, user, params.id)
    if (!access) return errorResponse('not-found', 'Shareable not found.', 404)
    if (
      !(await storeAnchorResolutions(db, access, {
        versionId: rawPayload.versionId,
        targetPath: rawPayload.targetPath,
        frameToken: rawPayload.frameToken,
        generation: rawPayload.generation,
        results: rawPayload.results,
      }))
    )
      return errorResponse(
        'invalid-comment-anchor',
        'Invalid anchor results.',
        400,
      )
    return Response.json({ ok: true })
  }
  const payload = parseCommentPayload(rawPayload)
  if (!payload) {
    return errorResponse('invalid-comment-body', 'Invalid comment body.', 400)
  }
  const db = createDb()
  const access = await loadCommentAccess(db, user, params.id)
  if (!access) return errorResponse('not-found', 'Shareable not found.', 404)
  const result = await handleCommentMutation(db, access, user, payload, {
    waitUntil: (promise) => context.get(ctxContext).waitUntil(promise),
  })

  switch (result.kind) {
    case 'ok':
      return Response.json(result)
    case 'thread-capacity':
    case 'rate-limited':
      return commentPostRefusalResponse(result)
    case 'version-conflict':
      return errorResponse(
        'version_conflict',
        'The version changed. Select the text again.',
        409,
      )
    case 'invalid-body':
      return errorResponse('invalid-comment-body', 'Invalid comment body.', 400)
    case 'invalid-anchor':
      return errorResponse(
        'invalid-comment-anchor',
        'Invalid comment anchor.',
        400,
      )
    case 'invalid-thread':
      return errorResponse('not-found', 'Comment not found.', 404)
    case 'invalid-message':
      return errorResponse('not-found', 'Comment message not found.', 404)
    case 'closed-thread':
      return errorResponse('closed-thread', 'Comment thread is resolved.', 409)
    case 'forbidden':
      return errorResponse('forbidden', 'Forbidden.', 403)
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to save comment.', 502)
    case 'not-found':
      return errorResponse('not-found', 'Shareable not found.', 404)
    default: {
      return assertNever(result)
    }
  }
}

function handleCommentMutation(
  db: ReturnType<typeof createDb>,
  access: NonNullable<Awaited<ReturnType<typeof loadCommentAccess>>>,
  user: ReturnType<typeof requireUser>,
  payload: CommentPayload,
  options: Parameters<typeof createCommentThread>[5],
) {
  const mutationOptions = {
    ...options,
    ...(payload.clientMutationId
      ? { originMutationId: payload.clientMutationId, originUserId: user.id }
      : {}),
  }
  switch (payload.intent) {
    case 'create-thread':
      return createCommentThread(
        db,
        access,
        user,
        payload.body,
        payload.anchor,
        mutationOptions,
      )
    case 'reply':
      return replyToCommentThread(
        db,
        access,
        user,
        payload.threadId,
        payload.body,
        mutationOptions,
      )
    case 'resolve':
    case 'reopen':
      return changeComment(
        db,
        access,
        user,
        {
          kind: 'update',
          threadId: payload.threadId,
          resolved: payload.intent === 'resolve',
        },
        mutationOptions,
      )
    case 'update-message':
      return changeComment(
        db,
        access,
        user,
        { kind: 'update', messageId: payload.messageId, body: payload.body },
        mutationOptions,
      )
    case 'delete-message':
      return changeComment(
        db,
        access,
        user,
        { kind: 'delete', messageId: payload.messageId },
        mutationOptions,
      )
    case 'delete-thread':
      return changeComment(
        db,
        access,
        user,
        { kind: 'delete', threadId: payload.threadId },
        mutationOptions,
      )
    default: {
      return assertNever(payload)
    }
  }
}

type CommentPayload = (
  | {
      intent: 'create-thread'
      body: string
      anchor?: CommentAnchorPayload
    }
  | { intent: 'reply'; threadId: string; body: string }
  | { intent: 'resolve' | 'reopen'; threadId: string }
  | { intent: 'update-message'; messageId: string; body: string }
  | { intent: 'delete-message'; messageId: string }
  | { intent: 'delete-thread'; threadId: string }
) & { clientMutationId?: string }

type CommentAnchorPayload = CommentAnchorInput | PdfPageAnchorInput

function parseCommentPayload(body: unknown): CommentPayload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const raw = body as {
    intent?: unknown
    threadId?: unknown
    messageId?: unknown
    body?: unknown
    anchor?: unknown
    clientMutationId?: unknown
  }
  const clientMutationId = parseClientMutationId(raw.clientMutationId)
  if (raw.intent === 'create-thread' && typeof raw.body === 'string') {
    if (raw.body.length > MAX_COMMENT_BODY_LENGTH) return null
    const anchor = parseAnchor(raw.anchor)
    if (raw.anchor !== undefined && !anchor) return null
    return withClientMutationId(
      { intent: raw.intent, body: raw.body, ...(anchor ? { anchor } : {}) },
      clientMutationId,
    )
  }
  if (
    raw.intent === 'reply' &&
    typeof raw.threadId === 'string' &&
    typeof raw.body === 'string'
  ) {
    if (
      !validThreadId(raw.threadId) ||
      raw.body.length > MAX_COMMENT_BODY_LENGTH
    ) {
      return null
    }
    return withClientMutationId(
      { intent: raw.intent, threadId: raw.threadId, body: raw.body },
      clientMutationId,
    )
  }
  if (
    (raw.intent === 'resolve' || raw.intent === 'reopen') &&
    typeof raw.threadId === 'string'
  ) {
    if (!validThreadId(raw.threadId)) return null
    return withClientMutationId(
      { intent: raw.intent, threadId: raw.threadId },
      clientMutationId,
    )
  }
  if (
    raw.intent === 'update-message' &&
    typeof raw.messageId === 'string' &&
    typeof raw.body === 'string'
  ) {
    if (
      !validThreadId(raw.messageId) ||
      raw.body.length > MAX_COMMENT_BODY_LENGTH
    ) {
      return null
    }
    return withClientMutationId(
      { intent: raw.intent, messageId: raw.messageId, body: raw.body },
      clientMutationId,
    )
  }
  if (raw.intent === 'delete-message' && typeof raw.messageId === 'string') {
    if (!validThreadId(raw.messageId)) return null
    return withClientMutationId(
      { intent: raw.intent, messageId: raw.messageId },
      clientMutationId,
    )
  }
  if (raw.intent === 'delete-thread' && typeof raw.threadId === 'string') {
    if (!validThreadId(raw.threadId)) return null
    return withClientMutationId(
      { intent: raw.intent, threadId: raw.threadId },
      clientMutationId,
    )
  }
  return null
}

function withClientMutationId<
  T extends Omit<CommentPayload, 'clientMutationId'>,
>(
  payload: T,
  clientMutationId: string | undefined,
): T & { clientMutationId?: string } {
  return clientMutationId ? { ...payload, clientMutationId } : payload
}

function parseClientMutationId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.length === 0 || value.length > 128) return undefined
  return value
}

function parsePdfPageAnchor(
  raw: Record<string, unknown>,
): PdfPageAnchorInput | null {
  const keys = Object.keys(raw)
  if (
    keys.length !== 3 ||
    !isPdfPageNumber(raw.pageNumber) ||
    typeof raw.versionId !== 'string' ||
    raw.versionId.length === 0 ||
    raw.versionId.length > 128
  )
    return null
  return {
    kind: 'pdf-page',
    pageNumber: raw.pageNumber,
    versionId: raw.versionId,
  }
}

function parseAnchor(value: unknown): CommentAnchorPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.kind === 'pdf-page') return parsePdfPageAnchor(raw)
  if (raw.kind !== undefined || raw.pageNumber !== undefined) return null
  if (
    (raw.selectorFormat !== undefined &&
      raw.selectorFormat !== 'normalized-v1') ||
    (raw.selectorFormat === 'normalized-v1' &&
      typeof raw.versionId !== 'string') ||
    typeof raw.quotedText !== 'string' ||
    typeof raw.prefixText !== 'string' ||
    typeof raw.suffixText !== 'string' ||
    typeof raw.textStart !== 'number' ||
    typeof raw.textEnd !== 'number' ||
    (raw.cssPath !== null && typeof raw.cssPath !== 'string') ||
    (raw.targetPath !== undefined && typeof raw.targetPath !== 'string')
  ) {
    return null
  }
  return {
    selectorFormat: raw.selectorFormat as CommentAnchorInput['selectorFormat'],
    textHash: raw.textHash as string | undefined,
    locus: parseTextLocus(raw.locus),
    ambiguousAtCreation: raw.ambiguousAtCreation as boolean | undefined,
    versionId: raw.versionId as string | undefined,
    quotedText: raw.quotedText,
    prefixText: raw.prefixText,
    suffixText: raw.suffixText,
    textStart: raw.textStart,
    textEnd: raw.textEnd,
    cssPath: raw.cssPath,
    ...(typeof raw.targetPath === 'string'
      ? { targetPath: raw.targetPath }
      : {}),
  }
}

function validThreadId(value: string): boolean {
  return value.length > 0 && value.length <= 128
}
