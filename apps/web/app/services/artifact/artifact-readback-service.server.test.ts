vi.mock('./artifact-version-summary.server', () => ({
  loadArtifactVersionSummaries: vi.fn(
    async (_db, artifacts: Array<{ id: string }>) =>
      new Map(
        artifacts.map(({ id }) => [
          id,
          { retain_versions: null, version_count: 2, total_size_bytes: 26 },
        ]),
      ),
  ),
}))
const publisherArtifact = vi.hoisted(() => vi.fn())
vi.mock('~/modules/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/access')>()),
  loadPublisherArtifact: publisherArtifact,
}))
const selectVersion = vi.hoisted(() => vi.fn())
vi.mock('./artifact-version-selection.server', () => ({
  selectArtifactVersion: selectVersion,
}))
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { beforeEach, expect, test, vi } from 'vitest'
import { ArtifactReadResponseSchema } from '@artifactshare/contract'

vi.mock('cloudflare:workers', () => ({ env: { APP_ENV: 'development' } }))

const access = vi.hoisted(() => vi.fn())
const history = vi.hoisted(() => vi.fn())
const fetchSource = vi.hoisted(() => vi.fn())
vi.mock('~/services/comment/comments.server', () => ({
  COMMENT_THREAD_LIST_LIMIT: 50,
}))
vi.mock('~/services/comment/comment-access.server', () => ({
  loadCommentAccess: access,
}))
vi.mock('~/services/comment/comment-threads.server', () => ({
  loadCommentThreads: vi.fn(),
}))
vi.mock('~/services/content.server', () => ({
  fetchArtifactSource: fetchSource,
}))
vi.mock('~/services/owned-shareables.server', () => ({
  listOwnedArtifactVersions: history,
}))
vi.mock('~/services/artifact/artifact-versions.server', () => ({
  listArtifactVersions: history,
}))
vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({
  withDb: (fn: (db: unknown) => unknown) => fn({}),
}))
import { loader as readArtifact } from '~/routes/api.cli.artifacts.$id'
import { loadCommentThreads } from '../comment/comment-threads.server'
import {
  getArtifactReadback,
  getPublisherArtifactReadback,
} from './artifact-readback-service.server'

/** The keys the source fetch asked for, so its other arguments stay free. */
const fetchedKeys = () =>
  fetchSource.mock.calls.map((call: unknown[]) => call[0])

beforeEach(() => {
  // Always a promise, like the real selection, so an extra call cannot throw.
  selectVersion.mockReset().mockResolvedValue({ kind: 'not-found' })
  access.mockReset().mockResolvedValue({
    title: 'Report',
    artifactKind: 'html_page',
    versionSummarySource: {
      id: 's1',
      artifact_kind: 'html_page',
      retain_versions: null,
    },
    currentVersionId: 'v1',
    r2Key: 'artifacts/s1/v1/index.html',
    visibility: 'private',
    linkExpiresAt: null,
    isOwner: true,
    workspaceId: 'ws1',
  })
  fetchSource
    .mockReset()
    .mockResolvedValue({ kind: 'ok', body: '<p>Report</p>', sizeBytes: 13 })
  const row = {
    versionId: 'v1',
    status: 'published',
    sizeBytes: 13,
    createdAt: '2026-09-01T00:00:00Z',
    publishedAt: null,
    isCurrent: true,
    creator: {
      kind: 'human',
      name: 'Author',
      email: 'author@example.com',
      agentProfileId: null,
    },
  }
  history.mockReset().mockResolvedValue({
    versions: [
      { ...row, label: 'Cafe\u0301' },
      { ...row, versionId: 'v0', label: null, isCurrent: false },
    ],
    hasMore: false,
  })
})

for (const workspaceId of ['ws1', 'ws2']) {
  test(`labels survive readback unchanged with creator redaction for ${workspaceId}`, async () => {
    const result = await getArtifactReadback(
      {} as never,
      { workspaceId } as never,
      {
        id: 's1',
        baseUrl: 'https://artifactshare.test',
        include: ['versions'],
      },
    )
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    const data = ArtifactReadResponseSchema.parse(result.data)
    expect(data.versions?.[0]?.label).toBe('Cafe\u0301')
    expect(data.versions?.[1]).not.toHaveProperty('label')
    expect(data.versions?.[0]?.creator?.email).toBe(
      workspaceId === 'ws1' ? 'author@example.com' : null,
    )
  })
}

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

