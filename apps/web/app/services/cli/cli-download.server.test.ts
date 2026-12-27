import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { sessionUser } from '~/test/auth-fixtures'

const bucket = vi.hoisted(() => ({
  objects: new Map<string, Uint8Array<ArrayBuffer>>(),
  requested: [] as string[],
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    BUCKET: {
      get: (key: string) => {
        bucket.requested.push(key)
        const bytes = bucket.objects.get(key)
        return Promise.resolve(
          bytes === undefined
            ? null
            : {
                body: new Blob([bytes]).stream(),
                text: () =>
                  Promise.resolve(new TextDecoder().decode(bytes as never)),
                httpMetadata: { contentType: 'application/octet-stream' },
                size: bytes.length,
                uploaded: new Date('2026-06-09T00:00:00.000Z'),
              },
        )
      },
    },
  },
}))

import {
  getCliDownloadFile,
  getCliDownloadManifest,
} from './cli-download.server'

const AT = '2026-06-09T00:00:00.000Z'
const user = sessionUser({
  id: 'u1',
  email: 'owner@example.com',
  name: 'Owner',
  workspaceId: 'ws1',
  hd: 'example.com',
  locale: 'en',
})

type ArtifactSeed = {
  id: string
  artifactKind: string
  versionId: string
  entrypointPath?: string
  r2Key: string
  sizeBytes?: number
  sha256?: string
  containerId?: string
}

function seedWorld() {
  const fixture = createMigratedInMemoryDb()
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Example', '${AT}');
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'owner@example.com', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-u1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}',
        '${AT}'),
      ('project-a', 'ws1', 'project', NULL, 'u1', 'Project A', '${AT}',
        '${AT}');
  `)
  bucket.objects.clear()
  bucket.requested.length = 0
  return fixture
}

function seedArtifact(sqlite: DatabaseSync, seed: ArtifactSeed) {
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        current_version_id, created_at, updated_at, container_id
      ) VALUES (?, 'ws1', 'u1', 'report', ?, 'private', ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.artifactKind,
      seed.versionId,
      AT,
      AT,
      seed.containerId ?? 'inbox-u1',
    )
  seedVersion(sqlite, seed)
}

function seedVersion(sqlite: DatabaseSync, seed: ArtifactSeed) {
  sqlite
    .prepare(
      `INSERT INTO versions (
        number, id, shareable_id, artifact_kind, status, entrypoint_path,
        r2_key, size_bytes, sha256, created_by_id, created_at, published_at
      ) VALUES (1, ?, ?, ?, 'published', ?, ?, ?, ?, 'u1', ?, ?)`,
    )
    .run(
      seed.versionId,
      seed.id,
      seed.artifactKind,
      seed.entrypointPath ?? '/index.html',
      seed.r2Key,
      seed.sizeBytes ?? 8,
      seed.sha256 ?? 'sha-report',
      AT,
      AT,
    )
}

function seedVersionFile(
  sqlite: DatabaseSync,
  input: {
    versionId: string
    path: string
    r2Key: string
    sizeBytes: number
    mimeType: string
    sha256: string
  },
) {
  sqlite
    .prepare(
      `INSERT INTO version_files (
        id, version_id, path, r2_key, mime_type, size_bytes, sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `${input.versionId}:${input.path}`,
      input.versionId,
      input.path,
      input.r2Key,
      input.mimeType,
      input.sizeBytes,
      input.sha256,
      AT,
    )
}

async function readBody(body: ReadableStream<Uint8Array> | null) {
  return new Uint8Array(await new Response(body).arrayBuffer())
}

