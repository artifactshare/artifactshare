import { randomUUID } from 'node:crypto'
import {
  CommentActionResponseSchema,
  CommentDeleteResponseSchema,
  CommentPostResponseSchema,
  CommentsListResponseSchema,
  CommentAnchorSchema,
  type CommentDeleteRequest,
  type CommentPostRequest,
  type CommentReopenRequest,
  type CommentResolveRequest,
  type CommentActionRequest,
} from '@artifactshare/contract'
import type {
  CommentsActionData,
  CommentsDeleteData,
  CommentsListData,
  CommentsPostData,
  OutputMode,
  ParsedArgs,
} from '../types.js'
import { apiGet, apiPost } from '../api.js'
import {
  COMMENTS_DELETE_OPTIONS,
  COMMENTS_EDIT_OPTIONS,
  COMMENTS_LIST_OPTIONS,
  COMMENTS_POST_OPTIONS,
  COMMENTS_THREAD_OPTIONS,
  parseCommandOptions,
} from '../command-options.js'
import { configString } from '../destination.js'
import { serviceError } from '../errors.js'
import { writeFailure, writeSuccess, writeText } from '../output.js'
import { parseArtifactTarget } from '../shared.js'
import { isContract, isRecord } from '../validators.js'
import { withAuthenticatedClient } from './authenticated-client.js'

