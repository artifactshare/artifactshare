import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { sessionUser } from '~/test/auth-fixtures'

const bucket = vi.hoisted(() => ({
  objects: new Map<string, { body: string; contentType?: string }>(),
  requested: [] as string[],
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    BUCKET: {
      get: (key: string) => {
        bucket.requested.push(key)
        const stored = bucket.objects.get(key)
        return Promise.resolve(
          stored === undefined
            ? null
            : {
                body: new Blob([stored.body]).stream(),
                text: () => Promise.resolve(stored.body),
                httpMetadata: stored.contentType
                  ? { contentType: stored.contentType }
                  : undefined,
                size: stored.body.length,
                uploaded: new Date('2026-06-09T00:00:00.000Z'),
              },
        )
      },
    },
  },
}))

import {
  exportSourceErrorResponse,
  getExportAsset,
  getExportSource,
  isHtmlContent,
  isPassiveExportAssetContent,
  normalizeExportPath,
} from './export-source.server'

const AT = '2026-06-09T00:00:00.000Z'
const user = sessionUser({
  id: 'u1',
  email: 'viewer@example.com',
  name: 'Viewer',
  workspaceId: 'ws1',
  hd: 'example.com',
  locale: 'en',
})

type ArtifactSeed = {
  id: string
  artifactKind: string
  versionId?: string
  entrypointPath?: string
  r2Key: string
  fallbackToIndex?: number
}

function seedWorld() {
  const fixture = createMigratedInMemoryDb()
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Example', '${AT}');
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'viewer@example.com', 1, 'Viewer', '${AT}', '${AT}',
        'ws1'),
      ('owner1', 'owner@example.com', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-owner', 'ws1', 'inbox', 'owner1', 'owner1', 'Files',
      '${AT}', '${AT}');
  `)
  bucket.objects.clear()
  bucket.requested.length = 0
  return fixture
}

/**
 * An artifact owned by owner1 and shared with the whole workspace, so the
 * viewer reaches it through the real access rules.
 */
function seedArtifact(sqlite: DatabaseSync, seed: ArtifactSeed) {
  const versionId = seed.versionId ?? 'ver123'
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        current_version_id, created_at, updated_at, container_id
      ) VALUES (?, 'ws1', 'owner1', 'report', ?, 'workspace', ?, ?, ?,
        'inbox-owner')`,
    )
    .run(seed.id, seed.artifactKind, versionId, AT, AT)
  sqlite
    .prepare(
      `INSERT INTO versions (
        number, id, shareable_id, artifact_kind, status, entrypoint_path,
        r2_key, size_bytes, sha256, fallback_to_index, created_by_id,
        created_at, published_at
      ) VALUES (1, ?, ?, ?, 'published', ?, ?, 1, 'sha', ?, 'owner1', ?, ?)`,
    )
    .run(
      versionId,
      seed.id,
      seed.artifactKind,
      seed.entrypointPath ?? '/index.html',
      seed.r2Key,
      seed.fallbackToIndex ?? 0,
      AT,
      AT,
    )
  return versionId
}

function seedVersionFile(
  sqlite: DatabaseSync,
  input: {
    versionId: string
    path: string
    r2Key: string
    mimeType: string
  },
) {
  sqlite
    .prepare(
      `INSERT INTO version_files (
        id, version_id, path, r2_key, mime_type, size_bytes, sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, 1, 'sha', ?)`,
    )
    .run(
      `${input.versionId}:${input.path}`,
      input.versionId,
      input.path,
      input.r2Key,
      input.mimeType,
      AT,
    )
}

describe('normalizeExportPath', () => {
  test('defaults empty paths to /index.html', () => {
    expect(normalizeExportPath('')).toBe('/index.html')
    expect(normalizeExportPath('/')).toBe('/index.html')
    expect(normalizeExportPath(undefined)).toBe('/index.html')
  })

  test('adds a leading slash and strips query and hash', () => {
    expect(normalizeExportPath('about.html')).toBe('/about.html')
    expect(normalizeExportPath('/about.html?tab=1#section')).toBe('/about.html')
  })

  test('decodes percent-encoded path segments', () => {
    expect(normalizeExportPath('/docs/my%20page.html')).toBe(
      '/docs/my page.html',
    )
  })

  test('uses a custom default path', () => {
    expect(normalizeExportPath('', '/index.md')).toBe('/index.md')
  })
})