describe('getCliDownloadManifest', () => {
  test('returns a single-file manifest for readable Markdown', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'abc123def4',
      artifactKind: 'markdown_page',
      versionId: 'ver123',
      entrypointPath: '/report.md',
      r2Key: 'artifacts/abc123def4/ver123/index.md',
      sizeBytes: 8,
      sha256: 'sha-report',
    })

    const result = await getCliDownloadManifest(db, user, {
      id: 'abc123def4',
      baseUrl: 'https://artifactshare.test',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data).toMatchObject({
      id: 'abc123def4',
      share_url: 'https://artifactshare.test/a/abc123def4',
      version_id: 'ver123',
      artifact_kind: 'markdown_page',
      total_size_bytes: 8,
      project_id: null,
      files: [
        {
          path: '/report.md',
          size_bytes: 8,
          content_type: 'text/markdown; charset=utf-8',
          sha256: 'sha-report',
        },
      ],
    })
    await db.destroy()
  })

  test('returns a static site manifest from version_files', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
      containerId: 'project-a',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver999',
      path: '/index.html',
      r2Key: 'ws1/site123abc/ver999/index.html',
      sizeBytes: 10,
      mimeType: 'text/html',
      sha256: 'sha-index',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver999',
      path: '/assets/app.js',
      r2Key: 'ws1/site123abc/ver999/assets/app.js',
      sizeBytes: 20,
      mimeType: 'text/javascript',
      sha256: 'sha-app',
    })

    const result = await getCliDownloadManifest(db, user, {
      id: 'site123abc',
      baseUrl: 'https://artifactshare.test',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.data.total_size_bytes).toBe(30)
    expect(result.data.project_id).toBe('project-a')
    expect(result.data.files.map((file) => file.path)).toEqual([
      '/assets/app.js',
      '/index.html',
    ])
    expect(bucket.requested).toEqual([])
    await db.destroy()
  })

  test('returns not-found when access is missing', async () => {
    const { db } = seedWorld()

    await expect(
      getCliDownloadManifest(db, user, {
        id: 'nope',
        baseUrl: 'https://artifactshare.test',
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await db.destroy()
  })

  test('returns unsupported-kind for known artifacts outside the download scope', async () => {
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'spa123abcd',
      artifactKind: 'spa',
      versionId: 'ver123',
      r2Key: 'artifacts/spa123abcd/ver123/index.html',
    })

    await expect(
      getCliDownloadManifest(db, user, {
        id: 'spa123abcd',
        baseUrl: 'https://artifactshare.test',
      }),
    ).resolves.toEqual({ kind: 'unsupported-kind', artifactKind: 'spa' })
    await db.destroy()
  })
})

test('a Markdown download carries the images of its version', async () => {
  const { db, sqlite } = seedWorld()
  seedArtifact(sqlite, {
    id: 'md12345678',
    artifactKind: 'markdown_page',
    versionId: 'ver123',
    entrypointPath: '/plan.md',
    r2Key: 'plan',
    sizeBytes: 5,
  })
  seedVersionFile(sqlite, {
    versionId: 'ver123',
    path: '/images/a.png',
    r2Key: 'image',
    sizeBytes: 3,
    mimeType: 'image/png',
    sha256: 'sha-image',
  })
  const bytes = new Uint8Array([1, 2, 3])
  bucket.objects.set('image', bytes)
  const manifest = await getCliDownloadManifest(db, user, {
    id: 'md12345678',
    baseUrl: 'https://artifactshare.test',
  })
  if (manifest.kind !== 'ok') throw new Error(manifest.kind)
  expect(manifest.data.files.map((file) => file.path)).toEqual([
    '/plan.md',
    '/images/a.png',
  ])
  expect(manifest.data.total_size_bytes).toBe(8)
  const image = await getCliDownloadFile(db, user, {
    id: 'md12345678',
    path: '/images/a.png',
  })
  if (image.kind !== 'ok') throw new Error(image.kind)
  expect(image.file).toEqual(manifest.data.files[1])
  expect(await readBody(image.object.body)).toEqual(bytes)
  await expect(
    getCliDownloadFile(db, user, { id: 'md12345678', path: '/other.png' }),
  ).resolves.toEqual({ kind: 'not-found' })
  await db.destroy()
})

