import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  agentAuthority,
  botSessionUser,
  sessionUser,
} from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { securityAuditFixture } from '~/test/security-audit-fixture'

vi.mock('cloudflare:workers', () => ({
  env: { APP_ENV: 'production' },
}))

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const changeCommentMock = vi.hoisted(() => vi.fn())
const loadCommentAccessMock = vi.hoisted(() => vi.fn())
const loadCommentThreadsMock = vi.hoisted(() => vi.fn())
const postArtifactCommentMock = vi.hoisted(() => vi.fn())
const authorizeAgentArtifactReadMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/modules/access', async (original) => ({
  ...(await original<typeof import('~/modules/access')>()),
  authorizeAgentArtifactRead: authorizeAgentArtifactReadMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/comment/comments.server', () => ({
  COMMENT_THREAD_LIST_LIMIT: 50,
  changeComment: changeCommentMock,
  postArtifactComment: postArtifactCommentMock,
}))
vi.mock('~/services/comment/comment-access.server', () => ({
  loadCommentAccess: loadCommentAccessMock,
}))
vi.mock('~/services/comment/comment-threads.server', () => ({
  loadCommentThreads: loadCommentThreadsMock,
}))

import { action, loader } from './api.cli.artifacts.$id.comments'

const THREAD = {
  messageCount: 1,
  replyCount: 0,
  olderCursor: null,
  id: 'thr1',
  status: 'open' as const,
  subject: { kind: 'artifact' as const },
  createdAt: '2026-06-10T00:00:00.000Z',
  updatedAt: '2026-06-10T00:00:00.000Z',
  resolvedAt: null,
  canResolve: true,
  messages: [
    {
      id: 'msg1',
      body: 'First comment',
      agent: null,
      createdAt: '2026-06-10T00:00:00.000Z',
      updatedAt: '2026-06-10T00:00:00.000Z',
      author: {
        id: 'u1',
        name: 'Coji',
        email: 'owner@example.com',
        image: null,
      },
      canEdit: true,
      canDelete: true,
    },
  ],
}

const AGENT_THREAD = {
  message_count: 1,
  reply_count: 0,
  older_cursor: null,
  id: 'thr1',
  status: 'open',
  resolved_at: null,
  created_at: '2026-06-10T00:00:00.000Z',
  updated_at: '2026-06-10T00:00:00.000Z',
  anchor: { kind: 'artifact', quoted_text: null, state: null },
  messages: [
    {
      message_id: 'msg1',
      author_name: 'Coji',
      author_email: 'owner@example.com',
      agent: null,
      body: 'First comment',
      created_at: '2026-06-10T00:00:00.000Z',
      updated_at: '2026-06-10T00:00:00.000Z',
    },
  ],
}

