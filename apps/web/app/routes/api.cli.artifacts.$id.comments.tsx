import { parseCommentPageQuery } from '~/services/comment/comment-message-window.server'
import {
  commentPostRefusalResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { cliReadAuthority } from '~/lib/cli-authority-policy'
import {
  ArtifactIdParamsSchema,
  CommentActionResponseSchema,
  CommentDeleteResponseSchema,
  CommentPostResponseSchema,
  CommentPostRequestSchema,
  CommentRequestSchema,
  CommentsListResponseSchema,
  type CommentActionRequest,
  type CommentPostRequest,
} from '@artifactshare/contract'
import { errorResponse } from '~/lib/api-errors'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { ctxContext, getCliAuthority, requireUser } from '~/middleware/context'
import { authorizeAgentArtifactRead } from '~/modules/access'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import {
  shareUrl,
  toAgentCommentThread,
  agentCommentMutationFields,
  agentCommentDeletionFields,
} from '~/services/artifact/artifact-readback.server'
import {
  COMMENT_THREAD_LIST_LIMIT,
  changeComment,
  postArtifactComment,
  type ChangeCommentInput,
  type CommentMutationResult,
  type PostArtifactCommentInput,
  type PostArtifactCommentResult,
} from '~/services/comment/comments.server'
import { loadCommentAccess } from '~/services/comment/comment-access.server'
import {
  loadCommentThreads,
  loadCommentThreadPage,
} from '~/services/comment/comment-threads.server'
import { withDb } from '~/services/db.server'
import { recordBotRead } from '~/services/security/security-audit.server'
import type { Route } from './+types/api.cli.artifacts.$id.comments'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params, request }: Route.LoaderArgs) {
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data
  const url = new URL(request.url)
  return await withDb(async (db) => {
    const authority = cliReadAuthority(getCliAuthority(context))
    if (authority === 'denied') return cliScopeDeniedResponse()
    const agentRead =
      authority !== null
        ? await authorizeAgentArtifactRead(db, user, authority, id)
        : null
    if (agentRead?.kind === 'missing-viewer') {
      return new Response('Unauthorized', { status: 401 })
    }
    if (agentRead?.kind === 'denied') {
      return refusalResponse('artifact-not-found')
    }
    const access = await loadCommentAccess(
      db,
      user,
      id,
      agentRead?.kind === 'authorized' ? agentRead.authorization : undefined,
    )
    if (!access) return refusalResponse('artifact-not-found')
    const page = parseCommentPageQuery(url.searchParams)
    if (page.kind === 'invalid-page')
      return errorResponse('invalid-page', 'Invalid comment page.', 400)
    let threads
    if (page.kind === 'thread') {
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
      threads = [result.thread]
    } else threads = await loadCommentThreads(db, access, user)
    recordBotRead(db, context, 'artifact.read', { type: 'shareable', id })
    return Response.json(
      CommentsListResponseSchema.parse({
        artifact_id: id,
        share_url: shareUrl(url.origin, id, access.visibility),
        comments: threads.map(toAgentCommentThread),
        has_more:
          page.kind === 'panel' && threads.length >= COMMENT_THREAD_LIST_LIMIT,
      }),
    )
  })
}

export async function action({ context, params, request }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const rawPayload = await request.json().catch(() => null)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data

  const user = requireUser(context)
  const url = new URL(request.url)
  return await withDb(async (db) => {
    const authority = cliReadAuthority(getCliAuthority(context))
    if (authority === 'denied') return cliScopeDeniedResponse()
    let agentReadAuthorization
    if (authority !== null) {
      if (hasActionField(rawPayload)) return cliScopeDeniedResponse()
      const agentRead = await authorizeAgentArtifactRead(
        db,
        user,
        authority,
        id,
      )
      if (agentRead.kind === 'missing-viewer') {
        return new Response('Unauthorized', { status: 401 })
      }
      if (agentRead.kind === 'denied') {
        return refusalResponse('artifact-not-found')
      }
      agentReadAuthorization = agentRead.authorization
    }
    if (hasActionField(rawPayload)) {
      const parsedPayload = CommentRequestSchema.safeParse(rawPayload)
      if (
        !parsedPayload.success ||
        !isCommentActionRequest(parsedPayload.data)
      ) {
        return errorResponse('invalid-comment', 'Invalid comment payload.', 400)
      }
      const actionPayload = parsedPayload.data
      const access = await loadCommentAccess(db, user, id)
      if (!access) return refusalResponse('artifact-not-found')
      const options = {
        waitUntil: (promise: Promise<unknown>) =>
          context.get(ctxContext).waitUntil(promise),
      }
      const result = await changeComment(
        db,
        access,
        user,
        commentChangeInput(actionPayload),
        options,
      )
      if (result.kind === 'rate-limited' || result.kind === 'thread-capacity')
        return commentPostRefusalResponse(result)
      if (result.kind !== 'ok') return actionErrorResponse(result.kind)

      if (actionPayload.action === 'delete') {
        if (!('deleted' in result)) return actionErrorResponse('commit-failed')
        return Response.json(
          CommentDeleteResponseSchema.parse({
            artifact_id: id,
            share_url: shareUrl(url.origin, id, access.visibility),
            thread_id: result.threadId,
            deleted: true,
            thread_deleted: result.threadDeleted,
            ...(result.deletedMessageId
              ? { deleted_message_id: result.deletedMessageId }
              : {}),
            ...agentCommentDeletionFields(result),
          }),
        )
      }

      return Response.json(
        CommentActionResponseSchema.parse({
          artifact_id: id,
          share_url: shareUrl(url.origin, id, access.visibility),
          thread_id: result.threadId,
          ...agentCommentMutationFields(result),
        }),
      )
    }

    const postPayload =
      rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
        ? {
            ...rawPayload,
            agent:
              'agent' in rawPayload && typeof rawPayload.agent === 'string'
                ? rawPayload.agent
                : undefined,
          }
        : rawPayload
    const parsedPost = CommentPostRequestSchema.safeParse(postPayload)
    if (!parsedPost.success) {
      if (
        parsedPost.error.issues.every(
          (issue) =>
            issue.code === 'custom' &&
            issue.path[0] === 'quote' &&
            issue.message ===
              'A quote can only anchor a new thread, not a reply.',
        )
      )
        return postErrorResponse('quote-on-reply')
      return errorResponse('invalid-comment', 'Invalid comment payload.', 400)
    }
    const result = await postArtifactComment(
      db,
      user,
      id,
      commentPostInput(parsedPost.data),
      {
        agentProfileId: authority !== null ? authority.agentProfileId : null,
        agentReadAuthorization,
        waitUntil: (promise) => context.get(ctxContext).waitUntil(promise),
      },
    )
    if (result.kind === 'rate-limited' || result.kind === 'thread-capacity')
      return commentPostRefusalResponse(result)
    if (result.kind !== 'ok') return postErrorResponse(result.kind)
    recordBotRead(db, context, 'comment.post', { type: 'shareable', id })
    return Response.json(
      CommentPostResponseSchema.parse({
        artifact_id: id,
        share_url: shareUrl(url.origin, id, result.visibility),
        thread_id: result.threadId,
        reply: result.reply,
        ...agentCommentMutationFields(result),
      }),
    )
  })
}

