import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { beforeEach, expect, test, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  write: vi.fn(),
  create: vi.fn(),
  page: vi.fn(),
}))
vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/middleware/auth', () => ({ requireUserApiMiddleware: vi.fn() }))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/comment/comments.server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/services/comment/comments.server')
  >()),
  createCommentThread: mocks.create,
}))
vi.mock('~/services/comment/comment-access.server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/services/comment/comment-access.server')
  >()),
  loadCommentAccess: mocks.access,
}))
vi.mock(
  '~/services/comment/comment-anchors.server',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('~/services/comment/comment-anchors.server')
    >()),
    storeAnchorResolutions: mocks.write,
  }),
)
vi.mock(
  '~/services/comment/comment-threads.server',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('~/services/comment/comment-threads.server')
    >()),
    loadCommentThreadPage: mocks.page,
  }),
)
import { action, loader } from './api.shareables.$id.comments'
import { isAnchorResolution } from '~/services/comment/comment-anchors.server'

const payload = {
  intent: 'anchor-resolutions',
  versionId: 'displayed-v1',
  targetPath: '/index.html',
  frameToken: 'a'.repeat(64),
  generation: 2,
  results: [
    {
      threadId: 'thread-1',
      state: 'attached',
      textStart: 0,
      textEnd: 4,
      textHash: 'b'.repeat(64),
    },
  ],
}
function post(body: unknown) {
  return action({
    request: new Request(
      'https://example.com/api/shareables/artifact/comments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
    params: { id: 'artifact' },
    context: { get: () => ({ waitUntil: vi.fn() }) },
  } as unknown as Parameters<typeof action>[0])
}
const viewer = sessionUser({ id: 'viewer' })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.access.mockResolvedValue({
    shareableId: 'artifact',
    currentVersionId: 'current-v3',
  })
  mocks.write.mockImplementation(async (_db, _access, input) =>
    input.results.every(isAnchorResolution),
  )
})
test('position-only writes preserve the displayed historical version and do not create comments', async () => {
  expect((await post(payload)).status).toBe(200)
  expect(mocks.write).toHaveBeenCalledWith(
    {},
    expect.anything(),
    expect.objectContaining({
      versionId: 'displayed-v1',
      targetPath: '/index.html',
      generation: 2,
    }),
  )
  expect(mocks.create).not.toHaveBeenCalled()
})
test('view authorization is required for write-back', async () => {
  mocks.access.mockResolvedValue(null)
  expect((await post(payload)).status).toBe(404)
  expect(mocks.write).not.toHaveBeenCalled()
})
test.each([
  { state: 'checking' },
  { textStart: -1 },
  { textHash: 'invalid' },
  { textEnd: 0 },
])('rejects malformed or transient results: %j', (patch) => {
  return post({
    ...payload,
    results: [{ ...payload.results[0]!, ...patch }],
  }).then((response) => {
    expect(response.status).toBe(400)
    expect(mocks.write).not.toHaveBeenCalled()
  })
})
test.each([
  { frameToken: 'bad' },
  { generation: Number.NaN },
  { generation: -1 },
  { targetPath: 'x'.repeat(1001) },
  { results: 'none' },
])('rejects a malformed batch before loading access: %j', async (patch) => {
  expect((await post({ ...payload, ...patch })).status).toBe(400)
  expect(mocks.access).not.toHaveBeenCalled()
  expect(mocks.write).not.toHaveBeenCalled()
})
test('rejects cross-artifact or wrong-path results refused by storage', async () => {
  mocks.write.mockResolvedValue(false)
  expect((await post(payload)).status).toBe(400)
})
test('a stale selection uses the existing version_conflict response', async () => {
  mocks.create.mockResolvedValue({ kind: 'version-conflict' })
  const response = await post({
    intent: 'create-thread',
    body: 'Check',
    anchor: {
      selectorFormat: 'normalized-v1',
      versionId: 'displayed-v1',
      quotedText: 'word',
      prefixText: '',
      suffixText: '',
      textStart: 0,
      textEnd: 4,
      textHash: 'b'.repeat(64),
      ambiguousAtCreation: false,
      cssPath: null,
    },
  })
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({
    error: { code: 'version_conflict' },
  })
})

test('forwards a static-site selection location and maps its rejection', async () => {
  mocks.create.mockResolvedValue({ kind: 'invalid-anchor' })
  const anchor = {
    selectorFormat: 'normalized-v1',
    versionId: 'current-v3',
    quotedText: 'word',
    prefixText: '',
    suffixText: '',
    textStart: 0,
    textEnd: 4,
    textHash: 'b'.repeat(64),
    ambiguousAtCreation: false,
    cssPath: null,
    targetPath: '/index.html#/billing',
  }
  const response = await post({
    intent: 'create-thread',
    body: 'Check',
    anchor,
  })
  expect(mocks.create).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.anything(),
    'Check',
    expect.objectContaining({ targetPath: '/index.html#/billing' }),
    expect.anything(),
  )
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    error: { code: 'invalid-comment-anchor' },
  })
  mocks.create.mockClear()
  // A non-string location is a malformed payload, never forwarded.
  expect(
    (
      await post({
        intent: 'create-thread',
        body: 'Check',
        anchor: { ...anchor, targetPath: 42 },
      })
    ).status,
  ).toBe(400)
  expect(mocks.create).not.toHaveBeenCalled()
})

