import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { verifySandboxTokenDetailed } from '~/lib/sandbox-token'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  linkHost: false,
  lowTrust: false,
  stage: 'usercontent',
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      APP_ENV: 'production',
      BETTER_AUTH_SECRET: 'test',
      DB: createD1MockFromSqliteRef(sqliteRef),
      get ARTIFACT_DELIVERY_STAGE() {
        return state.stage
      },
    },
  }
})
vi.mock('~/modules/sharing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/sharing')>()),
  anonymousLinkLowTrust: () => Promise.resolve(state.lowTrust),
}))
import { linkDomainContext, userContext } from '~/middleware/context'
import { loader } from './a.$id.body'

const AT = '2026-01-01T00:00:00.000Z'
const PAST = '2020-01-01T00:00:00.000Z'

type World = {
  visibility?: 'private' | 'workspace' | 'project' | 'link'
  kind?: string
  current?: string
  versionStatus?: 'uploading' | 'published' | 'failed'
  publishedAt?: string | null
  linkSuspended?: boolean
  linkExpired?: boolean
  memberStatus?: 'active' | 'removed'
}

function seedWorld(world: World = {}) {
  sqliteRef.current?.close()
  const { sqlite } = createMigratedInMemoryDb()
  sqliteRef.current = sqlite
  const kind = world.kind ?? 'html_page'
  sqlite
    .prepare(
      `INSERT INTO workspaces (
        id, hd, name, created_at, plan, link_sharing_enabled
      ) VALUES ('ws1', 'example.com', 'Workspace', ?, 'team', 1)`,
    )
    .run(AT)
  sqlite
    .prepare(
      `INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at, workspace_id
      ) VALUES ('u1', 'u1@example.com', 1, 'Viewer', ?, ?, 'ws1')`,
    )
    .run(AT, AT)
  sqlite
    .prepare(
      `INSERT INTO workspace_members (
        workspace_id, user_id, role, status, removed_at, created_at, updated_at
      ) VALUES ('ws1', 'u1', 'member', ?, ?, ?, ?)`,
    )
    .run(
      world.memberStatus ?? 'active',
      world.memberStatus === 'removed' ? AT : null,
      AT,
      AT,
    )
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (
        id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
        updated_at
      ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Files', ?, ?)`,
    )
    .run(AT, AT)
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        current_version_id, created_at, updated_at, container_id,
        link_expires_at, link_suspended_at
      ) VALUES ('abc123def4', 'ws1', 'u1', 'Protected title', ?, ?, ?, ?, ?,
        'inbox-1', ?, ?)`,
    )
    .run(
      kind,
      world.visibility ?? 'link',
      world.current ?? 'v1',
      AT,
      AT,
      world.linkExpired ? PAST : null,
      world.linkSuspended ? AT : null,
    )
  const version = sqlite.prepare(
    `INSERT INTO versions (
      id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
      size_bytes, sha256, created_by_id, created_at, published_at
    ) VALUES (?, 'abc123def4', ?, ?, '/start.html', 'body-key', 1, 'sha', 'u1',
      ?, ?)`,
  )
  for (const id of ['v1', 'v2'])
    version.run(
      id,
      kind,
      world.versionStatus ?? 'published',
      AT,
      world.publishedAt === undefined ? AT : world.publishedAt,
    )
  return sqlite
}

function args(version = 'v1', method = 'GET', id = 'abc123def4') {
  const context = new Map([
    [userContext, state.user],
    [linkDomainContext, state.linkHost ? { shareableId: 'abc123def4' } : null],
  ] as [unknown, unknown][])
  return {
    context,
    params: { id },
    request: new Request(
      `https://${state.linkHost ? 'abc123def4.artifactshare.link' : 'artifactshare.com'}/a/${id}/body?version=${version}`,
      { method },
    ),
  } as never
}

