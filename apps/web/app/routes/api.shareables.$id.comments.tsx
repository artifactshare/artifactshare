import { z } from 'zod'
import { parseTextLocus } from '~/lib/csp-reporter'
import { readJson } from '~/lib/json-body.server'
import { parseCommentPageQuery } from '~/services/comment/comment-message-window.server'
import {
  errorResponse,
  commentPostRefusalResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { isPdfPageNumber, MAX_COMMENT_BODY_LENGTH } from '~/lib/comments'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { ctxContext, requireUser } from '~/middleware/context'
import {
  changeComment,
  createCommentThread,
  replyToCommentThread,
} from '~/services/comment/comments.server'
import {
  parseAnchorResolutionsPayload,
  storeAnchorResolutions,
  type CommentAnchorInput,
  type PdfPageAnchorInput,
} from '~/services/comment/comment-anchors.server'
import { loadCommentAccess } from '~/services/comment/comment-access.server'
import {
  loadCommentThreads,
  loadCommentThreadPage,
} from '~/services/comment/comment-threads.server'
import { createDb } from '~/services/db.server'
import type { Route } from './+types/api.shareables.$id.comments'
import { assertNever } from '~/lib/assert-never'

export const middleware = [requireUserApiMiddleware]

const AnchorResolutionsIntentSchema = z.object({
  intent: z.literal('anchor-resolutions'),
})

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const access = await loadCommentAccess(db, user, params.id)
  if (!access) return refusalResponse('artifact-not-found')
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
    return methodNotAllowed()
  }

  const user = requireUser(context)

  const rawPayload = await readJson(request)
  if (AnchorResolutionsIntentSchema.safeParse(rawPayload).success) {
    const resolutions = parseAnchorResolutionsPayload(rawPayload)
    if (!resolutions) {
      return errorResponse(
        'invalid-comment-anchor',
        'Invalid anchor results.',
        400,
      )
    }
    const db = createDb()
    const access = await loadCommentAccess(db, user, params.id)
    if (!access) return refusalResponse('artifact-not-found')
    if (!(await storeAnchorResolutions(db, access, resolutions)))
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
  if (!access) return refusalResponse('artifact-not-found')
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
      return refusalResponse('forbidden')
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to save comment.', 502)
    case 'not-found':
      return refusalResponse('artifact-not-found')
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
      ? {
          originMutationId: payload.clientMutationId,
          originUserId: user.id,
          clientMutationId: payload.clientMutationId,
        }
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

const CommentIdSchema = z.string().min(1).max(128)
const CommentBodySchema = z.string().max(MAX_COMMENT_BODY_LENGTH)

const CommentPayloadSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal('create-thread'),
    body: CommentBodySchema,
    anchor: z.unknown().optional(),
  }),
  z.object({
    intent: z.literal('reply'),
    threadId: CommentIdSchema,
    body: CommentBodySchema,
  }),
  z.object({
    intent: z.enum(['resolve', 'reopen']),
    threadId: CommentIdSchema,
  }),
  z.object({
    intent: z.literal('update-message'),
    messageId: CommentIdSchema,
    body: CommentBodySchema,
  }),
  z.object({
    intent: z.literal('delete-message'),
    messageId: CommentIdSchema,
  }),
  z.object({
    intent: z.literal('delete-thread'),
    threadId: CommentIdSchema,
  }),
])

const ClientMutationIdSchema = z.object({
  clientMutationId: CommentIdSchema.optional().catch(undefined),
})

function parseCommentPayload(body: unknown): CommentPayload | null {
  const parsed = CommentPayloadSchema.safeParse(body)
  if (!parsed.success) return null
  const { clientMutationId } = ClientMutationIdSchema.parse(body)
  const mutation = clientMutationId ? { clientMutationId } : {}
  if (parsed.data.intent !== 'create-thread')
    return { ...parsed.data, ...mutation }
  const { anchor: rawAnchor, ...thread } = parsed.data
  if (rawAnchor === undefined) return { ...thread, ...mutation }
  const anchor = parseAnchor(rawAnchor)
  return anchor ? { ...thread, anchor, ...mutation } : null
}

const PdfPageAnchorSchema = z.strictObject({
  kind: z.literal('pdf-page'),
  pageNumber: z.custom<number>(isPdfPageNumber),
  versionId: CommentIdSchema,
})

const TextAnchorSchema = z
  .object({
    kind: z.undefined().optional(),
    pageNumber: z.undefined().optional(),
    selectorFormat: z.literal('normalized-v1').optional(),
    textHash: z.string().nullable().optional(),
    locus: z.unknown().optional().transform(parseTextLocus),
    ambiguousAtCreation: z.boolean().optional(),
    versionId: z.string().nullable().optional(),
    quotedText: z.string(),
    prefixText: z.string(),
    suffixText: z.string(),
    textStart: z.number(),
    textEnd: z.number(),
    cssPath: z.string().nullable(),
    targetPath: z.string().optional(),
  })
  .refine(
    (anchor) =>
      anchor.selectorFormat !== 'normalized-v1' ||
      typeof anchor.versionId === 'string',
  )

function parseAnchor(value: unknown): CommentAnchorPayload | null {
  const pdf = PdfPageAnchorSchema.safeParse(value)
  if (pdf.success) return pdf.data
  const text = TextAnchorSchema.safeParse(value)
  if (!text.success) return null
  const anchor = text.data
  return {
    selectorFormat: anchor.selectorFormat,
    textHash: anchor.textHash,
    locus: anchor.locus,
    ambiguousAtCreation: anchor.ambiguousAtCreation,
    versionId: anchor.versionId,
    quotedText: anchor.quotedText,
    prefixText: anchor.prefixText,
    suffixText: anchor.suffixText,
    textStart: anchor.textStart,
    textEnd: anchor.textEnd,
    cssPath: anchor.cssPath,
    ...(anchor.targetPath === undefined
      ? {}
      : { targetPath: anchor.targetPath }),
  }
}