test('forwards a PDF page anchor exactly and refuses malformed ones before any write', async () => {
  mocks.create.mockResolvedValue({ kind: 'invalid-body' })
  const anchor = { kind: 'pdf-page', pageNumber: 12, versionId: 'current-v3' }
  await post({ intent: 'create-thread', body: 'Check', anchor })
  expect(mocks.create).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.anything(),
    'Check',
    anchor,
    expect.anything(),
  )
  mocks.create.mockClear()
  for (const malformed of [
    { ...anchor, pageNumber: 0 },
    { ...anchor, pageNumber: 12.5 },
    { ...anchor, pageNumber: 100_001 },
    { ...anchor, pageNumber: '12' },
    { ...anchor, versionId: '' },
    // A page count from the browser is not accepted as authority.
    { ...anchor, pageCount: 20 },
    { ...anchor, quotedText: 'word' },
    { kind: 'video-time', pageNumber: 12, versionId: 'current-v3' },
  ])
    expect(
      (
        await post({
          intent: 'create-thread',
          body: 'Check',
          anchor: malformed,
        })
      ).status,
    ).toBe(400)
  expect(mocks.create).not.toHaveBeenCalled()
})

test('accepts the pre-deploy text selection payload as a legacy selector', async () => {
  mocks.create.mockResolvedValue({ kind: 'invalid-body' })
  const anchor = {
    quotedText: 'word',
    prefixText: 'before',
    suffixText: 'after',
    textStart: 999,
    textEnd: 1003,
    cssPath: null,
  }
  await post({ intent: 'create-thread', body: 'Check', anchor })
  expect(mocks.create).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.anything(),
    'Check',
    expect.objectContaining({ ...anchor, selectorFormat: undefined }),
    expect.anything(),
  )
})

test.each([
  { headings: ['Teams', 'Training'], block_text: 'Alice Bob' },
  { headings: [1], block_text: 'Alice Bob' },
  null,
])('forwards only valid optional creation locus: %j', async (locus) => {
  mocks.create.mockResolvedValue({ kind: 'invalid-body' })
  await post({
    intent: 'create-thread',
    body: 'Check',
    anchor: {
      quotedText: 'Alice Bob',
      prefixText: '',
      suffixText: '',
      textStart: 0,
      textEnd: 9,
      cssPath: null,
      locus,
    },
  })
  expect(mocks.create).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.anything(),
    'Check',
    expect.objectContaining({
      locus: locus && typeof locus.headings[0] === 'string' ? locus : undefined,
    }),
    expect.anything(),
  )
})

test('browser posting returns durable retry timing and the capacity distinction', async () => {
  mocks.create.mockResolvedValue({
    kind: 'rate-limited',
    retry_after_seconds: 12,
    retry_at: '2026-10-20T00:01:00.000Z',
  })
  const limited = await post({ intent: 'create-thread', body: 'Unsent' })
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBe('12')
  expect(await limited.json()).toMatchObject({
    error: { code: 'rate-limited', details: { retry_after_seconds: 12 } },
  })
  mocks.create.mockResolvedValue({ kind: 'thread-capacity' })
  const full = await post({ intent: 'create-thread', body: 'Unsent' })
  expect(full.status).toBe(409)
  expect(await full.json()).toMatchObject({
    error: { code: 'thread-capacity' },
  })
})

test('browser page reads check current access before cursor errors and load only the target', async () => {
  const get = () =>
    loader({
      url: new URL(
        'https://example.com/api/shareables/artifact/comments?thread_id=thread&before=cursor&limit=50',
      ),
      request: new Request('https://example.com/raw-path?thread_id=wrong'),
      params: { id: 'artifact' },
      context: routeContext({ user: viewer }),
    } as never)
  mocks.access.mockResolvedValue(null)
  expect((await get()).status).toBe(404)
  expect(mocks.page).not.toHaveBeenCalled()
  mocks.access.mockResolvedValue({ shareableId: 'artifact' })
  mocks.page.mockResolvedValue({ kind: 'invalid-page' })
  expect((await get()).status).toBe(400)
  expect(mocks.page).toHaveBeenCalledWith(
    {},
    { shareableId: 'artifact' },
    viewer,
    'thread',
    {
      before: 'cursor',
      aroundMessageId: undefined,
      through: undefined,
      limit: 50,
    },
  )
})

test.each([
  { textHash: 5 },
  { ambiguousAtCreation: 'yes' },
  { selectorFormat: 'normalized-v1' },
  { cssPath: undefined },
  { kind: 'pdf-page' },
])(
  'rejects a create-thread anchor with a wrongly typed field: %j',
  async (patch) => {
    const response = await post({
      intent: 'create-thread',
      body: 'Check',
      anchor: {
        quotedText: 'word',
        prefixText: '',
        suffixText: '',
        textStart: 0,
        textEnd: 4,
        cssPath: null,
        ...patch,
      },
    })
    expect(response.status).toBe(400)
    expect(mocks.create).not.toHaveBeenCalled()
  },
)