describe('isHtmlContent', () => {
  test('accepts HTML mime types and extensions', () => {
    expect(isHtmlContent('/index.html', 'text/html; charset=utf-8')).toBe(true)
    expect(isHtmlContent('/page.xhtml', 'application/xhtml+xml')).toBe(true)
    expect(isHtmlContent('/legacy.htm', 'application/octet-stream')).toBe(true)
  })

  test('rejects non-HTML sources', () => {
    expect(isHtmlContent('/assets/app.js', 'text/javascript')).toBe(false)
    expect(isHtmlContent('/styles/app.css', 'text/css')).toBe(false)
  })
})

describe('isPassiveExportAssetContent', () => {
  test('accepts passive print assets', () => {
    expect(isPassiveExportAssetContent('/style.css', 'text/css')).toBe(true)
    expect(isPassiveExportAssetContent('/image.png', 'image/png')).toBe(true)
    expect(isPassiveExportAssetContent('/font.woff2', 'font/woff2')).toBe(true)
  })

  test('rejects active document and script assets', () => {
    expect(isPassiveExportAssetContent('/page.html', 'text/html')).toBe(false)
    expect(isPassiveExportAssetContent('/app.js', 'text/javascript')).toBe(
      false,
    )
    expect(isPassiveExportAssetContent('/fake.png', 'text/javascript')).toBe(
      false,
    )
    expect(isPassiveExportAssetContent('/icon.svg', 'image/svg+xml')).toBe(
      false,
    )
  })
})