beforeEach(() => {
  state.user = { id: 'u1' }
  state.linkHost = false
  state.lowTrust = false
  state.stage = 'usercontent'
  seedWorld()
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

test.each(['html_page', 'markdown_page', 'static_site', 'pdf', 'video'])(
  'opens pinned %s history with independent 60-second tokens',
  async (kind) => {
    seedWorld({ kind, current: 'v2' })
    const tokens = []
    for (let i = 0; i < 2; i++) {
      const response = await loader(args())
      expect(response.status).toBe(302)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      expect(new URL(response.headers.get('Location')!).pathname).toBe(
        '/start.html',
      )
      const token = new URL(response.headers.get('Location')!).searchParams.get(
        '__as_token',
      )!
      const verified = await verifySandboxTokenDetailed(token, 'test')
      expect(verified.ok).toBe(true)
      if (!verified.ok) throw new Error('Expected signed token')
      expect(verified.payload).toMatchObject({
        standalone: true,
        uid: 'u1',
        vid: 'v1',
      })
      expect(
        verified.payload.exp - Math.floor(Date.now() / 1000),
      ).toBeGreaterThanOrEqual(59)
      expect(
        verified.payload.exp - Math.floor(Date.now() / 1000),
      ).toBeLessThanOrEqual(60)
      tokens.push(verified.payload.jti)
    }
    expect(tokens[0]).not.toBe(tokens[1])
  },
)

test.each(
  [false, true].flatMap((linkHost) =>
    ['html_page', 'static_site'].map((kind) => [linkHost, kind] as const),
  ),
)(
  'anonymous host=%s kind=%s requires current pin and non-low-trust authority',
  async (linkHost, kind) => {
    state.user = null
    state.linkHost = linkHost
    seedWorld({ kind })
    expect((await loader(args())).status).toBe(302)
    for (const change of [
      { lowTrust: true },
      { current: 'v2' },
      { linkExpired: true },
      { linkSuspended: true },
      { visibility: 'workspace' as const },
    ]) {
      const { lowTrust = false, ...world } = change as World & {
        lowTrust?: boolean
      }
      state.lowTrust = lowTrust
      seedWorld({ kind, ...world })
      const response = await loader(args())
      expect(response.status).toBe(404)
      expect(response.headers.has('Location')).toBe(false)
      const body = await response.text()
      expect(body).toContain('Return to the viewer')
      expect(body).toContain('<section lang="ja">')
      expect(body).toContain(
        '本文を表示できないか、閲覧権限がなくなっています。',
      )
      expect(body).toContain('ビューアーに戻る</a>')
      expect(body).not.toMatch(/body-key|Protected title|__as_token/)
    }
  },
)

test.each([
  ['uploading', AT, 404],
  ['published', null, 404],
  ['published', AT, 302],
] as const)(
  'version status=%s and published_at=%s returns %s',
  async (versionStatus, publishedAt, expectedStatus) => {
    seedWorld({ versionStatus, publishedAt })
    const response = await loader(args())
    expect(response.status).toBe(expectedStatus)
    if (expectedStatus === 302) {
      const token = new URL(response.headers.get('Location')!).searchParams.get(
        '__as_token',
      )!
      expect(await verifySandboxTokenDetailed(token, 'test')).toMatchObject({
        ok: true,
        payload: { vid: 'v1', standalone: true },
      })
    } else {
      expect(response.headers.has('Location')).toBe(false)
      expect(await response.text()).not.toMatch(
        /body-key|Protected title|__as_token/,
      )
    }
  },
)

test.each([
  [
    'access removed',
    { visibility: 'workspace' as const, memberStatus: 'removed' as const },
    'v1',
    'GET',
    404,
  ],
  ['nonexistent', {}, 'missing', 'GET', 404],
  ['unsupported', { kind: 'spa' }, 'v1', 'GET', 404],
  ['unavailable', { stage: 'disabled' }, 'v1', 'GET', 503],
  ['missing pin', {}, '', 'GET', 400],
  ['HEAD', {}, 'v1', 'HEAD', 405],
  ['POST', {}, 'v1', 'POST', 405],
] as const)(
  'denies %s without credentials or content',
  async (_name, changes, version, method, status) => {
    const { stage, ...world } = changes as World & { stage?: string }
    if (stage) state.stage = stage
    seedWorld(world)
    const response = await loader(args(version, method))
    expect(response.status).toBe(status)
    expect(response.headers.has('Location')).toBe(false)
    expect(await response.text()).not.toMatch(
      /body-key|Protected title|__as_token/,
    )
  },
)

test('a workspace artifact opens for a member who still has access', async () => {
  seedWorld({ visibility: 'workspace', memberStatus: 'active' })
  expect((await loader(args())).status).toBe(302)
})

test('link host cannot address another artifact', async () => {
  state.linkHost = true
  expect((await loader(args('v1', 'GET', 'other12345'))).status).toBe(404)
})

test('a signed-in browser on the link host has only anonymous current-version authority', async () => {
  state.linkHost = true
  seedWorld({ kind: 'static_site' })
  const response = await loader(args())
  expect(response.status).toBe(302)
  const url = new URL(response.headers.get('Location')!)
  expect(
    await verifySandboxTokenDetailed(
      url.searchParams.get('__as_token')!,
      'test',
    ),
  ).toMatchObject({
    ok: true,
    payload: { uid: null, kind: 'link', vid: 'v1', standalone: true },
  })
  seedWorld({ kind: 'static_site', current: 'v2' })
  expect((await loader(args())).headers.has('Location')).toBe(false)
})
