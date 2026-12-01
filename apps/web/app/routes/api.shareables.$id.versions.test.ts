import type { DatabaseSync } from 'node:sqlite'
import { Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { seedWorkspace, seedUser } from '~/test/db-seed-fixture'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'

const putBundleFileMock = vi.hoisted(() => vi.fn())

const publishMock = vi.hoisted(() => vi.fn())
const publishPrincipalMock = vi.hoisted(() => vi.fn())
const beginStaticSiteBundleVersionUploadSessionMock = vi.hoisted(() => vi.fn())
const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const waitUntilMock = vi.hoisted(() => vi.fn())
const checkUploadAccessMock = vi.hoisted(() => vi.fn())
const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const d1 = vi.hoisted(() => ({ statements: [] as string[] }))

vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  const database = createD1MockFromSqliteRef(sqliteRef)
  return {
    env: {
      APP_ENV: 'development',
      BUCKET: { put: putBundleFileMock },
      DB: {
        prepare: (sql: string) => {
          d1.statements.push(sql)
          return database.prepare(sql)
        },
        batch: database.batch,
      },
    },
  }
})

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/static-site/static-site-upload-session.server', () => ({
  beginStaticSiteBundleVersionUploadSession:
    beginStaticSiteBundleVersionUploadSessionMock,
}))
vi.mock('~/modules/publish', () => ({
  publish: publishMock,
  publishPrincipal: publishPrincipalMock,
}))
vi.mock('~/services/upload/upload-access.server', () => ({
  checkUploadAccess: checkUploadAccessMock,
}))
import { action, loader } from './api.shareables.$id.versions'

let viewer = sessionUser({
  email: 'owner@example.com',
  hd: 'example.com',
})
let authority: CliAuthority | null = null

function actionArgs(form: FormData) {
  return actionArgsFor(
    'https://artifactshare.test/api/shareables/s1/versions',
    form,
  )
}

function actionArgsFor(url: string, form: FormData | undefined, id = 's1') {
  return {
    request: new Request(url, {
      method: 'POST',
      body: form,
    }),
    context: routeContext({
      user: viewer,
      cliAuthority: authority,
      ctx: { waitUntil: waitUntilMock },
    }),
    params: { id },
  } as never
}

async function json(response: Response) {
  return await response.json()
}

const AT = '2026-01-01'

function replaceDatabase() {
  sqliteRef.current?.close()
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  d1.statements.length = 0
  return fixture.sqlite
}

function seedDefaultWorld() {
  const sqlite = replaceDatabase()
  seedWorkspace(sqlite, AT)
  seedUser(sqlite, 'u1', AT)
  seedUser(sqlite, 'u2', AT)
  sqlite.exec(`
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, name, created_at, updated_at
    ) VALUES ('c1', 'ws1', 'inbox', 'u1', 'Inbox', '${AT}', '${AT}');
    INSERT INTO shareables (
      id, workspace_id, owner_user_id, name, artifact_kind, visibility,
      current_version_id, created_at, updated_at, container_id
    ) VALUES
      ('s1', 'ws1', 'u1', 'Report', 'html_page', 'private', 'v9', '${AT}',
        '${AT}', 'c1'),
      ('abc123def4', 'ws1', 'u1', 'Other', 'html_page', 'private', 'v1',
        '${AT}', '${AT}', 'c1');
    INSERT INTO versions (
      id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
      size_bytes, sha256, created_by_id, created_at, published_at
    ) VALUES
      ('v9', 's1', 'html_page', 'published', '/index.html', 'test/index.html',
        1, 'test', 'u1', '${AT}', '${AT}'),
      ('v1', 'abc123def4', 'html_page', 'published', '/index.html',
        'test/index.html', 1, 'test', 'u1', '${AT}', '${AT}');
  `)
  return sqlite
}

function makeLinkArtifact(id: string) {
  sqliteRef.current
    ?.prepare(`UPDATE shareables SET visibility = 'link' WHERE id = ?`)
    .run(id)
}

