import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const state = vi.hoisted(() => ({ db: null as unknown }))
const fetchShareOgImageMock = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({
  env: { APP_ENV: 'production', BETTER_AUTH_URL: 'https://artifactshare.com' },
}))
vi.mock('~/services/db.server', () => ({ createDb: () => state.db }))
vi.mock('~/services/og/og-image-worker.server', () => ({
  fetchShareOgImage: fetchShareOgImageMock,
}))

import { loader, safeOwnerAvatarUrl } from './a.$id.og-image'

const pngResponse = new Response(new Uint8Array([137, 80, 78, 71]), {
  headers: { 'content-type': 'image/png' },
})

let fixture: ReturnType<typeof createMigratedInMemoryDb>

beforeEach(() => {
  vi.clearAllMocks()
  fetchShareOgImageMock.mockResolvedValue(pngResponse)
  fixture = createMigratedInMemoryDb()
  state.db = fixture.db
})

afterEach(async () => {
  await fixture.db.destroy()
})

function seedShare({
  id = 'link123abc',
  visibility = 'link',
  linkSharing = 1,
  ownerName = 'Owner',
  ownerImage = null as string | null,
  currentFile = true,
}: {
  id?: string
  visibility?: string
  linkSharing?: number
  ownerName?: string
  ownerImage?: string | null
  currentFile?: boolean
} = {}) {
  fixture.sqlite
    .prepare(
      `INSERT INTO workspaces (id, name, created_at, plan, link_sharing_enabled)
       VALUES ('ws1', 'Workspace', '2026-01-01', 'plus', ?)`,
    )
    .run(linkSharing)
  fixture.sqlite
    .prepare(
      `INSERT INTO users (id, email, email_verified, name, image, created_at, updated_at, workspace_id)
       VALUES ('owner123', 'owner@example.com', 1, ?, ?, '2026-01-01', '2026-01-01', 'ws1')`,
    )
    .run(ownerName, ownerImage)
  fixture.sqlite.exec(`
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'owner123', 'owner123', 'Home', '2026-01-01', '2026-01-01');
  `)
  fixture.sqlite
    .prepare(
      `INSERT INTO shareables (id, workspace_id, owner_user_id, name, derived_title, artifact_kind, visibility, created_at, updated_at, container_id, link_expires_at)
       VALUES (?, 'ws1', 'owner123', 'demo.html', 'Demo Report', 'html_page', ?, '2026-01-01', '2026-01-01', 'c1', '2099-01-01T00:00:00.000Z')`,
    )
    .run(id, visibility)
  if (!currentFile) return
  fixture.sqlite
    .prepare(
      `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
       VALUES ('v1', ?, 'html_page', 'published', '/index.html', ?, 10, 'hash', 'owner123', '2026-01-01', '2026-01-01')`,
    )
    .run(id, `artifacts/${id}/v1/index.html`)
  fixture.sqlite
    .prepare("UPDATE shareables SET current_version_id = 'v1' WHERE id = ?")
    .run(id)
}

function load(id = 'link123abc', origin = 'https://artifactshare.com') {
  return loader({
    params: { id },
    request: new Request(`${origin}/a/${id}/og-image?v=2026-06-29`),
  })
}

describe('/a/:id/og-image loader', () => {
  test('renders an Open Graph image for link shares', async () => {
    seedShare({ ownerImage: 'https://artifactshare.com/api/avatar/owner123' })

    const response = await load()

    expect(response).toBe(pngResponse)
    expect(fetchShareOgImageMock).toHaveBeenCalledWith({
      title: 'Demo Report',
      ownerLabel: 'Owner',
      ownerAvatarUrl: 'https://artifactshare.com/api/avatar/owner123',
      urlLabel: 'link123abc.artifactshare.link',
    })
  })

  test('falls back to owner email when the owner name is empty', async () => {
    seedShare({
      ownerName: '',
      ownerImage: 'https://images.example.com/remote-avatar.png',
    })

    await load()

    expect(fetchShareOgImageMock).toHaveBeenCalledWith({
      title: 'Demo Report',
      ownerLabel: 'owner@example.com',
      ownerAvatarUrl: null,
      urlLabel: 'link123abc.artifactshare.link',
    })
  })

  test('labels the per-ID viewer host without repeating the ID as a path', async () => {
    seedShare()

    await load('link123abc', 'https://link123abc.artifactshare.link')

    expect(fetchShareOgImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ urlLabel: 'link123abc.artifactshare.link' }),
    )
  })

  test('rejects a same-origin URL that only resembles the avatar route', async () => {
    seedShare({
      ownerImage: 'https://artifactshare.com/api/avatar/owner123/untrusted.png',
    })

    await load()

    expect(fetchShareOgImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ ownerAvatarUrl: null }),
    )
  })

  test.each([
    ['a private share', { visibility: 'private' }],
    ['a link share the workspace policy denies', { linkSharing: 0 }],
    ['a link share without a current file', { currentFile: false }],
  ])('hides %s', async (_, seed) => {
    seedShare(seed)

    await expect(load()).rejects.toMatchObject({ status: 404 })
    expect(fetchShareOgImageMock).not.toHaveBeenCalled()
  })
})

describe('safeOwnerAvatarUrl', () => {
  test('rejects credentials on same-origin avatar URLs', () => {
    const value = new URL('https://artifactshare.com/api/avatar/owner123')
    value.username = 'user'
    value.password = 'password'

    expect(
      safeOwnerAvatarUrl(
        value.toString(),
        new URL('https://artifactshare.com/a/demo'),
      ),
    ).toBeNull()
  })
  const canonicalUrl = new URL('https://app.example.com/shared/example')

  test('allows the exact Google profile-image CDN over HTTPS', () => {
    expect(
      safeOwnerAvatarUrl(
        'https://lh3.googleusercontent.com/a/ACg8example=s96-c',
        canonicalUrl,
      ),
    ).toBe('https://lh3.googleusercontent.com/a/ACg8example=s96-c')
    expect(
      safeOwnerAvatarUrl(
        'https://lh3.googleusercontent.com/a-/ALVexample=s96-c',
        canonicalUrl,
      ),
    ).toBe('https://lh3.googleusercontent.com/a-/ALVexample=s96-c')
  })

  test.each([
    'http://lh3.googleusercontent.com/a/example=s96-c',
    'https://lh3.googleusercontent.com.evil.test/a/example=s96-c',
    'https://lh3.googleusercontent.com:444/a/example=s96-c',
    'https://lh3.googleusercontent.com/a/example/nested=s96-c',
    'https://lh3.googleusercontent.com/a/example=s96-c#fragment',
  ])('rejects an unsafe Google avatar URL: %s', (value) => {
    expect(safeOwnerAvatarUrl(value, canonicalUrl)).toBeNull()
  })

  test('rejects Google avatar URLs with credentials', () => {
    const value = new URL('https://lh3.googleusercontent.com/a/example=s96-c')
    value.username = 'user'
    value.password = 'password'

    expect(safeOwnerAvatarUrl(value.toString(), canonicalUrl)).toBeNull()
  })
})
