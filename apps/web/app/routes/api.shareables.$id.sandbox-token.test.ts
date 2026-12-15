import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RouterContextProvider } from 'react-router'
import { verifySandboxTokenDetailed } from '~/lib/sandbox-token'
import { linkDomainContext, userContext } from '~/middleware/context'
import type { SessionUser } from '~/lib/user'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const SECRET = 'test-secret-with-enough-entropy-for-hmac'
const state = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('cloudflare:workers', () => ({
  env: {
    APP_ENV: 'production',
    ARTIFACT_DELIVERY_STAGE: 'usercontent',
    BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-hmac',
  },
}))
vi.mock('~/services/db.server', () => ({
  createDb: () => state.db,
  withDb: (run: (db: unknown) => unknown) => run(state.db),
}))

import { loader } from './api.shareables.$id.sandbox-token'

const viewer = {
  id: 'u1',
  email: 'u1@example.com',
  workspaceId: 'ws1',
  hd: 'example.com',
} as SessionUser

let fixture: ReturnType<typeof createMigratedInMemoryDb>

beforeEach(() => {
  fixture = createMigratedInMemoryDb()
  state.db = fixture.db
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at, storage_used_bytes, link_sharing_enabled)
      VALUES ('ws1', 'example.com', 'Example', '2026-01-01', 0, 1);
    INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
      VALUES ('owner1', 'owner1@example.com', 1, 'Owner', '2026-01-01', '2026-01-01', 'ws1'),
             ('u1', 'u1@example.com', 1, 'Viewer', '2026-01-01', '2026-01-01', 'ws1');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'owner1', 'owner1', 'Home', '2026-01-01', '2026-01-01');
  `)
})

afterEach(async () => {
  await fixture.db.destroy()
})

function seedArtifact({
  id = 'abc123def4',
  kind = 'static_site',
  name = 'index.html',
  entrypoint = '/index.html',
  visibility = 'workspace',
  versions = [{ id: 'v1', status: 'published', publishedAt: '2026-01-01' }],
  current = 'v1',
}: {
  id?: string
  kind?: string
  name?: string
  entrypoint?: string
  visibility?: string
  versions?: Array<{ id: string; status: string; publishedAt: string | null }>
  current?: string
} = {}) {
  fixture.sqlite
    .prepare(
      `INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id)
       VALUES (?, 'ws1', 'owner1', ?, ?, ?, '2026-01-01', '2026-01-01', 'c1')`,
    )
    .run(id, name, kind, visibility)
  for (const version of versions)
    fixture.sqlite
      .prepare(
        `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, 10, 'hash', 'owner1', '2026-01-01', ?)`,
      )
      .run(
        version.id,
        id,
        kind,
        version.status,
        entrypoint,
        `ws1/${id}/${version.id}/${name}`,
        version.publishedAt,
      )
  fixture.sqlite
    .prepare('UPDATE shareables SET current_version_id = ? WHERE id = ?')
    .run(current, id)
  if (visibility === 'link')
    fixture.sqlite
      .prepare(
        "UPDATE shareables SET link_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = ?",
      )
      .run(id)
}

function loaderArgs({
  id = 'abc123def4',
  versionId,
  user = viewer,
  linkDomain = false,
}: {
  id?: string
  versionId?: string
  user?: SessionUser | null
  linkDomain?: boolean
} = {}) {
  const context = new RouterContextProvider()
  context.set(userContext, user)
  if (linkDomain) context.set(linkDomainContext, { shareableId: id })
  const url = new URL(
    `https://artifactshare.test/api/shareables/${id}/sandbox-token${
      versionId ? `?version=${versionId}` : ''
    }`,
  )
  return { context, params: { id }, url, request: new Request(url) } as never
}

async function tokenPayload(response: Response) {
  const body = (await response.json()) as { sandboxUrl: string }
  const token = new URL(body.sandboxUrl).searchParams.get('__as_token')
  return { body, verified: await verifySandboxTokenDetailed(token!, SECRET) }
}

describe('/api/shareables/:id/sandbox-token', () => {
  test('refuses a signed-out viewer of an artifact that is not link shared', async () => {
    seedArtifact()

    const response = await loader(loaderArgs({ user: null }))

    expect(response.status).toBe(401)
  })

  test('returns a fresh static-site sandbox URL for a workspace member', async () => {
    seedArtifact()

    const response = await loader(loaderArgs())

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const { body, verified } = await tokenPayload(response)
    expect(body.sandboxUrl).toMatch(
      /^https:\/\/a-abc123def4--v-7631\.artifactshareusercontent\.com\/\?__as_token=/,
    )
    expect(verified).toMatchObject({
      ok: true,
      payload: {
        uid: 'u1',
        wid: 'ws1',
        aid: 'abc123def4',
        vid: 'v1',
        fid: 'ws1/abc123def4/v1/index.html',
        t: 'static_site',
      },
    })
  })

  test.each([
    ['html_page', 'html', 'demo.html', '/demo.html'],
    ['markdown_page', 'md', 'notes.md', '/notes.md'],
  ])(
    'returns a fresh sandbox URL for a named %s entrypoint',
    async (kind, renderType, name, entrypoint) => {
      seedArtifact({ id: 'html123abc', kind, name, entrypoint })

      const response = await loader(loaderArgs({ id: 'html123abc' }))

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        sandboxUrl: string
        renderType: string
      }
      expect(body.renderType).toBe(renderType)
      expect(new URL(body.sandboxUrl).pathname).toBe(entrypoint)
      expect(body.sandboxUrl).not.toContain('as_next=')
    },
  )

  test('refreshes the selected published historical version', async () => {
    seedArtifact({
      id: 'html123abc',
      kind: 'html_page',
      name: 'demo.html',
      entrypoint: '/demo.html',
      versions: [
        { id: 'v1', status: 'published', publishedAt: '2026-01-01' },
        { id: 'v2', status: 'published', publishedAt: '2026-01-02' },
      ],
      current: 'v2',
    })

    const response = await loader(
      loaderArgs({ id: 'html123abc', versionId: 'v1' }),
    )

    expect(response.status).toBe(200)
    const { body, verified } = await tokenPayload(response)
    expect(body.sandboxUrl).toContain(
      'a-html123abc--v-7631.artifactshareusercontent.com',
    )
    expect(new URL(body.sandboxUrl).pathname).toBe('/demo.html')
    expect(verified).toMatchObject({
      ok: true,
      payload: { vid: 'v1', fid: 'ws1/html123abc/v1/demo.html' },
    })
  })

  test.each([
    ['pending', '2026-01-01'],
    ['published', null],
  ])(
    'refuses an implicit current version without publication (%s, %s)',
    async (status, publishedAt) => {
      seedArtifact({
        kind: 'html_page',
        versions: [{ id: 'v1', status, publishedAt }],
      })

      const response = await loader(loaderArgs())

      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not-found' })
    },
  )

  test('does not sign a skill folder for a workspace member who can use it', async () => {
    seedArtifact({ name: 'SKILL.md', entrypoint: '/SKILL.md' })
    fixture.sqlite.exec(
      "UPDATE shareables SET artifact_kind = 'skill' WHERE id = 'abc123def4'",
    )

    const response = await loader(loaderArgs())

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not-found' })
  })

  test('does not return a token to a viewer who cannot open the artifact', async () => {
    seedArtifact({ visibility: 'private' })

    const response = await loader(loaderArgs())

    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })

  test('signs anonymous current-version tokens on the link domain', async () => {
    seedArtifact({ visibility: 'link' })

    const response = await loader(
      loaderArgs({ versionId: 'old', linkDomain: true }),
    )

    const { body, verified } = await tokenPayload(response)
    expect(body.sandboxUrl).toMatch(
      /^https:\/\/l-abc123def4--v-7631\.artifactshareusercontent\.com\/\?__as_token=/,
    )
    expect(verified).toMatchObject({
      ok: true,
      payload: { uid: null, vid: 'v1' },
    })
  })

  test('refuses an anonymous token for a link whose publication was suspended', async () => {
    seedArtifact({ visibility: 'link' })
    fixture.sqlite.exec(
      "UPDATE shareables SET link_suspended_at = '2026-01-02' WHERE id = 'abc123def4'",
    )

    const response = await loader(loaderArgs({ user: null }))

    expect(response.status).toBe(404)
  })
})