describe('getExportSource', () => {
  test('returns markdown source for markdown_page artifacts', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'abc123def4',
      artifactKind: 'markdown_page',
      entrypointPath: '/report.md',
      r2Key: 'ws1/abc123def4/ver123/report.md',
    })
    bucket.objects.set('ws1/abc123def4/ver123/report.md', {
      body: '# Report',
      contentType: 'text/markdown; charset=utf-8',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver123',
      path: '/images/a.png',
      r2Key: 'ws1/abc123def4/ver123/images/a',
      mimeType: 'image/png',
    })

    const result = await getExportSource(db, user, { id: 'abc123def4' })

    expect(result).toEqual({
      kind: 'ok',
      data: {
        kind: 'markdown',
        artifactKind: 'markdown_page',
        path: '/report.md',
        versionId: 'ver123',
        source: '# Report',
        fileName: 'report.md',
        renderedHtml: expect.stringContaining('<h1 id="report">Report</h1>'),
        images: ['/images/a.png'],
      },
    })
    // The exported file has no reporter script, so its contents navigation
    // must work without one, including the narrow-screen disclosure.
    const html = result.kind === 'ok' ? result.data.renderedHtml : ''
    expect(html).toContain(
      '<details class="md-toc-mobile"><summary>Contents</summary>',
    )
    expect(html).not.toContain('class="md-position"')
    await db.destroy()
  })

  test('returns html source for html_page artifacts', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'html123abc',
      artifactKind: 'html_page',
      entrypointPath: '/demo.html',
      r2Key: 'ws1/html123abc/ver123/demo.html',
    })
    bucket.objects.set('ws1/html123abc/ver123/demo.html', {
      body: '<html></html>',
      contentType: 'text/html; charset=utf-8',
    })

    const result = await getExportSource(db, user, { id: 'html123abc' })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      kind: 'html',
      artifactKind: 'html_page',
      path: '/demo.html',
      fileName: 'demo.html',
      source: '<html></html>',
    })
    await db.destroy()
  })

  test('returns html source for a static site path from version_files', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId,
      path: '/about.html',
      r2Key: 'ws1/site123abc/ver999/about.html',
      mimeType: 'text/html',
    })
    bucket.objects.set('ws1/site123abc/ver999/about.html', {
      body: '<html><body>About</body></html>',
      contentType: 'text/html; charset=utf-8',
    })

    const result = await getExportSource(db, user, {
      id: 'site123abc',
      path: '/about.html',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      kind: 'html',
      artifactKind: 'static_site',
      path: '/about.html',
      fileName: 'about.html',
    })
    expect(bucket.requested).toEqual(['ws1/site123abc/ver999/about.html'])
    await db.destroy()
  })

  test('returns index html source for static site fallback routes', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
      fallbackToIndex: 1,
    })
    seedVersionFile(sqlite, {
      versionId,
      path: '/index.html',
      r2Key: 'ws1/site123abc/ver999/index.html',
      mimeType: 'text/html',
    })
    bucket.objects.set('ws1/site123abc/ver999/index.html', {
      body: '<html><body>Dashboard</body></html>',
      contentType: 'text/html; charset=utf-8',
    })

    const result = await getExportSource(db, user, {
      id: 'site123abc',
      path: '/dashboard',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      kind: 'html',
      artifactKind: 'static_site',
      path: '/index.html',
      fileName: 'index.html',
    })
    expect(bucket.requested).toEqual(['ws1/site123abc/ver999/index.html'])
    await db.destroy()
  })

  test('returns nested index html source for static site directory routes', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
      fallbackToIndex: 1,
    })
    for (const path of ['/docs/index.html', '/index.html'])
      seedVersionFile(sqlite, {
        versionId,
        path,
        r2Key: `ws1/site123abc/ver999${path}`,
        mimeType: 'text/html',
      })
    bucket.objects.set('ws1/site123abc/ver999/docs/index.html', {
      body: '<html><body>Docs</body></html>',
      contentType: 'text/html; charset=utf-8',
    })

    const result = await getExportSource(db, user, {
      id: 'site123abc',
      path: '/docs/',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      path: '/docs/index.html',
      fileName: 'index.html',
    })
    expect(bucket.requested).toEqual(['ws1/site123abc/ver999/docs/index.html'])
    await db.destroy()
  })

  test('returns decoded static site paths from version_files', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId,
      path: '/docs/my page.html',
      r2Key: 'ws1/site123abc/ver999/docs/my page.html',
      mimeType: 'text/html',
    })
    bucket.objects.set('ws1/site123abc/ver999/docs/my page.html', {
      body: '<html><body>My Page</body></html>',
      contentType: 'text/html; charset=utf-8',
    })

    const result = await getExportSource(db, user, {
      id: 'site123abc',
      path: '/docs/my%20page.html',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      path: '/docs/my page.html',
      fileName: 'my page.html',
    })
    await db.destroy()
  })

  test('returns not-found when access is missing', async () => {
    const { db } = seedWorld()

    await expect(getExportSource(db, user, { id: 'nope' })).resolves.toEqual({
      kind: 'not-found',
    })
    await db.destroy()
  })

  test('refuses to export an uploaded MP4 without reading storage', async () => {
    // Classify a synthetic MP4 the way an upload does, then export it.
    const { prepareUpload } =
      await import('~/services/upload/upload-quota.server')
    const { db, sqlite } = seedWorld()
    const bytes = new Uint8Array([
      0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ])
    const prepared = await prepareUpload(
      db,
      'ws1',
      'vid123abcd',
      new File([bytes], 'Demo.MP4', { type: 'video/mp4' }),
    )
    if (prepared.kind !== 'ok') throw new Error(prepared.kind)
    seedArtifact(sqlite, {
      id: 'vid123abcd',
      artifactKind: prepared.artifactKind,
      versionId: prepared.versionId,
      entrypointPath: prepared.entrypointPath,
      r2Key: prepared.r2Key,
    })

    const result = await getExportSource(db, user, { id: 'vid123abcd' })

    expect(result).toEqual({ kind: 'unsupported-kind', artifactKind: 'video' })
    expect(bucket.requested).toEqual([])
    await db.destroy()
  })

  test.each([
    ['spa', '/index.html'],
    ['pdf', '/report.pdf'],
  ])(
    'returns unsupported-kind for non-exportable %s artifacts without reading storage',
    async (artifactKind, entrypointPath) => {
      const { db, sqlite } = seedWorld()
      seedArtifact(sqlite, {
        id: 'abc123abcd',
        artifactKind,
        entrypointPath,
        r2Key: `ws1/abc123abcd/ver123${entrypointPath}`,
      })

      const result = await getExportSource(db, user, { id: 'abc123abcd' })

      expect(result).toEqual({ kind: 'unsupported-kind', artifactKind })
      expect(bucket.requested).toEqual([])
      await db.destroy()
    },
  )

  test('returns non-html-source for static site paths that are not HTML', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId,
      path: '/assets/app.js',
      r2Key: 'ws1/site123abc/ver999/assets/app.js',
      mimeType: 'text/javascript',
    })

    const result = await getExportSource(db, user, {
      id: 'site123abc',
      path: '/assets/app.js',
    })

    expect(result).toEqual({
      kind: 'non-html-source',
      path: '/assets/app.js',
      contentType: 'text/javascript',
    })
    expect(bucket.requested).toEqual([])
    await db.destroy()
  })

  test('returns source-unavailable when the stored object is missing', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'abc123def4',
      artifactKind: 'markdown_page',
      entrypointPath: '/index.md',
      r2Key: 'ws1/abc123def4/ver123/index.md',
    })

    await expect(
      getExportSource(db, user, { id: 'abc123def4' }),
    ).resolves.toEqual({ kind: 'source-unavailable' })
    await db.destroy()
  })
})