describe('/api/shareables/:id/versions', () => {
  test.each(['', '?artifact_kind=static_site'])(
    'denies unknown authority before version upload %s',
    async (query) => {
      authority = {
        kind: 'unknown',
      } as unknown as CliAuthority
      const form = new FormData()
      form.set(
        'file',
        new File(['<p>test</p>'], 'index.html', { type: 'text/html' }),
      )
      const response = await action(
        actionArgsFor(
          `https://example.test/api/shareables/abc123def4/versions${query}`,
          form,
          'abc123def4',
        ),
      )
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'scope-denied' },
      })
      expect(publishMock).not.toHaveBeenCalled()
      expect(
        beginStaticSiteBundleVersionUploadSessionMock,
      ).not.toHaveBeenCalled()
      expect(putBundleFileMock).not.toHaveBeenCalled()
    },
  )

  afterEach(() => {
    sqliteRef.current?.close()
    sqliteRef.current = null
  })

  beforeEach(() => {
    authority = null
    publishMock.mockReset()
    publishPrincipalMock.mockReset().mockReturnValue({
      kind: 'human',
      user: {
        id: 'u1',
        kind: 'human',
        email: 'owner@example.com',
        workspaceId: 'ws1',
      },
    })
    beginStaticSiteBundleVersionUploadSessionMock.mockReset()
    requireUserApiWithBearerMiddlewareMock.mockReset()
    waitUntilMock.mockReset()
    checkUploadAccessMock.mockReset()
    seedDefaultWorld()
    checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })
    viewer = sessionUser({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
  })

  test.each([
    ['u1', 'abc123def4', 200],
    ['u2', 'abc123def4', 404],
    ['u1', 'link123abc', 404],
    ['u1', 'invalid/id', 404],
  ])(
    'signed-in lookup for %s on %s retains status %s and response shape',
    async (userId, id, status) => {
      const sqlite = replaceDatabase()
      seedWorkspace(sqlite)
      seedUser(sqlite, 'u1')
      seedUser(sqlite, 'u2')
      sqlite.exec(`
      INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'u1', 'Inbox', '2026-01-01', '2026-01-01');
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, current_version_id, created_at, updated_at, container_id)
      VALUES ('abc123def4', 'ws1', 'u1', 'Report', 'html_page', 'private', 'v1', '2026-01-01', '2026-01-01', 'c1');
      INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
      VALUES ('v1', 'abc123def4', 'html_page', 'published', '/index.html', 'test/index.html', 1, 'test', 'u1', '2026-01-01', '2026-01-01');
    `)
      viewer = sessionUser({
        id: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        workspaceId: 'ws1',
        hd: 'example.com',
      })
      const response = await loader({
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id },
      } as never)
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual(
        status === 200
          ? { id: 'abc123def4', currentVersionId: 'v1' }
          : { error: { code: 'not-found', message: 'Artifact not found.' } },
      )
    },
  )

  test.each([
    'artifact_kind=static_site&base_version=',
    'artifact_kind=static_site&base_version=v1&base_version=v1',
    'artifact_kind=static_site&base_version=v1&expected_version=v2',
    'artifact_kind=static_site&delete_path=old.js',
    'base_version=v1',
    'artifact_kind=html_page&base_version=v1',
  ])(
    'rejects invalid inheritance query %s before starting upload',
    async (query) => {
      const response = await action(
        actionArgsFor(
          `https://artifactshare.test/api/shareables/s1/versions?${query}`,
          new FormData(),
        ),
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: { code: 'validation-failed' },
      })
      expect(
        beginStaticSiteBundleVersionUploadSessionMock,
      ).not.toHaveBeenCalled()
    },
  )

  test('a base satisfies the agent expectation requirement but does not bypass authorization', async () => {
    authority = agentAuthority({ agentProfileId: 'ag1' })
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'not-found',
    })
    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site&base_version=v1',
        new FormData(),
      ),
    )
    expect(response.status).toBe(404)
    expect(beginStaticSiteBundleVersionUploadSessionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      's1',
      null,
      expect.objectContaining({
        expectedCurrentVersionId: 'v1',
        authority,
      }),
    )
  })

  test.each([undefined, new FormData()])(
    'passes base and deletions to a zero-file session with body %s',
    async (body) => {
      beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
        kind: 'ok',
        session: {
          fileCount: 0,
          addFile: vi.fn(),
          abort: vi.fn(),
          commitVersion: vi.fn().mockResolvedValue({
            kind: 'ok',
            id: 's1',
            versionId: 'v2',
            number: 2,
          }),
        },
      })
      const response = await action(
        actionArgsFor(
          'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site&base_version=v1&delete_path=a.js&delete_path=b.js',
          body,
        ),
      )
      expect(response.status).toBe(200)
      expect(
        beginStaticSiteBundleVersionUploadSessionMock,
      ).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        's1',
        null,
        expect.objectContaining({
          baseVersionId: 'v1',
          expectedCurrentVersionId: 'v1',
          deletePaths: ['a.js', 'b.js'],
        }),
      )
    },
  )

  test.each([
    ['single-file', null],
    ['single-file', 'Revision'],
    ['static_site', null],
    ['static_site', 'Revision'],
  ])(
    'returns the published Viewer ordinal for %s with label %s',
    async (kind, label) => {
      const sqlite = replaceDatabase()
      {
        seedWorkspace(sqlite)
        seedUser(sqlite, 'u1')
        sqlite.exec(`
        INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, name, created_at, updated_at)
        VALUES ('c1', 'ws1', 'inbox', 'u1', 'Inbox', '2026-01-01', '2026-01-01');
        INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, current_version_id, created_at, updated_at, container_id)
        VALUES ('s1', 'ws1', 'u1', 'Report', 'html_page', 'private', 'v9', '2026-01-01', '2026-01-01', 'c1'),
               ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', null, '2026-01-01', '2026-01-01', 'c1');
      `)
        const insert = sqlite.prepare(`INSERT INTO versions
        (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
        VALUES (?, ?, 'html_page', ?, '/index.html', 'test/index.html', 1, 'test', 'u1', ?, ?)`)
        for (const [id, artifact, status, created, published] of [
          ['v0', 's1', 'published', '2026-01-01', '2026-01-01'],
          ['v1', 's1', 'published', '2026-01-02', '2026-01-02'],
          ['v2', 's1', 'published', '2026-01-02', '2026-01-02'],
          ['v3', 's1', 'published', '2026-01-02', '2026-01-02'],
          ['v9', 's1', 'published', '2026-01-03', '2026-01-03'],
          ['draft', 's1', 'uploading', '2026-01-01', null],
          ['failed', 's1', 'failed', '2026-01-01', '2026-01-01'],
          ['unpublished', 's1', 'published', '2026-01-01', null],
          ['other', 's2', 'published', '2026-01-01', '2026-01-01'],
        ])
          insert.run(id!, artifact!, status!, created!, published!)
        publishMock.mockResolvedValue({
          kind: 'ok',
          versionId: 'v2',
          number: 3,
        })
        const addFile = vi.fn().mockResolvedValue({ kind: 'ok' })
        beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
          kind: 'ok',
          session: {
            addFile,
            commitVersion: vi.fn().mockResolvedValue({
              kind: 'ok',
              id: 's1',
              versionId: 'v2',
              number: 3,
            }),
            abort: vi.fn(),
            get fileCount() {
              return addFile.mock.calls.length
            },
          },
        })
        const form = new FormData()
        form.append('file', new File(['<p>Report</p>'], 'index.html'))
        const query = new URLSearchParams()
        if (kind === 'static_site') query.set('artifact_kind', kind)
        if (label) query.set('label', label)
        const response = await action(
          actionArgsFor(
            `https://artifactshare.test/api/shareables/s1/versions?${query}`,
            form,
          ),
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
          id: 's1',
          versionId: 'v2',
          number: 3,
          label,
        })
        sqlite.exec("DELETE FROM versions WHERE id IN ('v0', 'v1')")
        const afterPruning = await action(
          actionArgsFor(
            `https://artifactshare.test/api/shareables/s1/versions?${query}`,
            form,
          ),
        )
        expect(afterPruning.status).toBe(200)
        expect(await afterPruning.json()).toMatchObject({
          versionId: 'v2',
          number: 3,
        })
      }
    },
  )

  test.each([
    ['single-file', 'error'],
    ['single-file', 'missing-row'],
    ['static_site', 'error'],
    ['static_site', 'missing-row'],
  ])(
    'returns committed %s number even when the version lookup would return %s',
    async (kind, failure) => {
      const result = { kind: 'ok', id: 's1', versionId: 'ver2', number: 2 }
      publishMock.mockResolvedValue(result)
      const addFile = vi.fn().mockResolvedValue({ kind: 'ok' })
      const commitVersion = vi.fn().mockResolvedValue(result)
      const abort = vi.fn()
      beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
        kind: 'ok',
        session: {
          addFile,
          commitVersion,
          abort,
          get fileCount() {
            return addFile.mock.calls.length
          },
        },
      })
      const form = new FormData()
      form.append('file', new File(['<p>replacement</p>'], 'index.html'))

      const response = await action(
        actionArgsFor(
          `https://artifactshare.test/api/shareables/s1/versions?artifact_kind=${kind}`,
          form,
        ),
      )

      expect(response.status).toBe(200)
      expect(await json(response)).toEqual({
        id: 's1',
        versionId: 'ver2',
        number: 2,
        label: null,
        shareUrl: 'https://artifactshare.test/a/s1',
        ...(kind === 'static_site' ? { artifactKind: 'static_site' } : {}),
      })
      expect(
        d1.statements.filter((statement) =>
          statement.includes('from "versions"'),
        ),
      ).toEqual([])
      const committed = kind === 'static_site' ? commitVersion : publishMock
      expect(committed).toHaveBeenCalledTimes(1)
      expect(abort).not.toHaveBeenCalled()
    },
  )

  test.each(['', 'static_site'])(
    'rejects invalid and repeated labels before upload for %s',
    async (kind) => {
      for (const query of [
        'label=',
        'label=++',
        'label=%0A',
        ...['\u200d', '\u200d \u200d', '\u034f', '\ufe0f', '\u115f'].map(
          (label) => `label=${encodeURIComponent(label)}`,
        ),
        `label=${'a'.repeat(81)}`,
        'label=one&label=two',
      ]) {
        const response = await action(
          actionArgsFor(
            `https://artifactshare.test/api/shareables/s1/versions?artifact_kind=${kind}&${query}`,
            new FormData(),
          ),
        )
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({
          error: { code: 'validation-failed' },
        })
      }
      expect(publishMock).not.toHaveBeenCalled()
      expect(
        beginStaticSiteBundleVersionUploadSessionMock,
      ).not.toHaveBeenCalled()
      expect(checkUploadAccessMock).not.toHaveBeenCalled()
    },
  )

  test.each(['index.html', 'index.md'])(
    'normalizes labels before single-file publication for %s',
    async (filename) => {
      publishMock.mockResolvedValue({ kind: 'ok', versionId: 'v1', number: 2 })
      const form = new FormData()
      form.append('file', new File(['# Report'], filename))
      const response = await action(
        actionArgsFor(
          `https://artifactshare.test/api/shareables/s1/versions?label=${encodeURIComponent(' Cafe\u0301  日本語 ')}`,
          form,
        ),
      )
      expect(response.status).toBe(200)
      expect(await json(response)).toEqual({
        id: 's1',
        versionId: 'v1',
        number: 2,
        label: 'Café  日本語',
        shareUrl: 'https://artifactshare.test/a/s1',
      })
      expect(publishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({ label: 'Café  日本語' }),
        }),
      )
    },
  )

  test('maps static_site replacement rejection to copy-forbidden', async () => {
    publishMock.mockResolvedValue({ kind: 'copy-forbidden' })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(actionArgs(form))

    expect(response.status).toBe(403)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'copy-forbidden' },
    })
    expect(publishMock).toHaveBeenCalledTimes(1)
  })

  test('single-file replacement returns the new version id', async () => {
    publishMock.mockResolvedValue({ kind: 'ok', versionId: 'ver2', number: 2 })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(actionArgs(form))

    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toEqual({
      id: 's1',
      versionId: 'ver2',
      number: 2,
      label: null,
      shareUrl: 'https://artifactshare.test/a/s1',
    })
  })

  test('single-file replacement uses the first file when a later file entry is text', async () => {
    publishMock.mockResolvedValue({ kind: 'ok', versionId: 'ver2', number: 2 })
    const form = new FormData()
    form.append('file', new File(['replacement'], 'index.html'))
    form.append('file', 'ignored')

    const response = await action(actionArgs(form))

    expect(response.status).toBe(200)
    expect(publishMock).toHaveBeenCalledTimes(1)
    const file = publishMock.mock.calls[0]?.[0].content.bytes as File
    expect(file.name).toBe('index.html')
    expect(await file.text()).toBe('replacement')
  })

  test('single-file replacement preserves a link artifact URL', async () => {
    makeLinkArtifact('abc123def4')
    publishMock.mockResolvedValue({ kind: 'ok', versionId: 'ver2', number: 2 })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/abc123def4/versions',
        form,
        'abc123def4',
      ),
    )

    await expect(json(response)).resolves.toMatchObject({
      shareUrl: 'https://abc123def4.localhost:5173/',
    })
  })

  test('static-site replacement preserves a link artifact URL', async () => {
    makeLinkArtifact('abc123def4')
    const addFile = vi.fn().mockResolvedValue({ kind: 'ok' })
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'ok',
      session: {
        addFile,
        commitVersion: vi.fn().mockResolvedValue({
          kind: 'ok',
          id: 'abc123def4',
          versionId: 'ver2',
          number: 2,
        }),
        abort: vi.fn(),
        get fileCount() {
          return addFile.mock.calls.length
        },
      },
    })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/abc123def4/versions?artifact_kind=static_site',
        form,
        'abc123def4',
      ),
    )

    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toEqual({
      id: 'abc123def4',
      versionId: 'ver2',
      number: 2,
      artifactKind: 'static_site',
      label: null,
      shareUrl: 'https://abc123def4.localhost:5173/',
    })
  })

  test('static_site hint streams files through a version upload session', async () => {
    // Keep publication mocked here, but exercise production path/extension/MIME
    // validation and storage through the real session before the route commits.
    const { StaticSiteBundleUploadSession } = await vi.importActual<
      typeof import('~/services/static-site/static-site-upload-session.server')
    >('~/services/static-site/static-site-upload-session.server')
    const { db } = createMigratedInMemoryDb()
    putBundleFileMock.mockReset().mockResolvedValue(undefined)
    const acceptanceSession = new StaticSiteBundleUploadSession(
      db,
      { id: 'u1', workspaceId: 'ws1' },
      's1',
      1024 * 1024,
      {
        kind: 'version',
        baseVersionId: null,
        baseFiles: [],
        deletePaths: new Set(),
        label: null,
        touchArtifactKeyId: null,
        expectedCurrentVersionId: null,
        preserveArtifactIdentity: true,
        authority: null,
        agentProfileId: null,
      },
      { workspaceId: 'ws1', contributorGuardrailLimit: 50 },
    )
    const addFile = vi.fn((file: File) => acceptanceSession.addFile(file))
    const commitVersion = vi.fn().mockResolvedValue({
      kind: 'ok',
      id: 's1',
      versionId: 'ver1',
      number: 2,
    })
    const abort = vi.fn()
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'ok',
      session: {
        addFile,
        commitVersion,
        abort,
        get fileCount() {
          return addFile.mock.calls.length
        },
      },
    })
    const form = new FormData()
    form.append('file', new File(['<p>new</p>'], 'index.html'))
    form.append('file', new File(['body{}'], 'assets/site.css'))

    const binary = new Uint8Array([0, 255, 128, 65])
    for (const name of ['engine.WASM', 'data/rows.PARQUET']) {
      form.append('file', new File([binary], name, { type: 'text/plain' }))
    }

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site&label=+Cafe%CC%81+',
        form,
      ),
    )

    expect(beginStaticSiteBundleVersionUploadSessionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      's1',
      null,
      expect.objectContaining({ label: 'Café' }),
    )
    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toEqual({
      id: 's1',
      versionId: 'ver1',
      number: 2,
      label: 'Café',
      artifactKind: 'static_site',
      shareUrl: 'https://artifactshare.test/a/s1',
    })
    expect(beginStaticSiteBundleVersionUploadSessionMock).toHaveBeenCalledWith(
      expect.any(Kysely),
      viewer,
      's1',
      null,
      { waitUntil: expect.any(Function), label: 'Café' },
    )
    const waitUntil =
      beginStaticSiteBundleVersionUploadSessionMock.mock.calls[0]?.[4].waitUntil
    const promise = Promise.resolve()
    waitUntil(promise)
    expect(waitUntilMock).toHaveBeenCalledWith(promise)
    expect(addFile).toHaveBeenCalledTimes(4)
    for (const [offset, name] of [
      'engine.WASM',
      'data/rows.PARQUET',
    ].entries()) {
      const file = addFile.mock.calls[offset + 2]![0]
      expect(file.name).toBe(name)
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(binary)
      expect(putBundleFileMock).toHaveBeenCalledWith(
        `${acceptanceSession.r2Prefix}${name}`,
        binary.buffer,
        {
          httpMetadata: {
            contentType: name.endsWith('.WASM')
              ? 'application/wasm'
              : 'application/octet-stream',
          },
        },
      )
    }
    expect(commitVersion).toHaveBeenCalledTimes(1)
    expect(publishMock).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
  })

  test('static_site hint maps validation errors and aborts staged files', async () => {
    const addFile = vi.fn().mockResolvedValue({
      kind: 'duplicate-path',
      path: '/index.html',
    })
    const commitVersion = vi.fn()
    const abort = vi.fn()
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'ok',
      session: {
        addFile,
        commitVersion,
        abort,
        get fileCount() {
          return addFile.mock.calls.length
        },
      },
    })
    const form = new FormData()
    form.append('file', new File(['<p>new</p>'], 'index.html'))

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site',
        form,
      ),
    )

    expect(response.status).toBe(400)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'duplicate-path' },
    })
    expect(commitVersion).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledTimes(1)
  })

  test('static_site hint aborts and rejects an empty upload', async () => {
    const addFile = vi.fn()
    const commitVersion = vi.fn()
    const abort = vi.fn()
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'ok',
      session: {
        addFile,
        commitVersion,
        abort,
        fileCount: 0,
      },
    })
    const form = new FormData()

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site',
        form,
      ),
    )

    expect(response.status).toBe(400)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'missing-file' },
    })
    expect(addFile).not.toHaveBeenCalled()
    expect(commitVersion).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledTimes(1)
  })

  test('static_site hint maps commit errors through the static-site response mapper', async () => {
    const addFile = vi.fn().mockResolvedValue({ kind: 'ok' })
    const commitVersion = vi.fn().mockResolvedValue({
      kind: 'quota-exceeded',
    })
    const abort = vi.fn()
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'ok',
      session: {
        addFile,
        commitVersion,
        abort,
        get fileCount() {
          return addFile.mock.calls.length
        },
      },
    })
    const form = new FormData()
    form.append('file', new File(['<p>new</p>'], 'index.html'))

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site',
        form,
      ),
    )

    expect(response.status).toBe(413)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'quota-exceeded' },
    })
    expect(commitVersion).toHaveBeenCalledTimes(1)
    expect(abort).not.toHaveBeenCalled()
  })

  test('static_site hint maps non-static targets to copy-forbidden', async () => {
    beginStaticSiteBundleVersionUploadSessionMock.mockResolvedValue({
      kind: 'copy-forbidden',
    })
    const form = new FormData()
    form.append('file', new File(['<p>new</p>'], 'index.html'))

    const response = await action(
      actionArgsFor(
        'https://artifactshare.test/api/shareables/s1/versions?artifact_kind=static_site',
        form,
      ),
    )

    expect(response.status).toBe(403)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'copy-forbidden' },
    })
    expect(publishMock).not.toHaveBeenCalled()
  })

  test('maps revoked workspace access to workspace-access-revoked', async () => {
    publishMock.mockResolvedValue({ kind: 'workspace-access-revoked' })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(actionArgs(form))

    expect(response.status).toBe(403)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'workspace-access-revoked' },
    })
    expect(publishMock).toHaveBeenCalledTimes(1)
  })

  test('rejects users without self-upload enabled before parsing the replacement body', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'self-upload-disabled' })
    const form = new FormData()
    form.append('file', new File(['<p>replacement</p>'], 'index.html'))

    const response = await action(actionArgs(form))

    expect(response.status).toBe(403)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'self-upload-disabled' },
    })
    expect(publishMock).not.toHaveBeenCalled()
  })

  test('rejects malformed multipart files through the shared version contract', async () => {
    const form = new FormData()
    form.append('file', 'not-a-file')

    const response = await action(actionArgs(form))

    expect(response.status).toBe(400)
    await expect(json(response)).resolves.toMatchObject({
      error: { code: 'missing-file' },
    })
    expect(publishMock).not.toHaveBeenCalled()
  })
})