export async function runCommentsList(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'comments list'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const artifactId = target.artifactId

  const options = parseCommandOptions(COMMENTS_LIST_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const page = new URLSearchParams()
  for (const [key, value] of Object.entries(options.value)) {
    if (value !== undefined) page.set(key, value)
  }

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const result = await client.run(async (call) => {
    const comments = await apiGet(
      `/api/cli/artifacts/${encodeURIComponent(artifactId)}/comments${page.size ? `?${page}` : ''}`,
      call.token,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    return comments.error ? { error: comments.error } : { data: comments.body }
  })
  if (result.error) return await result.recover()

  const contracted = CommentsListResponseSchema.safeParse(result.data)
  const raw = isRecord(result.data) ? result.data : null
  const comments = contracted.success
    ? contracted.data.comments
    : Array.isArray(raw?.comments)
      ? raw.comments
      : []
  if (hasMalformedPageAnchor(comments))
    return writeFailure(command, malformedPageError(), mode)
  const data: CommentsListData = {
    artifact_id: artifactId,
    share_url: configString(
      contracted.success ? contracted.data.share_url : raw?.share_url,
    ),
    comments,
    has_more:
      (contracted.success ? contracted.data.has_more : raw?.has_more) === true,
  }
  writeSuccess(command, data, mode)
  if (!mode.json && comments.length === 0) {
    writeText('No comments yet.\n')
  }
}

export async function runCommentsPost(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'comments post'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const artifactId = target.artifactId

  const options = parseCommandOptions(COMMENTS_POST_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const { body, replyTo, quote, quoteBefore, quoteAfter, agent } = options.value

  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return

  const clientMutationId = randomUUID()
  const result = await client.run(async (call) => {
    const posted = await apiPost(
      `/api/cli/artifacts/${encodeURIComponent(artifactId)}/comments`,
      call.token,
      {
        body,
        reply_to: replyTo,
        quote,
        quote_before: quoteBefore,
        quote_after: quoteAfter,
        ...(agent ? { agent } : {}),
        client_mutation_id: clientMutationId,
      } satisfies CommentPostRequest,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    return posted.error ? { error: posted.error } : { data: posted.body }
  })
  if (result.error) return await result.recover()

  const postedResponse = isContract(CommentPostResponseSchema, result.data)
    ? result.data
    : null
  const postedRaw = isRecord(result.data) ? result.data : null
  const threadId = configString(
    postedResponse?.thread_id ?? postedRaw?.thread_id,
  )
  if (!threadId) {
    return writeFailure(
      command,
      serviceError('Comment was saved but the response had no thread id.'),
      mode,
    )
  }
  if (hasMalformedPageAnchor([postedResponse?.thread ?? postedRaw?.thread]))
    return writeFailure(command, malformedPageError(), mode)
  const data: CommentsPostData = {
    artifact_id: artifactId,
    share_url: configString(postedResponse?.share_url ?? postedRaw?.share_url),
    thread_id: threadId,
    reply: (postedResponse?.reply ?? postedRaw?.reply) === true,
    thread: postedResponse?.thread ?? postedRaw?.thread ?? null,
    changed_message:
      postedResponse?.changed_message ?? postedRaw?.changed_message,
    refresh_required:
      postedResponse?.refresh_required ?? postedRaw?.refresh_required,
  }
  writeSuccess(command, data, mode)
}

export async function runCommentsEdit(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'comments edit'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const options = parseCommandOptions(COMMENTS_EDIT_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)

  const result = await postCommentAction(
    parsed,
    command,
    target.artifactId,
    {
      action: 'edit',
      message_id: options.value.messageId,
      body: options.value.body,
    } satisfies CommentActionRequest,
    mode,
  )
  if (!result) return
  const actionResponse = isContract(CommentActionResponseSchema, result)
    ? result
    : null
  const actionRaw = isRecord(result) ? result : null
  const threadId = configString(
    actionResponse?.thread_id ?? actionRaw?.thread_id,
  )
  const thread = actionResponse?.thread ?? actionRaw?.thread
  if (!threadId) {
    return writeFailure(
      command,
      serviceError('Comment was changed but the response had no thread.'),
      mode,
    )
  }
  writeSuccess(
    command,
    {
      artifact_id: target.artifactId,
      share_url: configString(
        actionResponse?.share_url ?? actionRaw?.share_url,
      ),
      thread_id: threadId,
      thread,
      changed_message:
        actionResponse?.changed_message ?? actionRaw?.changed_message,
      refresh_required:
        actionResponse?.refresh_required ?? actionRaw?.refresh_required,
    } satisfies CommentsActionData,
    mode,
  )
}

export async function runCommentsResolve(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  return await runCommentsStatus(parsed, mode, 'comments resolve', 'resolve')
}

export async function runCommentsReopen(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  return await runCommentsStatus(parsed, mode, 'comments reopen', 'reopen')
}

export async function runCommentsDelete(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'comments delete'
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const options = parseCommandOptions(COMMENTS_DELETE_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)

  let payload: CommentActionRequest = {
    action: 'delete',
    thread_id: options.value.threadId,
  }
  if (options.value.messageId !== undefined) {
    payload = { ...payload, message_id: options.value.messageId }
  }

  const result = await postCommentAction(
    parsed,
    command,
    target.artifactId,
    payload satisfies CommentDeleteRequest,
    mode,
  )
  if (!result) return
  const deleteResponse = isContract(CommentDeleteResponseSchema, result)
    ? result
    : null
  const deleteRaw = isRecord(result) ? result : null
  const responseThreadId = configString(
    deleteResponse?.thread_id ?? deleteRaw?.thread_id,
  )
  if (
    !responseThreadId ||
    (deleteResponse?.deleted ?? deleteRaw?.deleted) !== true
  ) {
    return writeFailure(
      command,
      serviceError('Comment was deleted but the response was incomplete.'),
      mode,
    )
  }
  writeSuccess(
    command,
    {
      artifact_id: target.artifactId,
      share_url: configString(
        deleteResponse?.share_url ?? deleteRaw?.share_url,
      ),
      thread_id: responseThreadId,
      deleted: true,
      deleted_message_id:
        deleteResponse?.deleted_message_id ?? deleteRaw?.deleted_message_id,
      refresh_required:
        deleteResponse?.refresh_required ?? deleteRaw?.refresh_required,
      thread_deleted:
        (deleteResponse?.thread_deleted ?? deleteRaw?.thread_deleted) === true,
      ...((deleteResponse?.thread ?? deleteRaw?.thread) !== undefined
        ? { thread: deleteResponse?.thread ?? deleteRaw?.thread }
        : {}),
    } satisfies CommentsDeleteData,
    mode,
  )
}

async function runCommentsStatus(
  parsed: ParsedArgs,
  mode: OutputMode,
  command: 'comments resolve' | 'comments reopen',
  action: 'resolve' | 'reopen',
): Promise<void> {
  const target = parseArtifactTarget(
    parsed.positionals[0],
    command,
    'Pass an artifact ID or share URL.',
  )
  if (target.error) return writeFailure(command, target.error, mode)
  const options = parseCommandOptions(COMMENTS_THREAD_OPTIONS, parsed.options)
  if (options.error) return writeFailure(command, options.error, mode)
  const threadId = options.value.threadId

  const result = await postCommentAction(
    parsed,
    command,
    target.artifactId,
    action === 'resolve'
      ? ({ action, thread_id: threadId } satisfies CommentResolveRequest)
      : ({ action, thread_id: threadId } satisfies CommentReopenRequest),
    mode,
  )
  if (!result) return
  const actionResponse = isContract(CommentActionResponseSchema, result)
    ? result
    : null
  const actionRaw = isRecord(result) ? result : null
  const responseThreadId = configString(
    actionResponse?.thread_id ?? actionRaw?.thread_id,
  )
  const thread = actionResponse?.thread ?? actionRaw?.thread
  if (!responseThreadId) {
    return writeFailure(
      command,
      serviceError('Comment was changed but the response had no thread.'),
      mode,
    )
  }
  writeSuccess(
    command,
    {
      artifact_id: target.artifactId,
      share_url: configString(
        actionResponse?.share_url ?? actionRaw?.share_url,
      ),
      thread_id: responseThreadId,
      thread,
      changed_message:
        actionResponse?.changed_message ?? actionRaw?.changed_message,
      refresh_required:
        actionResponse?.refresh_required ?? actionRaw?.refresh_required,
    } satisfies CommentsActionData,
    mode,
  )
}

async function postCommentAction(
  parsed: ParsedArgs,
  command:
    | 'comments edit'
    | 'comments resolve'
    | 'comments reopen'
    | 'comments delete',
  artifactId: string,
  payload: CommentActionRequest,
  mode: OutputMode,
) {
  const client = await withAuthenticatedClient({
    command,
    options: parsed.options,
    mode,
  })
  if (!client) return null

  const result = await client.run(async (call) => {
    const action = await apiPost(
      `/api/cli/artifacts/${encodeURIComponent(artifactId)}/comments`,
      call.token,
      payload,
      parsed.options,
      call.init,
      { ...call.errors, artifactTarget: true },
    )
    return action.error ? { error: action.error } : { data: action.body }
  })
  if (result.error) {
    await result.recover()
    return null
  }
  if (result.data === null) {
    writeFailure(
      command,
      serviceError('Comment was changed but the response was empty.'),
      mode,
    )
    return null
  }
  if (isRecord(result.data) && hasMalformedPageAnchor([result.data.thread])) {
    writeFailure(command, malformedPageError(), mode)
    return null
  }
  return result.data
}

// The lenient raw fallback keeps unknown fields from other server versions,
// but a PDF page anchor this CLI understands must be complete and in range.
function hasMalformedPageAnchor(threads: unknown[]): boolean {
  return threads.some((thread) => {
    const anchor = isRecord(thread) ? thread.anchor : undefined
    return (
      isRecord(anchor) &&
      ('page_number' in anchor || 'version_number' in anchor) &&
      !CommentAnchorSchema.safeParse(anchor).success
    )
  })
}

function malformedPageError() {
  return serviceError('A comment had incomplete or invalid PDF page fields.')
}