describe('getCliDownloadFile', () => {
  beforeEach(() => {
    bucket.requested.length = 0
  })

  test('selects the exact Unicode .data path and version before reading storage', async () => {
    const path = '/data/AA から BB CC_dd.data'
    const key = `ws1/site123abc/ver999${path}`
    const { db, sqlite } = seedWorld()
    seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver999',
      path,
      r2Key: key,
      sizeBytes: 9,
      mimeType: 'application/octet-stream',
      sha256: 'sha-data',
    })
    // The same path under another version must not satisfy this lookup.
    seedArtifact(sqlite, {
      id: 'other123abc',
      artifactKind: 'static_site',
      versionId: 'ver000',
      r2Key: 'ws1/other123abc/ver000/index.html',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver000',
      path: path.slice(0, -5),
      r2Key: `ws1/other123abc/ver000${path.slice(0, -5)}`,
      sizeBytes: 9,
      mimeType: 'application/octet-stream',
      sha256: 'sha-other',
    })
    const bytes = new TextEncoder().encode('データ')
    bucket.objects.set(key, bytes)

    const result = await getCliDownloadFile(db, user, {
      id: 'site123abc',
      path,
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('Expected selected file')
    expect(result.file).toEqual({
      path,
      size_bytes: 9,
      content_type: 'application/octet-stream',
      sha256: 'sha-data',
    })
    expect(await readBody(result.object.body)).toEqual(bytes)
    expect(bucket.requested).toEqual([key])

    bucket.requested.length = 0
    await expect(
      getCliDownloadFile(db, user, {
        id: 'site123abc',
        path: path.slice(0, -5),
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    expect(bucket.requested).toEqual([])
    await db.destroy()
  })

  test('returns original PDF bytes as application/pdf with a .pdf default path', async () => {
    const { db, sqlite } = seedWorld()
    const key = 'ws1/pdf123abcd/ver123/index.pdf'
    const bytes = new Uint8Array([
      ...new TextEncoder().encode('%PDF-1.4\n'),
      0xe2,
      0xe3,
      0xcf,
      0xd3,
      0x0a,
    ])
    seedArtifact(sqlite, {
      id: 'pdf123abcd',
      artifactKind: 'pdf',
      versionId: 'ver123',
      entrypointPath: '',
      r2Key: key,
      sizeBytes: bytes.length,
      sha256: 'sha',
    })
    bucket.objects.set(key, bytes)

    const manifest = await getCliDownloadManifest(db, user, {
      id: 'pdf123abcd',
      baseUrl: 'https://artifactshare.test',
    })
    expect(manifest.kind).toBe('ok')
    if (manifest.kind !== 'ok') return
    expect(manifest.data.files).toEqual([
      {
        path: '/index.pdf',
        size_bytes: bytes.length,
        content_type: 'application/pdf',
        sha256: 'sha',
      },
    ])

    const result = await getCliDownloadFile(db, user, {
      id: 'pdf123abcd',
      path: '/index.pdf',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.file.content_type).toBe('application/pdf')
    expect(await readBody(result.object.body)).toEqual(bytes)
    expect(bucket.requested).toEqual([key])
    await db.destroy()
  })

  test.each([
    ['/画面録画 デモ.mp4', '/画面録画 デモ.mp4'],
    ['', '/index.mp4'],
  ])(
    'returns original video bytes as video/mp4 under %s',
    async (entrypointPath, path) => {
      const { db, sqlite } = seedWorld()
      const key = 'artifacts/vid123abcd/ver123/original.mp4'
      const bytes = new Uint8Array([
        0,
        0,
        0,
        0x18,
        ...new TextEncoder().encode('ftypisom'),
        0xff,
        0x00,
        0x80,
      ])
      seedArtifact(sqlite, {
        id: 'vid123abcd',
        artifactKind: 'video',
        versionId: 'ver123',
        entrypointPath,
        r2Key: key,
        sizeBytes: bytes.length,
        sha256: 'sha',
      })
      bucket.objects.set(key, bytes)

      const manifest = await getCliDownloadManifest(db, user, {
        id: 'vid123abcd',
        baseUrl: 'https://artifactshare.test',
      })
      expect(manifest.kind).toBe('ok')
      if (manifest.kind !== 'ok') return
      expect(manifest.data.artifact_kind).toBe('video')
      expect(manifest.data.files).toEqual([
        {
          path,
          size_bytes: bytes.length,
          content_type: 'video/mp4',
          sha256: 'sha',
        },
      ])

      const result = await getCliDownloadFile(db, user, {
        id: 'vid123abcd',
        path,
      })
      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') return
      expect(result.file.content_type).toBe('video/mp4')
      expect(await readBody(result.object.body)).toEqual(bytes)
      await db.destroy()
    },
  )

  test('returns a static site file selected by manifest path', async () => {
    const { db, sqlite } = seedWorld()
    const key = 'ws1/site123abc/ver999/assets/app.js'
    seedArtifact(sqlite, {
      id: 'site123abc',
      artifactKind: 'static_site',
      versionId: 'ver999',
      r2Key: 'ws1/site123abc/ver999/index.html',
    })
    seedVersionFile(sqlite, {
      versionId: 'ver999',
      path: '/assets/app.js',
      r2Key: key,
      sizeBytes: 20,
      mimeType: 'text/javascript',
      sha256: 'sha-app',
    })
    bucket.objects.set(key, new TextEncoder().encode('console.log(1)'))

    const result = await getCliDownloadFile(db, user, {
      id: 'site123abc',
      path: '/assets/app.js',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.file).toEqual({
      path: '/assets/app.js',
      size_bytes: 20,
      content_type: 'text/javascript',
      sha256: 'sha-app',
    })
    expect(result.object.size).toBe(14)
    expect(bucket.requested).toEqual([key])
    await db.destroy()
  })
})