test('unauthorized read never loads labels or source', async () => {
  access.mockResolvedValue(null)
  expect(
    await getArtifactReadback({} as never, {} as never, {
      id: 's1',
      baseUrl: 'https://artifactshare.test',
      include: ['versions'],
    }),
  ).toEqual({ kind: 'not-found' })
  expect(history).not.toHaveBeenCalled()
  expect(fetchSource).not.toHaveBeenCalled()
})

test('included comments retain stored text metadata through the response contract', async () => {
  vi.mocked(loadCommentThreads).mockResolvedValue([
    {
      id: 't1',
      status: 'open',
      messageCount: 0,
      replyCount: 0,
      olderCursor: null,
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      resolvedAt: null,
      canResolve: true,
      messages: [],
      subject: {
        kind: 'text',
        quotedText: 'word',
        prefixText: 'lead ',
        suffixText: '',
        state: 'orphaned',
        positionState: 'needs-check',
        versionId: null,
        selectorFormat: 'normalized-v1',
        ambiguousAtCreation: false,
        targetPath: '/index.html',
        textStart: null,
        textEnd: null,
        cssPath: 'p',
      },
    },
  ])
  const result = await getArtifactReadback(
    {} as never,
    { workspaceId: 'ws1' } as never,
    {
      id: 's1',
      baseUrl: 'https://artifactshare.test',
      include: ['comments'],
    },
  )
  if (result.kind !== 'ok') throw new Error('expected ok')
  expect(
    ArtifactReadResponseSchema.parse(result.data).comments?.[0]!.anchor,
  ).toEqual({
    kind: 'text',
    quoted_text: 'word',
    state: 'orphaned',
    position_state: 'needs-check',
    quote_before: 'lead ',
    quote_after: '',
    version_id: null,
    target_path: '/index.html',
    ambiguous_at_creation: false,
  })
})

for (const isOwner of [true, false]) {
  for (const [current, selected, format] of [
    ['html_page', 'markdown_page', 'markdown'],
    ['markdown_page', 'html_page', 'html'],
  ]) {
    test(`historical source uses selected format for owner=${isOwner} ${format}`, async () => {
      access.mockResolvedValue({
        title: 'Current title',
        artifactKind: current,
        versionSummarySource: {
          id: 's1',
          artifact_kind: current,
          retain_versions: null,
        },
        currentVersionId: 'v2',
        r2Key: 'current',
        visibility: 'workspace',
        isOwner,
        workspaceId: 'ws1',
      })
      selectVersion.mockResolvedValue({
        kind: 'ok',
        version: { id: 'v1', artifact_kind: selected, r2_key: 'old' },
      })
      fetchSource.mockResolvedValue({
        kind: 'ok',
        body: 'old source',
        sizeBytes: 10,
      })
      const result = await getArtifactReadback(
        {} as never,
        { workspaceId: 'ws1' } as never,
        {
          id: 's1',
          version_id: 'v1',
          baseUrl: 'https://artifactshare.test',
          include: ['versions'],
        },
      )
      expect(result).toMatchObject({
        kind: 'ok',
        data: {
          version_id: 'v1',
          format,
          content: 'old source',
          title: 'Current title',
          visibility: 'workspace',
        },
      })
      expect(fetchedKeys()).toEqual(['old'])
      if (!isOwner && result.kind === 'ok')
        expect(result.data.versions).toBeUndefined()
    })
  }
}
// A denied read must not become an existence oracle for a version id.
test.each([
  ['a removed version', { kind: 'version-removed' }],
  [
    'a stored version',
    {
      kind: 'ok',
      version: { id: 'removed', artifact_kind: 'markdown_page', r2_key: 'old' },
    },
  ],
])('an unauthorized read answers not-found for %s', async (_name, selected) => {
  access.mockResolvedValue(null)
  selectVersion.mockResolvedValue(selected)
  expect(
    await getArtifactReadback({} as never, {} as never, {
      id: 's1',
      version_id: 'removed',
      baseUrl: 'https://artifactshare.test',
    }),
  ).toEqual({ kind: 'not-found' })
})
for (const kind of ['not-found', 'version-removed']) {
  test(`historical ${kind} never reads current storage`, async () => {
    selectVersion.mockResolvedValue({ kind })
    expect(
      await getArtifactReadback({} as never, {} as never, {
        id: 's1',
        version_id: 'v0',
        baseUrl: 'https://artifactshare.test',
      }),
    ).toEqual({ kind })
    expect(fetchSource).not.toHaveBeenCalled()
  })
}
test('historical source continuation preserves a surrogate pair at the cap', async () => {
  const source = 'x'.repeat(199999) + '😀tail'
  selectVersion.mockResolvedValue({
    kind: 'ok',
    version: { id: 'v0', artifact_kind: 'markdown_page', r2_key: 'old' },
  })
  fetchSource.mockResolvedValue({
    kind: 'ok',
    body: source,
    sizeBytes: source.length + 2,
  })
  const args = {
    id: 's1',
    version_id: 'v0',
    baseUrl: 'https://artifactshare.test',
  }
  const first = await getArtifactReadback({} as never, {} as never, args)
  if (first.kind !== 'ok' || first.data.next_offset === null)
    throw new Error('expected chunk')
  const second = await getArtifactReadback({} as never, {} as never, {
    ...args,
    offset: first.data.next_offset,
  })
  if (second.kind !== 'ok') throw new Error('expected continuation')
  expect(first.data.content + second.data.content).toBe(source)
  expect(first.data.version_id).toBe('v0')
  expect(second.data.version_id).toBe('v0')
  expect(first.data.content.length).toBe(199999)
})
test('missing historical storage does not fall back to current content', async () => {
  selectVersion.mockResolvedValue({
    kind: 'ok',
    version: { id: 'v0', artifact_kind: 'markdown_page', r2_key: 'old' },
  })
  fetchSource.mockResolvedValue({ kind: 'not-found' })
  expect(
    await getArtifactReadback({} as never, {} as never, {
      id: 's1',
      version_id: 'v0',
      baseUrl: 'https://artifactshare.test',
    }),
  ).toEqual({ kind: 'source-unavailable' })
  expect(fetchedKeys()).toEqual(['old'])
})