function commentChangeInput(payload: CommentActionRequest): ChangeCommentInput {
  switch (payload.action) {
    case 'edit':
      return {
        kind: 'update' as const,
        messageId: payload.message_id,
        body: payload.body,
      }
    case 'resolve':
    case 'reopen':
      return {
        kind: 'update' as const,
        threadId: payload.thread_id,
        resolved: payload.action === 'resolve',
      }
    case 'delete':
      if (payload.message_id) {
        return {
          kind: 'delete',
          threadId: payload.thread_id,
          messageId: payload.message_id,
        }
      }
      return {
        kind: 'delete',
        threadId: payload.thread_id,
      }
  }
}

function commentPostInput(
  payload: CommentPostRequest,
): PostArtifactCommentInput {
  return {
    body: payload.body,
    replyTo: payload.reply_to,
    quote: payload.quote,
    quoteBefore: payload.quote_before,
    quoteAfter: payload.quote_after,
    agent: payload.agent?.trim() || undefined,
    clientMutationId: payload.client_mutation_id,
  }
}

function isCommentActionRequest(
  payload: CommentActionRequest | CommentPostRequest,
): payload is CommentActionRequest {
  return (
    payload.action === 'edit' ||
    payload.action === 'resolve' ||
    payload.action === 'reopen' ||
    payload.action === 'delete'
  )
}

function actionErrorResponse(
  kind: Exclude<
    CommentMutationResult['kind'],
    'ok' | 'thread-capacity' | 'rate-limited'
  >,
): Response {
  switch (kind) {
    case 'invalid-body':
      return errorResponse('invalid-comment', 'Invalid comment body.', 400)
    case 'invalid-anchor':
      return errorResponse('invalid-comment', 'Invalid comment anchor.', 400)
    case 'invalid-message':
      return errorResponse(
        'message-not-found',
        'Comment message not found.',
        404,
      )
    case 'invalid-thread':
      return errorResponse('thread-not-found', 'Comment thread not found.', 404)
    case 'closed-thread':
      return errorResponse(
        'thread-resolved',
        'Comment thread is resolved.',
        409,
      )
    case 'forbidden':
      return refusalResponse('forbidden')
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to change comment.', 502)
  }
}

function postErrorResponse(
  kind: Exclude<
    PostArtifactCommentResult['kind'],
    'ok' | 'thread-capacity' | 'rate-limited'
  >,
): Response {
  switch (kind) {
    case 'quote-on-reply':
      return errorResponse(
        'quote-on-reply',
        'A quote can only anchor a new thread, not a reply.',
        400,
      )
    case 'quote-unsupported':
      return errorResponse(
        'quote-unsupported',
        'This artifact does not support quoted-text comments.',
        400,
      )
    case 'quote-not-found':
      return errorResponse(
        'quote-not-found',
        'The quoted text was not found in the artifact.',
        400,
      )
    case 'invalid-body':
      return errorResponse('invalid-comment', 'Invalid comment body.', 400)
    case 'invalid-anchor':
      return errorResponse('invalid-comment', 'Invalid comment anchor.', 400)
    case 'invalid-thread':
    case 'invalid-message':
      return errorResponse('thread-not-found', 'Comment thread not found.', 404)
    case 'closed-thread':
      return errorResponse(
        'thread-resolved',
        'Comment thread is resolved.',
        409,
      )
    case 'forbidden':
      return refusalResponse('forbidden')
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to save comment.', 502)
  }
}

function hasActionField(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'action')
  )
}