describe('getExportAsset', () => {
  beforeEach(() => {
    bucket.requested.length = 0
  })

  test('returns a static site asset by path', async () => {
    const { db, sqlite } = seedWorld()
    const versionId = seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId,
      path: '/assets/app.css',
      r2Key: 'ws1/site123abc/ver999/assets/app.css',
      mimeType: 'text/css',
    })
    bucket.objects.set('ws1/site123abc/ver999/assets/app.css', {
      body: 'body { color: red }',
      contentType: 'text/css',
    })

    const result = await getExportAsset(db, user, {
      id: 'site123abc',
      path: '/assets/app.css',
    })

    expect(result).toMatchObject({
      kind: 'ok',
      path: '/assets/app.css',
      contentType: 'text/css',
    })
    if (result.kind !== 'ok') return
    expect(await new Response(result.object.body).text()).toBe(
      'body { color: red }',
    )
    await db.destroy()
  })

  test('returns unsupported-kind for a kind without export assets', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'html123abc',
      artifactKind: 'html_page',
      entrypointPath: '/demo.html',
      r2Key: 'ws1/html123abc/ver123/demo.html',
    })

    await expect(
      getExportAsset(db, user, { id: 'html123abc', path: '/demo.html' }),
    ).resolves.toEqual({
      kind: 'unsupported-kind',
      artifactKind: 'html_page',
    })
    await db.destroy()
  })
})

describe('exportSourceErrorResponse', () => {
  test('maps failure kinds to HTTP statuses', async () => {
    expect(
      (await exportSourceErrorResponse({ kind: 'not-found' }).json()) as {
        error: { code: string }
      },
    ).toMatchObject({ error: { code: 'not-found' } })
    expect(exportSourceErrorResponse({ kind: 'not-found' }).status).toBe(404)

    expect(
      exportSourceErrorResponse({
        kind: 'unsupported-kind',
        artifactKind: 'spa',
      }).status,
    ).toBe(400)

    expect(
      exportSourceErrorResponse({
        kind: 'non-html-source',
        path: '/assets/app.js',
        contentType: 'text/javascript',
      }).status,
    ).toBe(400)

    expect(
      exportSourceErrorResponse({ kind: 'source-unavailable' }).status,
    ).toBe(409)
  })
})