for (const selectedStatic of [true, false]) {
  test(`historical reads reject static sites (selected=${selectedStatic})`, async () => {
    if (selectedStatic)
      selectVersion.mockResolvedValue({
        kind: 'ok',
        version: { id: 'v0', artifact_kind: 'static_site', r2_key: 'old' },
      })
    else access.mockResolvedValue({ artifactKind: 'static_site' })
    expect(
      await getArtifactReadback({} as never, {} as never, {
        id: 's1',
        version_id: 'v0',
        baseUrl: 'https://artifactshare.test',
      }),
    ).toEqual({ kind: 'unsupported-kind', artifactKind: 'static_site' })
    expect(fetchSource).not.toHaveBeenCalled()
  })
}

test.each(['html_page', 'static_site'])(
  'authorized %s readback includes summaries while publisher readback hides history totals',
  async (artifactKind) => {
    publisherArtifact.mockResolvedValue({
      id: 's1',
      name: 'report.html',
      derived_title: 'Derived',
      title_override: 'Override',
      visibility: 'private',
      current_version_id: 'v1',
      container_id: null,
      link_expires_at: null,
      retain_versions: 2,
      artifact_kind: artifactKind,
      r2_key: 'source',
    })
    access.mockResolvedValue({
      title: 'Override',
      artifactKind,
      versionSummarySource: {
        id: 's1',
        artifact_kind: artifactKind,
        retain_versions: null,
      },
      currentVersionId: 'v1',
      r2Key: 'source',
      visibility: 'private',
      linkExpiresAt: null,
      isOwner: true,
      workspaceId: 'ws1',
    })
    // Exercise the existing HTTP entry point so older implementations fail on
    // response behavior, rather than on an unavailable service export.
    const url = new URL('https://artifactshare.test/api/cli/artifacts/s1')
    const response = await readArtifact({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 's1' },
      url,
      request: new Request(url, {
        headers: { 'X-ArtifactShare-Static-Metadata': '1' },
      }),
    } as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      id: 's1',
      version_id: 'v1',
      retain_versions: null,
      version_count: 2,
      total_size_bytes: 26,
    })
    const result = await getPublisherArtifactReadback(
      {} as never,
      {} as never,
      {} as never,
      { id: 's1', baseUrl: 'https://artifactshare.test' },
    )
    expect(result).toMatchObject({
      kind: 'ok',
      data: {
        title: 'Override',
        visibility: 'private',
        ...(artifactKind === 'static_site' ? { retain_versions: 2 } : {}),
      },
    })
    if (result.kind === 'ok') {
      expect(result.data).not.toHaveProperty('version_count')
      expect(result.data).not.toHaveProperty('total_size_bytes')
    }
  },
)