function postArgs(payload: unknown) {
  const waitUntil = vi.fn()
  return {
    context: routeContext({
      user: viewer,
      cliAuthority: authority,
      ctx: { waitUntil },
    }),
    params: { id: 'abc123def4' },
    request: new Request(
      'https://example.com/api/cli/artifacts/abc123def4/comments',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  } as never
}

const owner = sessionUser({
  email: 'owner@example.com',
  hd: 'example.com',
})

let viewer = owner
let authority: CliAuthority | null = null

describe('/api/cli/artifacts/:id/comments', () => {
  test('returns Retry-After and structured timing for shared posting admission refusal', async () => {
    postArtifactCommentMock.mockResolvedValue({
      kind: 'rate-limited',
      retry_after_seconds: 17,
      retry_at: '2026-10-20T00:01:00.000Z',
    })
    const response = await action(postArgs({ body: 'Keep this draft' }))
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('17')
    expect(await response.json()).toMatchObject({
      error: {
        code: 'rate-limited',
        details: {
          retry_after_seconds: 17,
          retry_at: '2026-10-20T00:01:00.000Z',
        },
      },
    })
  })

  beforeEach(() => {
    viewer = owner
    authority = null
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    changeCommentMock.mockReset()
    loadCommentAccessMock.mockReset()
    loadCommentThreadsMock.mockReset()
    postArtifactCommentMock.mockReset()
    authorizeAgentArtifactReadMock.mockReset()
    authority = null
    createDbMock.mockReturnValue({})
    loadCommentAccessMock.mockResolvedValue({
      shareableId: 'abc123def4',
      visibility: 'private',
    })
    loadCommentThreadsMock.mockResolvedValue([THREAD])
    changeCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      thread: THREAD,
      threads: [THREAD],
    })
  })

  test('list and post retain stored text anchor metadata', async () => {
    const thread = {
      ...THREAD,
      subject: {
        kind: 'text',
        quotedText: 'word',
        locus: { headings: ['Teams', 'Training'], block_text: 'word' },
        prefixText: 'lead ',
        suffixText: '',
        state: 'orphaned',
        positionState: 'unchecked',
        versionId: 'v1',
        selectorFormat: 'normalized-v1',
        ambiguousAtCreation: false,
        targetPath: '/index.html',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    }
    const anchor = {
      kind: 'text',
      quoted_text: 'word',
      locus: { headings: ['Teams', 'Training'], block_text: 'word' },
      state: 'orphaned',
      position_state: 'unchecked',
      quote_before: 'lead ',
      quote_after: '',
      version_id: 'v1',
    }
    loadCommentThreadsMock.mockResolvedValue([thread])
    const listed = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)
    expect(await listed.json()).toMatchObject({ comments: [{ anchor }] })
    postArtifactCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      reply: false,
      thread,
    })
    const posted = await action(postArgs({ body: 'Check', quote: 'word' }))
    expect(await posted.json()).toMatchObject({ thread: { anchor } })
  })

  test('list returns a static-site text anchor location', async () => {
    const thread = {
      ...THREAD,
      subject: {
        kind: 'text',
        quotedText: 'word',
        prefixText: '',
        suffixText: '',
        state: 'attached',
        positionState: 'attached',
        versionId: 'v1',
        selectorFormat: 'normalized-v1',
        ambiguousAtCreation: false,
        targetPath: '/index.html#/billing',
        textStart: 0,
        textEnd: 4,
        cssPath: null,
      },
    }
    loadCommentThreadsMock.mockResolvedValue([thread, THREAD])
    const listed = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)
    const body = (await listed.json()) as {
      comments: Array<{ anchor: unknown }>
    }
    expect(body.comments[0]!.anchor).toMatchObject({
      kind: 'text',
      target_path: '/index.html#/billing',
    })
    expect(body.comments[1]!.anchor).toEqual({
      kind: 'artifact',
      quoted_text: null,
      state: null,
    })
  })

  test('list and post return the PDF page and posting version', async () => {
    const thread = {
      ...THREAD,
      subject: {
        kind: 'pdf-page',
        pageNumber: 12,
        versionId: 'v3',
        versionNumber: 3,
        canNavigate: true,
      },
    }
    const anchor = {
      kind: 'artifact',
      quoted_text: null,
      state: null,
      page_number: 12,
      version_id: 'v3',
      version_number: 3,
    }
    loadCommentThreadsMock.mockResolvedValue([thread, THREAD])
    const listed = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)
    const body = (await listed.json()) as {
      comments: Array<{ anchor: unknown }>
    }
    expect(body.comments.map((comment) => comment.anchor)).toEqual([
      anchor,
      { kind: 'artifact', quoted_text: null, state: null },
    ])
    postArtifactCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      reply: true,
      thread,
    })
    const posted = await action(postArgs({ body: 'Done', reply_to: 'thr1' }))
    expect(await posted.json()).toMatchObject({ thread: { anchor } })
  })

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4', '*': 'index.md' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
        { method: 'GET' },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(loadCommentAccessMock).not.toHaveBeenCalled()
    expect(loadCommentThreadsMock).not.toHaveBeenCalled()
  })

  test('denies an unknown authority for POST before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4', '*': 'index.md' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
        {
          method: 'POST',
          body: JSON.stringify({ body: 'Comment', name: 'Project' }),
          headers: { 'content-type': 'application/json' },
        },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(postArtifactCommentMock).not.toHaveBeenCalled()
    expect(changeCommentMock).not.toHaveBeenCalled()
  })

  test('loader returns the agent-shaped threads', async () => {
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)
    const body = await response.json()

    expect(body).toEqual({
      artifact_id: 'abc123def4',
      share_url: 'https://example.com/a/abc123def4',
      comments: [AGENT_THREAD],
      has_more: false,
    })
  })

  test('Agent can list and post comments with DB authorization, but cannot mutate them', async () => {
    const authorization = {
      kind: 'agent-read' as const,
      artifactId: 'abc123def4',
      viewerUserId: 'u1',
      viewerWorkspaceId: 'ws1',
    }
    authority = agentAuthority({ agentProfileId: 'agent-1' })
    authorizeAgentArtifactReadMock.mockResolvedValue({
      kind: 'authorized',
      authorization,
    })
    postArtifactCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      reply: false,
      thread: THREAD,
      visibility: 'private',
    })

    const listed = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)
    expect(listed.status).toBe(200)
    expect(loadCommentAccessMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'abc123def4',
      authorization,
    )

    const posted = await action(postArgs({ body: 'Agent comment' }))
    expect(posted.status).toBe(200)
    expect(postArtifactCommentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'abc123def4',
      expect.objectContaining({ body: 'Agent comment' }),
      expect.objectContaining({
        agentProfileId: 'agent-1',
        agentReadAuthorization: authorization,
      }),
    )

    for (const payload of [
      { action: 'edit', message_id: 'msg1', body: 'No' },
      { action: 'delete', thread_id: 'thr1' },
      { action: 'resolve', thread_id: 'thr1' },
      { action: 'reopen', thread_id: 'thr1' },
    ]) {
      const response = await action(postArgs(payload))
      expect(response.status).toBe(403)
    }
    expect(changeCommentMock).not.toHaveBeenCalled()
  })

  test('Agent missing DB viewer returns 401 before final comment response', async () => {
    authority = agentAuthority()
    authorizeAgentArtifactReadMock.mockResolvedValue({
      kind: 'missing-viewer',
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)

    expect(response.status).toBe(401)
    expect(loadCommentAccessMock).not.toHaveBeenCalled()
  })

  test('loader returns the per-ID URL for a link artifact', async () => {
    loadCommentAccessMock.mockResolvedValue({
      shareableId: 'abc123def4',
      visibility: 'link',
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)

    await expect(response.json()).resolves.toMatchObject({
      share_url: 'https://abc123def4.artifactshare.link/',
    })
  })

  test('loader hides non-viewable artifacts behind not-found', async () => {
    loadCommentAccessMock.mockResolvedValue(null)

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.com/api/cli/artifacts/abc123def4/comments',
      ),
    } as never)

    expect(response.status).toBe(404)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('not-found')
  })

  test('action posts through the shared service and shapes the response', async () => {
    postArtifactCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      reply: false,
      thread: THREAD,
      visibility: 'private',
    })

    const response = await action(
      postArgs({
        body: 'Fix this',
        quote: 'exact text',
        quote_before: 'lead ',
        quote_after: ' tail',
      }),
    )
    const body = await response.json()

    expect(postArtifactCommentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'u1' }),
      'abc123def4',
      {
        body: 'Fix this',
        replyTo: undefined,
        quote: 'exact text',
        quoteBefore: 'lead ',
        quoteAfter: ' tail',
      },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )
    expect(body).toEqual({
      artifact_id: 'abc123def4',
      share_url: 'https://example.com/a/abc123def4',
      thread_id: 'thr1',
      reply: false,
      thread: AGENT_THREAD,
    })
  })

  test('keeps the quote-on-reply wire error for a quoted reply', async () => {
    const response = await action(
      postArgs({ body: 'Reply', reply_to: 'thr1', quote: 'exact text' }),
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'quote-on-reply',
        message: 'A quote can only anchor a new thread, not a reply.',
      },
    })
  })

  test.each([null, 42, false, {}, [], '  ', ' agent ', ` ${'a'.repeat(30)} `])(
    'posts with normalized agent %j',
    async (agent) => {
      postArtifactCommentMock.mockResolvedValue({
        kind: 'ok',
        threadId: 'thr1',
        reply: false,
        thread: THREAD,
        visibility: 'private',
      })
      const response = await action(postArgs({ body: 'First comment', agent }))
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        thread_id: 'thr1',
        reply: false,
      })
      expect(postArtifactCommentMock.mock.calls[0]?.[3].agent).toBe(
        typeof agent === 'string' ? agent.trim() || undefined : undefined,
      )
    },
  )

  test('rejects agents longer than 30 characters after trimming', async () => {
    const response = await action(
      postArgs({ body: 'Comment', agent: ` ${'a'.repeat(31)} ` }),
    )
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid-comment' },
    })
    expect(postArtifactCommentMock).not.toHaveBeenCalled()
  })

  test('action maps service failure kinds to stable codes', async () => {
    const cases = [
      { kind: 'quote-on-reply', status: 400, code: 'quote-on-reply' },
      { kind: 'quote-unsupported', status: 400, code: 'quote-unsupported' },
      { kind: 'quote-not-found', status: 400, code: 'quote-not-found' },
      { kind: 'closed-thread', status: 409, code: 'thread-resolved' },
      { kind: 'invalid-thread', status: 404, code: 'thread-not-found' },
      { kind: 'not-found', status: 404, code: 'not-found' },
      { kind: 'invalid-body', status: 400, code: 'invalid-comment' },
      { kind: 'commit-failed', status: 502, code: 'commit-failed' },
    ] as const

    for (const item of cases) {
      postArtifactCommentMock.mockResolvedValue({ kind: item.kind })
      const response = await action(
        postArgs({ body: 'Done', reply_to: 'thr1' }),
      )
      expect(response.status).toBe(item.status)
      const body = (await response.json()) as { error: { code: string } }
      expect(body.error.code).toBe(item.code)
    }
  })

  test('action rejects quote context without a quote', async () => {
    const response = await action(
      postArgs({ body: 'x', quote_before: 'lead ' }),
    )

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('invalid-comment')
    expect(postArtifactCommentMock).not.toHaveBeenCalled()
  })

  test('action rejects an invalid payload before the service runs', async () => {
    const response = await action(postArgs({ body: '' }))

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('invalid-comment')
    expect(postArtifactCommentMock).not.toHaveBeenCalled()
  })

  test('action rejects unknown action payloads instead of posting them', async () => {
    const response = await action(
      postArgs({ action: 'unknown', body: 'Would otherwise look like a post' }),
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid-comment' },
    })
    expect(postArtifactCommentMock).not.toHaveBeenCalled()
  })

  test('action edits a message through the shared service', async () => {
    const response = await action(
      postArgs({ action: 'edit', message_id: 'msg1', body: 'Updated' }),
    )
    const body = await response.json()

    expect(loadCommentAccessMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'u1' }),
      'abc123def4',
    )
    expect(changeCommentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ shareableId: 'abc123def4' }),
      expect.objectContaining({ id: 'u1' }),
      { kind: 'update', messageId: 'msg1', body: 'Updated' },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )
    expect(body).toEqual({
      artifact_id: 'abc123def4',
      share_url: 'https://example.com/a/abc123def4',
      thread_id: 'thr1',
      thread: AGENT_THREAD,
    })
  })

  test('action resolves and reopens a thread', async () => {
    const resolved = await action(
      postArgs({ action: 'resolve', thread_id: 'thr1' }),
    )
    expect(await resolved.json()).toMatchObject({
      thread_id: 'thr1',
      thread: AGENT_THREAD,
    })
    expect(changeCommentMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ shareableId: 'abc123def4' }),
      expect.objectContaining({ id: 'u1' }),
      { kind: 'update', threadId: 'thr1', resolved: true },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )

    await action(postArgs({ action: 'reopen', thread_id: 'thr1' }))
    expect(changeCommentMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ shareableId: 'abc123def4' }),
      expect.objectContaining({ id: 'u1' }),
      { kind: 'update', threadId: 'thr1', resolved: false },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )
  })

  test('action deletes a message only when it belongs to the thread', async () => {
    changeCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      deleted: true,
      threadDeleted: false,
      thread: THREAD,
      threads: [THREAD],
    })

    const response = await action(
      postArgs({ action: 'delete', thread_id: 'thr1', message_id: 'msg1' }),
    )
    const body = await response.json()

    expect(changeCommentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ shareableId: 'abc123def4' }),
      expect.objectContaining({ id: 'u1' }),
      { kind: 'delete', threadId: 'thr1', messageId: 'msg1' },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )
    expect(body).toEqual({
      artifact_id: 'abc123def4',
      share_url: 'https://example.com/a/abc123def4',
      thread_id: 'thr1',
      deleted: true,
      thread_deleted: false,
      thread: AGENT_THREAD,
    })

    changeCommentMock.mockResolvedValueOnce({ kind: 'invalid-message' })
    const mismatch = await action(
      postArgs({ action: 'delete', thread_id: 'thr1', message_id: 'msg1' }),
    )
    expect(mismatch.status).toBe(404)
    await expect(mismatch.json()).resolves.toMatchObject({
      error: { code: 'message-not-found' },
    })
  })

  test('action deletes a whole thread', async () => {
    changeCommentMock.mockResolvedValue({
      kind: 'ok',
      threadId: 'thr1',
      deleted: true,
      threadDeleted: true,
      threads: [],
    })

    const response = await action(
      postArgs({ action: 'delete', thread_id: 'thr1' }),
    )
    const body = await response.json()

    expect(changeCommentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ shareableId: 'abc123def4' }),
      expect.objectContaining({ id: 'u1' }),
      { kind: 'delete', threadId: 'thr1' },
      expect.objectContaining({ waitUntil: expect.any(Function) }),
    )
    expect(body).toEqual({
      artifact_id: 'abc123def4',
      share_url: 'https://example.com/a/abc123def4',
      thread_id: 'thr1',
      deleted: true,
      thread_deleted: true,
    })
  })

  test('action maps comment action failures to stable codes', async () => {
    const cases = [
      { kind: 'invalid-message', status: 404, code: 'message-not-found' },
      { kind: 'invalid-thread', status: 404, code: 'thread-not-found' },
      { kind: 'forbidden', status: 403, code: 'forbidden' },
      { kind: 'invalid-body', status: 400, code: 'invalid-comment' },
      { kind: 'commit-failed', status: 502, code: 'commit-failed' },
    ] as const

    for (const item of cases) {
      changeCommentMock.mockResolvedValue({ kind: item.kind })
      const response = await action(
        postArgs({ action: 'edit', message_id: 'msg1', body: 'Updated' }),
      )
      expect(response.status).toBe(item.status)
      await expect(response.json()).resolves.toMatchObject({
        error: { code: item.code },
      })
    }
  })

  describe('bot audit', () => {
    function botRequest(
      audit: ReturnType<typeof securityAuditFixture>,
      init?: RequestInit,
    ) {
      authorizeAgentArtifactReadMock.mockResolvedValue({
        kind: 'authorized',
        authorization: { viewerWorkspaceId: 'ws1' },
      })
      return {
        context: routeContext({
          user: botSessionUser(),
          cliAuthority: agentAuthority(),
          ctx: audit.ctx,
        }),
        params: { id: 'abc123def4' },
        request: new Request(
          'https://example.com/api/cli/artifacts/abc123def4/comments',
          init,
        ),
      } as never
    }

    test('a bot reading and posting comments leaves one row for each', async () => {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)
      postArtifactCommentMock.mockResolvedValue({
        kind: 'ok',
        threadId: 'thr1',
        reply: false,
        thread: THREAD,
      })

      const listed = await loader(botRequest(audit))
      const posted = await action(
        botRequest(audit, {
          method: 'POST',
          body: JSON.stringify({ body: 'Looks good' }),
        }),
      )

      expect(listed.status).toBe(200)
      expect(posted.status).toBe(200)
      expect(await audit.records()).toEqual([
        {
          workspace_id: 'ws1',
          actor_type: 'bot',
          actor_id: 'bot1',
          client_type: 'cli_family',
          client_id: 'family-1',
          subject_type: 'shareable',
          subject_id: 'abc123def4',
          action: 'artifact.read',
        },
        {
          workspace_id: 'ws1',
          actor_type: 'bot',
          actor_id: 'bot1',
          client_type: 'cli_family',
          client_id: 'family-1',
          subject_type: 'shareable',
          subject_id: 'abc123def4',
          action: 'comment.post',
        },
      ])
    })

    test('a refused post leaves no row', async () => {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)
      postArtifactCommentMock.mockResolvedValue({ kind: 'forbidden' })

      const posted = await action(
        botRequest(audit, {
          method: 'POST',
          body: JSON.stringify({ body: 'Looks good' }),
        }),
      )

      expect(posted.status).toBe(403)
      expect(await audit.records()).toEqual([])
    })

    test('a failed audit write keeps the posted comment', async () => {
      const audit = securityAuditFixture()
      postArtifactCommentMock.mockResolvedValue({
        kind: 'ok',
        threadId: 'thr1',
        reply: false,
        thread: THREAD,
      })

      const posted = await action(
        botRequest(audit, {
          method: 'POST',
          body: JSON.stringify({ body: 'Looks good' }),
        }),
      )

      expect(posted.status).toBe(200)
      expect(await posted.json()).toMatchObject({ thread_id: 'thr1' })
      await audit.settled()
    })
  })
})
