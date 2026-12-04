import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { r2OnMemory } from '~/test/r2-on-memory'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  linkHost: true,
  stage: 'usercontent',
  bucket: null as R2Bucket | null,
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
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { linkDomainContext, userContext } from '~/middleware/context'
import { loader } from './a.$id.text'

const AT = '2026-01-01T00:00:00.000Z'
const PAST = '2020-01-01T00:00:00.000Z'
const SOURCES = {
  v1: '# Old notes\n\nThe first draft.\n',
  v2: '# Notes\n\n- current body text\n',
}

type World = {
  plan?: 'free' | 'team'
  visibility?: 'private' | 'workspace' | 'link'
  kind?: string
  entrypoint?: string
  linkSuspended?: boolean
  linkExpired?: boolean
}

async function seedWorld(world: World = {}) {
  sqliteRef.current?.close()
  const { sqlite } = createMigratedInMemoryDb()
  sqliteRef.current = sqlite
  const kind = world.kind ?? 'markdown_page'
  sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at, plan, link_sharing_enabled)
      VALUES ('ws1', 'example.com', 'Workspace', '${AT}',
        '${world.plan ?? 'team'}', 1);
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'u1@example.com', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES ('ws1', 'u1', 'member', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}', '${AT}');
  `)
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        current_version_id, created_at, updated_at, container_id,
        link_expires_at, link_suspended_at
      ) VALUES ('abc123def4', 'ws1', 'u1', 'notes.md', ?, ?, 'v2', ?, ?,
        'inbox-1', ?, ?)`,
    )
    .run(
      kind,
      world.visibility ?? 'link',
      AT,
      AT,
      world.linkExpired ? PAST : null,
      world.linkSuspended ? AT : null,
    )
  state.bucket = r2OnMemory()
  for (const [id, source] of Object.entries(SOURCES)) {
    sqlite
      .prepare(
        `INSERT INTO versions (
          id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
          size_bytes, sha256, created_by_id, created_at, published_at
        ) VALUES (?, 'abc123def4', ?, 'published', ?, ?, 1, 'sha', 'u1', ?, ?)`,
      )
      .run(id, kind, world.entrypoint ?? '/notes.md', `${id}-key`, AT, AT)
    await state.bucket.put(`${id}-key`, source)
  }
}

function args(search = '', method = 'GET', id = 'abc123def4') {
  const context = new Map([
    [userContext, state.user],
    [linkDomainContext, state.linkHost ? { shareableId: 'abc123def4' } : null],
  ] as [unknown, unknown][])
  const host = state.linkHost
    ? 'abc123def4.artifactshare.link'
    : 'artifactshare.com'
  return {
    context,
    params: { id },
    request: new Request(`https://${host}/a/${id}/text${search}`, { method }),
  } as never
}

const textHeaders = {
  'cache-control': 'private, no-store',
  'content-security-policy': "default-src 'none'; sandbox",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
}

beforeEach(async () => {
  state.user = null
  state.linkHost = true
  state.stage = 'usercontent'
  await seedWorld()
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

test('serves the current Markdown source of a link artifact to an anonymous reader', async () => {
  const response = await loader(args())

  expect(response.status).toBe(200)
  expect(Object.fromEntries(response.headers)).toMatchObject({
    ...textHeaders,
    'content-type': 'text/markdown; charset=utf-8',
  })
  expect(await response.text()).toBe(SOURCES.v2)
})

test('serves the Markdown entrypoint of a static site', async () => {
  await seedWorld({ kind: 'static_site', entrypoint: '/index.md' })

  const response = await loader(args())

  expect(response.headers.get('content-type')).toBe(
    'text/markdown; charset=utf-8',
  )
  expect(await response.text()).toBe(SOURCES.v2)
})

test('answers HEAD with the headers and no body', async () => {
  const response = await loader(args('', 'HEAD'))

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe(
    'text/markdown; charset=utf-8',
  )
  expect(await response.text()).toBe('')
})

test('accepts the current version pin and lets a member read history', async () => {
  expect(await (await loader(args('?version=v2'))).text()).toBe(SOURCES.v2)

  state.user = { id: 'u1' }
  state.linkHost = false
  expect(await (await loader(args('?version=v1'))).text()).toBe(SOURCES.v1)
  expect(await (await loader(args())).text()).toBe(SOURCES.v2)
})

test.each([
  ['a workspace artifact', { visibility: 'workspace' as const }, '', 404],
  ['a private artifact', { visibility: 'private' as const }, '', 404],
  ['a low-trust link', { plan: 'free' as const }, '', 404],
  ['a suspended link', { linkSuspended: true }, '', 404],
  ['an expired link', { linkExpired: true }, '', 404],
  ['an earlier version', {}, '?version=v1', 404],
  ['a PDF', { kind: 'pdf', entrypoint: '/notes.pdf' }, '', 404],
] as const)(
  'refuses %s to an anonymous reader without content',
  async (_name, world, search, status) => {
    await seedWorld(world)

    const response = await loader(args(search))

    expect(response.status).toBe(status)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      ...textHeaders,
      'content-type': 'text/plain; charset=utf-8',
    })
    const body = await response.text()
    expect(body).toBe('Not found')
  },
)

test('refuses another artifact on the link host', async () => {
  const response = await loader(args('', 'GET', 'other12345'))

  expect(response.status).toBe(404)
  expect(await response.text()).toBe('Not found')
})

test('refuses while artifact delivery is unavailable', async () => {
  state.stage = 'disabled'

  const response = await loader(args())

  expect(response.status).toBe(503)
  expect(await response.text()).toBe('Unavailable')
})

test('refuses methods other than GET and HEAD', async () => {
  const response = await loader(args('', 'POST'))

  expect(response.status).toBe(405)
  expect(await response.text()).toBe('Method not allowed')
})
