import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import * as artifactTypes from '~/lib/artifact-type'
import { ViewerShell } from './+components/viewer-shell'
import { VersionRows } from './+components/version-rows'
import { bindI18n } from '~/lib/i18n'
import { TooltipProvider } from '~/components/ui/tooltip'
import { BOT_EMAIL_DOMAIN } from '~/lib/bot-account'
import { verifySandboxTokenDetailed } from '~/lib/sandbox-token'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { r2OnMemory } from '~/test/r2-on-memory'
import { Window } from 'happy-dom'
import { renderLocaleMarkup } from '~/test/locale-render'
import { routeContext } from '~/test/route-args'
import { sessionUser } from '~/test/auth-fixtures'
import type { SessionUser } from '~/lib/user'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const d1 = vi.hoisted(() => ({
  statements: [] as string[],
  failing: null as RegExp | null,
  afterStatement: null as ((sql: string) => void) | null,
}))
const commentLiveMock = vi.hoisted(() => ({ getByName: vi.fn() }))
const bucketRef = vi.hoisted(() => ({ current: null as R2Bucket | null }))

vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  const database = createD1MockFromSqliteRef(sqliteRef)
  const trace = (sql: string, bound: { all: () => Promise<unknown> }) => {
    const all = async () => {
      if (d1.failing?.test(sql))
        throw new Error('the database is unavailable in this test')
      const result = (await bound.all()) as { results: unknown[] }
      d1.afterStatement?.(sql)
      return result
    }
    return {
      all,
      run: all,
      first: async () => (await all()).results[0] ?? null,
    }
  }
  return {
    env: {
      APP_ENV: 'production',
      ARTIFACT_DELIVERY_STAGE: 'usercontent',
      BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-hmac',
      BETTER_AUTH_URL: 'https://artifactshare.com',
      VIEW_DEDUP: {},
      ARTIFACT_LIVE: commentLiveMock,
      get BUCKET() {
        return bucketRef.current
      },
      DB: {
        prepare: (sql: string) => {
          d1.statements.push(sql)
          const prepared = database.prepare(sql)
          return {
            bind: (...parameters: unknown[]) =>
              trace(sql, prepared.bind(...parameters)),
            ...trace(sql, prepared),
          }
        },
        batch: (statements: Array<{ all: () => Promise<unknown> }>) =>
          Promise.all(statements.map((statement) => statement.all())),
      },
    },
  }
})

const recordViewerRecencyMock = vi.hoisted(() => vi.fn())
const recordViewAndNotifyViewCountMock = vi.hoisted(() => vi.fn())
const anonymousViewIdentifierMock = vi.hoisted(() => vi.fn())
const recordAnonymousViewSignalAndMaybeJudgeMock = vi.hoisted(() => vi.fn())
const logLinkAbuseSignalFailureMock = vi.hoisted(() => vi.fn())

vi.mock('~/services/viewer/views.server', () => ({
  anonymousViewIdentifier: anonymousViewIdentifierMock,
  recordViewerRecency: recordViewerRecencyMock,
  recordViewAndNotifyViewCount: recordViewAndNotifyViewCountMock,
}))
vi.mock('~/services/link/link-abuse-signals.server', () => ({
  logLinkAbuseSignalFailure: logLinkAbuseSignalFailureMock,
  recordAnonymousViewSignalAndMaybeJudge:
    recordAnonymousViewSignalAndMaybeJudgeMock,
}))

import { AgentHelpContent, buildPreauthCliOpenCommand } from './+viewer'
import ViewerRoute, { loader, meta } from './index'

const AT = '2026-01-01T00:00:00.000Z'
const PUBLISHED_AT = '2026-05-24T00:00:00.000Z'
const SHA = '0'.repeat(64)
const ARTIFACT = 'html123abc'

const owner = sessionUser({
  id: 'u1',
  email: 'owner@example.com',
  name: 'Owner',
  workspaceId: 'ws1',
  hd: 'example.com',
  locale: 'en',
})

type ArtifactSeed = {
  id: string
  workspaceId?: string
  ownerUserId?: string
  name?: string
  artifactKind?: string
  visibility?: string
  currentVersionId?: string | null
  viewCount?: number
  updatedAt?: string
  containerId?: string
  linkExpiresAt?: string | null
  linkSuspendedAt?: string | null
  linkSuspendedReason?: string | null
  retainVersions?: number | null
  createdByPublisherClientId?: string | null
  assignedPublisherClientId?: string | null
}

type VersionSeed = {
  id: string
  shareableId?: string
  number?: number
  artifactKind?: string
  entrypointPath?: string
  r2Key?: string
  sizeBytes?: number
  fallbackToIndex?: number
  createdById?: string
  label?: string | null
  publisherClientId?: string | null
  publishedAt?: string | null
  createdAt?: string
}

function seedArtifact(sqlite: DatabaseSync, seed: ArtifactSeed) {
  sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        current_version_id, view_count, created_at, updated_at, container_id,
        link_expires_at, link_suspended_at, link_suspended_reason,
        retain_versions, created_by_publisher_client_id,
        assigned_publisher_client_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      seed.workspaceId ?? 'ws1',
      seed.ownerUserId ?? 'u1',
      seed.name ?? 'demo.html',
      seed.artifactKind ?? 'html_page',
      seed.visibility ?? 'private',
      seed.currentVersionId === undefined ? 'v1' : seed.currentVersionId,
      seed.viewCount ?? 0,
      PUBLISHED_AT,
      seed.updatedAt ?? PUBLISHED_AT,
      seed.containerId ?? 'inbox-u1',
      seed.linkExpiresAt ?? null,
      seed.linkSuspendedAt ?? null,
      seed.linkSuspendedReason ?? null,
      seed.retainVersions ?? null,
      seed.createdByPublisherClientId ?? null,
      seed.assignedPublisherClientId ?? null,
    )
}

function seedVersion(sqlite: DatabaseSync, seed: VersionSeed) {
  sqlite
    .prepare(
      `INSERT INTO versions (
        number, id, shareable_id, artifact_kind, status, entrypoint_path,
        r2_key, size_bytes, sha256, fallback_to_index, created_by_id,
        created_at, published_at, label, created_by_publisher_client_id
      ) VALUES (?, ?, ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.number ?? 1,
      seed.id,
      seed.shareableId ?? ARTIFACT,
      seed.artifactKind ?? 'html_page',
      seed.entrypointPath ?? '/demo.html',
      seed.r2Key ??
        `artifacts/${seed.shareableId ?? ARTIFACT}/${seed.id}/index.html`,
      seed.sizeBytes ?? 128,
      SHA,
      seed.fallbackToIndex ?? 0,
      seed.createdById ?? 'u1',
      seed.createdAt ?? PUBLISHED_AT,
      seed.publishedAt === undefined ? PUBLISHED_AT : seed.publishedAt,
      seed.label ?? null,
      seed.publisherClientId ?? null,
    )
}

function seedVersionFiles(
  sqlite: DatabaseSync,
  versionId: string,
  paths: ReadonlyArray<string>,
) {
  for (const [index, path] of paths.entries())
    sqlite
      .prepare(
        `INSERT INTO version_files (
          id, version_id, path, r2_key, mime_type, size_bytes, sha256, created_at
        ) VALUES (?, ?, ?, ?, 'text/markdown', 1, ?, ?)`,
      )
      .run(
        `${versionId}-file-${index}`,
        versionId,
        path,
        `${versionId}${path}`,
        SHA,
        PUBLISHED_AT,
      )
}

function seedTombstone(
  sqlite: DatabaseSync,
  shareableId: string,
  versionId: string,
  versionNumber = 1,
) {
  sqlite
    .prepare(
      `INSERT INTO version_retention_tombstones (
        version_id, shareable_id, version_number, removed_at
      ) VALUES (?, ?, ?, ?)`,
    )
    .run(versionId, shareableId, versionNumber, PUBLISHED_AT)
}

function seedGrant(
  sqlite: DatabaseSync,
  shareableId: string,
  email: string,
  grantedBy = 'u1',
) {
  sqlite
    .prepare(
      `INSERT INTO shareable_grants (
        shareable_id, granted_email, granted_at, granted_by
      ) VALUES (?, ?, ?, ?)`,
    )
    .run(shareableId, email, AT, grantedBy)
}

/**
 * A completed bridge publish whose attribution the viewer reads back: the
 * authority, the request tombstone it was leased from, and the operation row.
 */
function seedBridgeAttribution(
  sqlite: DatabaseSync,
  input: {
    artifactId: string
    versionId: string
    displayName: string | null
    email: string
    requestId?: string
  },
) {
  const requestId = input.requestId ?? `request-${input.versionId}`
  sqlite.exec(`
    INSERT OR IGNORE INTO agent_profiles (id, user_id, workspace_id, created_at)
      VALUES ('agent-bridge', 'bot1', 'ws1', '${AT}');
    INSERT OR IGNORE INTO bridge_authorities (
      id, workspace_id, bot_user_id, agent_profile_id, source_kind,
      source_installation_id, external_workspace_id, created_at, updated_at
    ) VALUES ('bridge-1', 'ws1', 'bot1', 'agent-bridge', 'chat', 'install-1',
      'chat-workspace-1', '${AT}', '${AT}');
  `)
  sqlite
    .prepare(
      `INSERT INTO bridge_requests (
        bridge_authority_id, request_id, routing_class, conversation_ids_json,
        requester_stable_id, requester_verified_email, stable_digest, status,
        lease_generation, lease_expires_at, result_artifact_id,
        result_version_id, created_at, updated_at
      ) VALUES ('bridge-1', ?, 'channel', '[]', 'requester-1', ?, 'digest',
        'completed', 'generation-1', ?, ?, ?, ?, ?)`,
    )
    .run(requestId, input.email, AT, input.artifactId, input.versionId, AT, AT)
  sqlite
    .prepare(
      `INSERT INTO bridge_operations (
        id, bridge_authority_id, request_id, lease_generation, operation,
        requester_stable_id, requester_verified_email, requester_display_name,
        artifact_id, version_id, created_at
      ) VALUES (?, 'bridge-1', ?, 'generation-1', 'publish', 'requester-1',
        ?, ?, ?, ?, ?)`,
    )
    .run(
      `operation-${input.versionId}`,
      requestId,
      input.email,
      input.displayName,
      input.artifactId,
      input.versionId,
      AT,
    )
}

/**
 * The workspaces, members and inbox every scenario starts from, plus the
 * private single-file artifact at the default id and its published version.
 */
function seedViewerWorld() {
  const { sqlite, db } = createMigratedInMemoryDb()
  sqliteRef.current = sqlite
  bucketRef.current = r2OnMemory()
  d1.statements.length = 0
  d1.failing = null
  d1.afterStatement = null
  sqlite.exec(`
    INSERT INTO workspaces (
      id, hd, email_domain, name, created_at, plan, link_sharing_enabled,
      link_expiry_default_days, link_expiry_max_days
    ) VALUES
      ('ws1', 'example.com', NULL, 'Example', '${AT}', 'plus', 1, 30, NULL),
      ('ws2', NULL, NULL, 'Other', '${AT}', 'plus', 1, 30, NULL),
      ('external-ws', 'outside.example', NULL, 'Outside', '${AT}', 'plus', 1,
        30, NULL);
    INSERT INTO users (
      id, email, email_verified, name, image, created_at, updated_at,
      workspace_id, kind, locale
    ) VALUES
      ('u1', 'owner@example.com', 1, 'Owner', NULL, '${AT}', '${AT}', 'ws1',
        'human', NULL),
      ('u2', 'viewer@example.com', 1, 'Viewer', NULL, '${AT}', '${AT}', 'ws1',
        'human', NULL),
      ('u3', 'third@example.com', 1, 'Third', NULL, '${AT}', '${AT}', 'ws1',
        'human', NULL),
      ('u4', 'fourth@example.com', 1, 'Fourth', NULL, '${AT}', '${AT}', 'ws1',
        'human', NULL),
      ('u9', 'guest@outside.example', 1, 'Guest', NULL, '${AT}', '${AT}', 'ws2',
        'human', NULL),
      ('human-author', 'author@example.com', 1, 'Human Owner', NULL, '${AT}',
        '${AT}', 'ws1', 'human', NULL),
      ('scheduled-author', 'scheduled@example.com', 1, 'Scheduled Owner', NULL,
        '${AT}', '${AT}', 'ws1', 'human', NULL),
      ('bot1', 'publishing-bot@${BOT_EMAIL_DOMAIN}', 1, 'Publishing bot', NULL,
        '${AT}', '${AT}', 'ws1', 'bot', NULL),
      ('external-user', 'viewer@outside.example', 1, 'External viewer', NULL,
        '${AT}', '${AT}', 'external-ws', 'human', NULL),
      ('code-viewer', 'code@outside.example', 1, 'Email code viewer', NULL,
        '${AT}', '${AT}', 'external-ws', 'human', NULL);
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES
      ('ws1', 'u1', 'owner', 'active', '${AT}', '${AT}'),
      ('ws1', 'u2', 'member', 'active', '${AT}', '${AT}'),
      ('ws1', 'u3', 'member', 'active', '${AT}', '${AT}'),
      ('ws1', 'u4', 'member', 'active', '${AT}', '${AT}'),
      ('ws1', 'human-author', 'member', 'active', '${AT}', '${AT}'),
      ('ws1', 'scheduled-author', 'member', 'active', '${AT}', '${AT}'),
      ('ws2', 'u9', 'owner', 'active', '${AT}', '${AT}'),
      ('external-ws', 'external-user', 'owner', 'active', '${AT}', '${AT}'),
      ('external-ws', 'code-viewer', 'member', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-u1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}',
      '${AT}');
    INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at)
      VALUES ('client1', 'u1', 'ws1', 'Scheduler', '${AT}'),
             ('client2', 'u1', 'ws1', 'Second scheduler', '${AT}');
  `)
  seedArtifact(sqlite, { id: ARTIFACT })
  seedVersion(sqlite, { id: 'v1' })
  return { sqlite, db }
}

function viewerSession(
  user: SessionUser | null = owner,
  linkDomainFor?: string,
) {
  const waitUntil = vi.fn()
  const context = routeContext({
    user,
    linkDomain: linkDomainFor ? { shareableId: linkDomainFor } : null,
    ctx: { waitUntil },
  })
  return { context, waitUntil }
}

function openViewer(
  context: ReturnType<typeof viewerSession>['context'],
  id = ARTIFACT,
  search = '',
  origin = 'https://artifactshare.com',
) {
  return loader({
    params: { id },
    request: new Request(`${origin}/a/${id}${search}`),
    context,
  } as never)
}

function openedTombstones() {
  return d1.statements.filter((statement) =>
    statement.includes('version_retention_tombstones'),
  )
}

describe('/a/:id loader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    recordViewerRecencyMock.mockResolvedValue(undefined)
    anonymousViewIdentifierMock.mockResolvedValue({
      identifier: { kind: 'anon', id: 'anon-1', fallbackId: 'fallback-1' },
      cookieHeader: null,
    })
    recordAnonymousViewSignalAndMaybeJudgeMock.mockResolvedValue(undefined)
  })

  test('a format classified as unsupported retains the unsupported viewer', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`
      UPDATE shareables SET artifact_kind = 'unknown', name = 'archive.zip'
        WHERE id = '${ARTIFACT}';
      UPDATE versions SET artifact_kind = 'unknown',
        entrypoint_path = '/archive.zip' WHERE id = 'v1';
    `)
    const { context } = viewerSession()
    // All currently persisted kinds are supported; exercise the loader's existing
    // fallback classifier branch without expanding its format/access policy.
    const classify = vi
      .spyOn(artifactTypes, 'detectArtifactType')
      .mockReturnValue(null)
    try {
      const result = await openViewer(context)
      expect(result.kind).toBe('unsupported')
    } finally {
      classify.mockRestore()
    }
  })

  test.each(
    (['en', 'ja'] as const).flatMap((locale) =>
      [false, true].flatMap((scheduled) =>
        [false, true].flatMap((anonymous) =>
          (anonymous ? [false] : [false, true]).map((historical) => ({
            locale,
            scheduled,
            anonymous,
            historical,
          })),
        ),
      ),
    ),
  )(
    'published viewer omits freshness: %j',
    async ({ locale, scheduled, anonymous, historical }) => {
      const { sqlite } = seedViewerWorld()
      recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
      sqlite.exec(
        `UPDATE shareables SET visibility = 'link', current_version_id = 'v2'
           WHERE id = '${ARTIFACT}'`,
      )
      if (scheduled)
        sqlite.exec(
          `UPDATE shareables
             SET created_by_publisher_client_id = 'client1'
             WHERE id = '${ARTIFACT}'`,
        )
      sqlite.exec(
        `UPDATE versions SET published_at = '2026-05-23T00:00:00.000Z'
           WHERE id = 'v1'`,
      )
      seedVersion(sqlite, {
        id: 'v2',
        number: 2,
        publishedAt: '2026-05-23T00:00:00.000Z',
        publisherClientId: scheduled ? 'client1' : null,
      })
      const { context } = anonymous
        ? viewerSession(null, ARTIFACT)
        : viewerSession()

      const result = await openViewer(
        context,
        ARTIFACT,
        historical ? '?version=v1' : '',
      )
      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') throw new Error('Expected published viewer')
      expect(result.artifact.displayedVersionId).toBe(historical ? 'v1' : 'v2')
      expect(result.artifact.isHistoricalVersion).toBe(historical)
      const html = renderLocaleMarkup(
        <TooltipProvider>
          <ViewerShell
            artifact={result.artifact}
            user={result.user}
            renderType={null}
            sandboxUrl={null}
            bundlePaths={[]}
          />
        </TooltipProvider>,
        { locale },
      )
      expect(html).not.toMatch(/Data updated|データ更新/)
      // Use the translated activity label so both locales inspect the same chrome.
      const activityAside = html
        .split('<aside')
        .slice(1)
        .find((part) =>
          part.split('>')[0]!.includes(bindI18n(locale).t('vw.activityStatus')),
        )
      expect(activityAside).toBeDefined()
      expect(activityAside!.split('>')[0]!.includes('hidden=""')).toBe(
        anonymous,
      )
      if (!anonymous) expect(html).toContain('aria-expanded="false"')
    },
  )

  test('returns preauth without artifact metadata for anonymous shares', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables
         SET derived_title = 'Demo Report', description = 'A shared report'
         WHERE id = '${ARTIFACT}'`,
    )
    const { context } = viewerSession(null)

    const result = await openViewer(context)

    expect(result).toEqual({
      kind: 'preauth',
      canonicalUrl: `https://artifactshare.com/a/${ARTIFACT}`,
      artifact: {
        id: ARTIFACT,
        name: null,
        derivedTitle: null,
        titleOverride: null,
        description: null,
      },
    })
  })

  test('returns unavailable for non-link visibility on the link domain', async () => {
    seedViewerWorld()
    const { context } = viewerSession(owner, ARTIFACT)

    const result = await openViewer(
      context,
      ARTIFACT,
      '',
      `https://${ARTIFACT}.artifactshare.link`,
    )

    expect(result).toEqual({
      kind: 'unavailable',
      user: null,
      appOrigin: 'https://artifactshare.com',
    })
  })

  test('redirects an allowed anonymous link without caching the redirect', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'link', current_version_id = 'v2'
         WHERE id = '${ARTIFACT}'`,
    )
    seedVersion(sqlite, { id: 'v2', number: 2 })
    const { context } = viewerSession(null)

    const response = (await openViewer(
      context,
      ARTIFACT,
      '?version=v1&gclid=click-id',
    ).catch((error: unknown) => error)) as Response

    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(
      `https://${ARTIFACT}.artifactshare.link/?gclid=click-id`,
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  test('returns only the generic suspended reason to an anonymous viewer', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'link',
         link_suspended_at = '2026-09-08T00:00:00.000Z',
         link_suspended_reason = 'private operator reason'
         WHERE id = '${ARTIFACT}'`,
    )
    const { context } = viewerSession(null)

    const result = await openViewer(context)

    expect(result).toEqual({
      kind: 'unavailable',
      user: null,
      appOrigin: 'https://artifactshare.com',
      reason: 'link-suspended',
    })
    expect(JSON.stringify(result)).not.toContain('private operator reason')
  })

  test('serializes the saved suspension reason and appeal flag for the owner', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'link',
         link_suspended_at = '2026-09-08T00:00:00.000Z',
         link_suspended_reason = 'private operator reason'
         WHERE id = '${ARTIFACT}'`,
    )
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      linkSuspended: true,
      linkSuspendedReason: 'private operator reason',
      canAppealLinkSuspension: true,
      linkSharingAvailable: true,
      linkExpiryDefaultDays: 30,
      linkExpiryMaxDays: null,
    })
  })

  test.each([false, true])(
    'renders a labeled historical version without recording a view (outside history cap: %s)',
    async (outsideCap) => {
      const { sqlite } = seedViewerWorld()
      sqlite.exec(
        `UPDATE shareables SET current_version_id = 'v2',
           name = 'demo.html' WHERE id = '${ARTIFACT}'`,
      )
      sqlite.exec(
        `UPDATE versions SET number = 41, label = 'Restructured',
           created_by_publisher_client_id = 'client1',
           created_by_id = 'scheduled-author',
           entrypoint_path = '/index.html' WHERE id = 'v1'`,
      )
      seedVersion(sqlite, {
        id: 'v2',
        number: 52,
        createdById: 'human-author',
        entrypointPath: '/index.html',
        sizeBytes: 256,
        publishedAt: '2026-05-25T00:00:00.000Z',
      })
      if (outsideCap)
        // Fifty versions newer than v1 push it past the history query's cap.
        for (const number of [
          ...Array.from({ length: 10 }, (_, index) => 42 + index),
          ...Array.from({ length: 40 }, (_, index) => 53 + index),
        ])
          seedVersion(sqlite, {
            id: `filler-${number}`,
            number,
            createdById: 'human-author',
            entrypointPath: '/index.html',
          })
      const { context } = viewerSession()

      const result = await openViewer(context, ARTIFACT, '?version=v1')

      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') return
      expect(result.artifact).toMatchObject({
        currentVersionId: 'v2',
        displayedVersionId: 'v1',
        displayedVersionOrdinal: 41,
        isHistoricalVersion: true,
        canReplaceFile: true,
      })
      expect(result.canTrackView).toBe(false)
      expect(result.sandboxUrl).toContain(
        'a-html123abc--v-7631.artifactshareusercontent.com',
      )
      expect(
        result.artifact.versions.find((version) => version.id === 'v1'),
      ).toMatchObject({
        isDisplayed: true,
        scheduledUpdate: true,
        createdByLabel: null,
        isCurrent: false,
        label: 'Restructured',
      })
      for (const locale of ['en', 'ja'] as const) {
        const html = renderToStaticMarkup(
          <VersionRows
            versions={result.artifact.versions}
            locale={locale}
            t={bindI18n(locale).t}
          />,
        )
        expect(html).toContain(bindI18n(locale).t('history.scheduledUpdate'))
        expect(html).not.toContain('Scheduled Owner')
        expect(html).toContain('Human Owner')
        expect(html).not.toContain('client1')
        expect(html).not.toContain('scheduled@example.com')
      }
      expect(
        result.artifact.versions.some((v) => v.label === 'Restructured'),
      ).toBe(true)
      expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
      // A retained history link can disappear between visits after pruning.
      sqlite.exec(`DELETE FROM versions WHERE id = 'v1'`)
      await expect(
        openViewer(context, ARTIFACT, '?version=v1'),
      ).rejects.toMatchObject({
        status: 404,
      })
      // Historical versions never query or expose the viewer list.
      expect(result.artifact).toMatchObject({
        showViewerListMetaEntry: false,
        viewerListCount: 0,
      })
    },
  )

  test('exposes viewer-list fields for an active human member of the file workspace', async () => {
    const { sqlite } = seedViewerWorld()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    for (const viewer of ['u2', 'u3', 'u4'])
      sqlite
        .prepare(
          `INSERT INTO shareable_viewer_recency (
            shareable_id, viewer_user_id, first_viewed_at, last_viewed_at
          ) VALUES (?, ?, ?, ?)`,
        )
        .run(ARTIFACT, viewer, PUBLISHED_AT, PUBLISHED_AT)
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: true,
      viewerListCount: 3,
    })
    // Internal derivation only; never serialized into the loader payload.
    expect(result.artifact).not.toHaveProperty('canViewViewerList')
  })

  test('loads bridge requester attribution for the displayed bot-published version', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: 'Aki Tanaka',
      email: 'aki@example.org',
    })
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      ownerName: 'Publishing bot',
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: true,
    })
    expect(result.artifact).not.toHaveProperty('bridgeRequesterName')
    expect(result.artifact).not.toHaveProperty('bridgeRequesterEmail')
  })

  test('uses verified requester email as an authenticated attribution fallback', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: null,
      email: 'aki@example.com',
    })
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.bridgeRequesterLabel).toBe('aki@example.com')
  })

  test('does not expose requester email fallback to authenticated external link viewers', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1',
         workspace_id = 'external-ws', visibility = 'link'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: null,
      email: 'aki@example.org',
    })
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      ownerName: 'Publishing bot',
      ownerKind: 'bot',
      bridgeRequesterLabel: null,
      ownerIsExternal: false,
    })
    expect(JSON.stringify(result)).not.toContain('aki@example.org')
  })

  test('keeps requester display name visible to authenticated external link viewers', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1',
         workspace_id = 'external-ws', visibility = 'link'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: 'Aki Tanaka',
      email: 'aki@example.org',
    })
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: true,
    })
  })

  test.each([
    ['workspace email domain', 'domain'] as const,
    ['claimed domain', 'claim'] as const,
  ])(
    'does not mark a bridge requester from the %s as external',
    async (_label, source) => {
      const { sqlite } = seedViewerWorld()
      sqlite.exec(
        `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
           WHERE id = '${ARTIFACT}';
         UPDATE workspaces SET hd = NULL,
           email_domain = ${source === 'domain' ? `'example.org'` : 'NULL'}
           WHERE id = 'ws1';`,
      )
      if (source === 'claim')
        sqlite.exec(
          `INSERT INTO workspace_domain_claims (
             domain, workspace_id, source, created_at, updated_at
           ) VALUES ('example.org', 'ws1', 'google_hd', '${AT}', '${AT}')`,
        )
      seedBridgeAttribution(sqlite, {
        artifactId: ARTIFACT,
        versionId: 'v1',
        displayName: 'Aki Tanaka',
        email: 'aki@example.org',
      })
      const { context } = viewerSession()

      const result = await openViewer(context)

      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') return
      expect(result.artifact).toMatchObject({
        bridgeRequesterLabel: 'Aki Tanaka',
        ownerIsExternal: false,
      })
    },
  )

  test('does not mark an active workspace member as external in a domainless workspace', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`
      UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
        WHERE id = '${ARTIFACT}';
      UPDATE workspaces SET hd = NULL, email_domain = NULL WHERE id = 'ws1';
      UPDATE artifact_containers SET created_by_id = 'bot1'
        WHERE id = 'inbox-u1';
      INSERT INTO users (
        id, email, email_verified, name, image, created_at, updated_at,
        workspace_id, kind, locale
      ) VALUES ('aki', 'aki@example.com', 1, 'Aki Tanaka', NULL, '${AT}',
        '${AT}', 'ws1', 'human', NULL);
      INSERT INTO workspace_members (
        workspace_id, user_id, role, status, created_at, updated_at
      ) VALUES ('ws1', 'aki', 'member', 'active', '${AT}', '${AT}');
    `)
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: 'Aki Tanaka',
      email: 'aki@example.com',
    })
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: false,
    })
  })

  test('does not expose requester email fallback to anonymous link viewers', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'link'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: null,
      email: 'aki@example.org',
    })
    const { context } = viewerSession(null, ARTIFACT)

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      ownerName: 'Publishing bot',
      ownerKind: 'bot',
      bridgeRequesterLabel: null,
      ownerIsExternal: false,
    })
    expect(JSON.stringify(result)).not.toContain('aki@example.org')
  })

  test.each(['Aki <PERSONAL@EXAMPLE.COM>', '利用者@例え.テスト', 'jdoe@corp'])(
    'treats an email-valued requester display name (%s) as an anonymous email fallback',
    async (requesterDisplayName) => {
      const { sqlite } = seedViewerWorld()
      sqlite.exec(
        `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'link'
           WHERE id = '${ARTIFACT}'`,
      )
      seedBridgeAttribution(sqlite, {
        artifactId: ARTIFACT,
        versionId: 'v1',
        displayName: requesterDisplayName,
        email: 'aki@example.org',
      })
      const { context } = viewerSession(null, ARTIFACT)

      const result = await openViewer(context)

      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') return
      expect(result.artifact).toMatchObject({
        bridgeRequesterLabel: null,
        ownerIsExternal: false,
      })
      const payload = JSON.stringify(result).toLowerCase()
      expect(payload).not.toContain('personal@example.com')
      expect(payload).not.toContain('利用者@例え.テスト')
      expect(payload).not.toContain('aki@example.org')
    },
  )

  test('keeps the viewer available when the requester domain claim lookup fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
         WHERE id = '${ARTIFACT}'`,
    )
    seedBridgeAttribution(sqlite, {
      artifactId: ARTIFACT,
      versionId: 'v1',
      displayName: 'Aki Tanaka',
      email: 'aki@example.org',
    })
    d1.failing = /workspace_domain_claims/
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: true,
    })
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'bridge requester domain claim lookup failed',
        cause: 'Error',
      }),
    )
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      'the database is unavailable in this test',
    )
    consoleError.mockRestore()
  })

  test('keeps the viewer available when bridge attribution cannot be loaded', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET owner_user_id = 'bot1', visibility = 'workspace'
         WHERE id = '${ARTIFACT}'`,
    )
    d1.failing = /bridge_operations/
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({ bridgeRequesterLabel: null })
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'bridge attribution failed',
        cause: 'Error',
      }),
    )
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      'the database is unavailable in this test',
    )
    consoleError.mockRestore()
  })

  test('keeps the meta entry visible with a zero count in a multi-member workspace', async () => {
    seedViewerWorld()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: true,
      viewerListCount: 0,
    })
  })

  test('withholds the viewer list from a viewer outside the file workspace', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'link' WHERE id = '${ARTIFACT}'`,
    )
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context } = viewerSession(
      sessionUser({
        id: 'u9',
        email: 'guest@outside.example',
        name: 'Guest',
        workspaceId: 'ws2',
        hd: 'outside.example',
        locale: 'en',
      }),
    )

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: false,
      viewerListCount: 0,
    })
  })

  test('degrades viewer-list fields to false/0 when the count query fails', async () => {
    seedViewerWorld()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    d1.failing = /from "shareable_viewer_recency"/
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: false,
      viewerListCount: 0,
    })
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'viewer list count failed' }),
    )
    consoleError.mockRestore()
  })

  test('preserves the legacy html fallback for stored file artifacts', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`
      UPDATE shareables SET artifact_kind = 'file', name = 'data.bin'
        WHERE id = '${ARTIFACT}';
      UPDATE versions SET artifact_kind = 'file', entrypoint_path = '/data.bin'
        WHERE id = 'v1';
    `)
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.renderType).toBe('html')
    expect(result.artifact.showViewerListMetaEntry).toBe(true)
  })

  test('returns static_site loader data with a signed sandbox URL', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`DELETE FROM shareables WHERE id = '${ARTIFACT}'`)
    seedArtifact(sqlite, {
      id: 'abc123def4',
      name: 'index.md',
      artifactKind: 'static_site',
    })
    seedVersion(sqlite, {
      id: 'v1',
      shareableId: 'abc123def4',
      artifactKind: 'static_site',
      entrypointPath: '/index.md',
      r2Key: 'ws1/abc123def4/v1/index.md',
    })
    seedVersionFiles(sqlite, 'v1', ['/index.md', '/other.md'])
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context, waitUntil } = viewerSession()

    const result = await openViewer(context, 'abc123def4')

    expect(result.kind).toBe('static_site')
    if (result.kind !== 'static_site') throw new Error('Expected static site')
    expect(result.artifact.canReplaceFile).toBe(true)
    expect(result.sandboxUrl).toMatch(
      /^https:\/\/a-abc123def4--v-7631\.artifactshareusercontent\.com\/index\.md\?__as_token=/,
    )
    expect(result.bundlePaths).toEqual(['/index.md', '/other.md'])
    expect(result.fallbackToIndex).toBe(false)
    const token = new URL(result.sandboxUrl).searchParams.get('__as_token')
    expect(token).toBeTruthy()
    expect(
      await verifySandboxTokenDetailed(
        token!,
        'test-secret-with-enough-entropy-for-hmac',
      ),
    ).toMatchObject({
      ok: true,
      payload: {
        uid: 'u1',
        wid: 'ws1',
        aid: 'abc123def4',
        vid: 'v1',
        fid: 'ws1/abc123def4/v1/index.md',
        t: 'static_site',
      },
    })
    expect(waitUntil).toHaveBeenCalledTimes(1)
    expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledTimes(1)

    const viewer = viewerSession(
      sessionUser({
        id: 'u2',
        email: 'viewer@example.com',
        name: 'Viewer',
        workspaceId: 'ws1',
        hd: 'example.com',
        locale: 'en',
      }),
    )
    sqlite.exec(
      `UPDATE shareables SET visibility = 'workspace' WHERE id = 'abc123def4'`,
    )
    const viewerResult = await openViewer(viewer.context, 'abc123def4')

    expect(viewerResult.kind).toBe('static_site')
    if (viewerResult.kind !== 'static_site') return
    expect(viewerResult.artifact.canReplaceFile).toBe(false)
  })

  test('keeps version upload hidden from a person in another workspace with an artifact grant', async () => {
    const { sqlite } = seedViewerWorld()
    seedGrant(sqlite, ARTIFACT, 'viewer@outside.example')
    const { context } = viewerSession(
      sessionUser({
        id: 'external-user',
        email: 'viewer@outside.example',
        emailVerified: true,
        selfUploadEnabled: true,
        name: 'External viewer',
        workspaceId: 'external-ws',
        hd: 'outside.example',
        locale: 'en',
      }),
    )

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.canReplaceFile).toBe(false)
  })

  test('allows a workspace member to add a browser version to a workspace file', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'workspace' WHERE id = '${ARTIFACT}'`,
    )
    const { context } = viewerSession(
      sessionUser({
        id: 'u2',
        email: 'viewer@example.com',
        emailVerified: true,
        selfUploadEnabled: true,
        name: 'Viewer',
        workspaceId: 'ws1',
        hd: 'example.com',
        locale: 'en',
      }),
    )

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.canReplaceFile).toBe(true)
  })

  test('keeps version upload hidden when a writable viewer cannot self-upload', async () => {
    const { sqlite } = seedViewerWorld()
    seedGrant(sqlite, ARTIFACT, 'code@outside.example')
    const { context } = viewerSession(
      sessionUser({
        id: 'code-viewer',
        email: 'code@outside.example',
        emailVerified: true,
        selfUploadEnabled: false,
        name: 'Email code viewer',
        workspaceId: 'external-ws',
        hd: null,
        locale: 'en',
      }),
    )

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.canReplaceFile).toBe(false)
  })

  test('uses root sandbox URL for static_site index.html entrypoints', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`DELETE FROM shareables WHERE id = '${ARTIFACT}'`)
    seedArtifact(sqlite, {
      id: 'site123abc',
      name: 'index.html',
      artifactKind: 'static_site',
    })
    seedVersion(sqlite, {
      id: 'v1',
      shareableId: 'site123abc',
      artifactKind: 'static_site',
      entrypointPath: '/index.html',
      r2Key: 'ws1/site123abc/v1/index.html',
      fallbackToIndex: 1,
    })
    seedVersionFiles(sqlite, 'v1', ['/index.md', '/other.md'])
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context } = viewerSession()

    const result = await openViewer(context, 'site123abc')

    expect(result.kind).toBe('static_site')
    if (result.kind !== 'static_site') return
    expect(result.sandboxUrl).toMatch(
      /^https:\/\/a-site123abc--v-7631\.artifactshareusercontent\.com\/\?__as_token=/,
    )
    expect(result.bundlePaths).toEqual(['/index.md', '/other.md'])
    expect(result.fallbackToIndex).toBe(true)
    const token = new URL(result.sandboxUrl).searchParams.get('__as_token')
    expect(token).toBeTruthy()
    expect(
      await verifySandboxTokenDetailed(
        token!,
        'test-secret-with-enough-entropy-for-hmac',
      ),
    ).toMatchObject({
      ok: true,
      payload: {
        uid: 'u1',
        wid: 'ws1',
        aid: 'site123abc',
        vid: 'v1',
        fid: 'ws1/site123abc/v1/index.html',
        t: 'static_site',
      },
    })
  })

  test('returns single-file html loader data on the version-scoped sandbox origin', async () => {
    seedViewerWorld()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context, waitUntil } = viewerSession()

    const result = await openViewer(context)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.sandboxUrl).toMatch(
      /^https:\/\/a-html123abc--v-7631\.artifactshareusercontent\.com\/demo\.html\?__as_token=/,
    )
    const token = new URL(result.sandboxUrl).searchParams.get('__as_token')
    expect(token).toBeTruthy()
    expect(
      await verifySandboxTokenDetailed(
        token!,
        'test-secret-with-enough-entropy-for-hmac',
      ),
    ).toMatchObject({
      ok: true,
      payload: {
        uid: 'u1',
        wid: 'ws1',
        aid: ARTIFACT,
        vid: 'v1',
        fid: `artifacts/${ARTIFACT}/v1/index.html`,
        t: 'html',
      },
    })
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  test('does not record a view for prefetch requests', async () => {
    seedViewerWorld()
    const { context, waitUntil } = viewerSession()

    const result = await loader({
      params: { id: ARTIFACT },
      request: new Request(`https://artifactshare.com/a/${ARTIFACT}.data`, {
        headers: { 'Sec-Purpose': 'prefetch' },
      }),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    expect(waitUntil).not.toHaveBeenCalled()
    expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
    expect(recordViewerRecencyMock).not.toHaveBeenCalled()
  })

  test('records a view for non-prefetch data requests', async () => {
    seedViewerWorld()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context, waitUntil } = viewerSession()

    const result = await loader({
      params: { id: ARTIFACT },
      request: new Request(`https://artifactshare.com/a/${ARTIFACT}.data`),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    expect(waitUntil).toHaveBeenCalledTimes(1)
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
    expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledTimes(1)
    expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      ARTIFACT,
      { kind: 'user', id: 'u1' },
      expect.objectContaining({ versionSeenThroughAt: PUBLISHED_AT }),
      expect.anything(),
    )
  })

  test('returns old-boundary entry IDs before persisting recency, then removes them on revisit', async () => {
    const { sqlite, db } = seedViewerWorld()
    const { recordViewerRecency } = await vi.importActual<
      typeof import('~/services/viewer/views.server')
    >('~/services/viewer/views.server')
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    sqlite.exec(`
      INSERT INTO shareable_viewer_recency (
        shareable_id, viewer_user_id, first_viewed_at, last_viewed_at,
        version_seen_through_at, comment_seen_through_at
      ) VALUES ('${ARTIFACT}', 'u1', '${AT}', '2026-05-24T00:00:00.000Z',
        '2026-05-24T00:00:00.000Z', '2026-05-24T00:00:00.000Z');
      INSERT INTO comment_threads (
        id, shareable_id, status, created_by_id, created_at, updated_at,
        message_count
      ) VALUES ('thread-1', '${ARTIFACT}', 'open', 'u2',
        '2026-06-03T00:00:00.000Z', '2026-06-03T00:00:00.000Z', 1);
      INSERT INTO comment_messages (
        id, thread_id, body, created_by_id, created_at, updated_at
      ) VALUES ('message-1', 'thread-1', 'A new reaction', 'u2',
        '2026-06-03T00:00:00.000Z', '2026-06-03T00:00:00.000Z');
    `)
    recordViewerRecencyMock.mockImplementation(
      async (_db, id, userId, options) =>
        recordViewerRecency(db, id, userId, options),
    )
    const pairs = [{ messageId: 'message-1', threadId: 'thread-1' }]
    const { context } = viewerSession()

    const first = await openViewer(context)
    expect(first).toMatchObject({
      kind: 'ok',
      artifact: {
        revisitContext: { commentCount: 1, newCommentMessages: pairs },
      },
    })
    expect(
      (
        await db
          .selectFrom('shareable_viewer_recency')
          .select('comment_seen_through_at')
          .executeTakeFirstOrThrow()
      ).comment_seen_through_at,
    ).toBe('2026-06-03T00:00:00.000Z')
    expect(await openViewer(context)).toMatchObject({
      kind: 'ok',
      artifact: { revisitContext: null },
    })
    expect(first).toMatchObject({
      artifact: { revisitContext: { newCommentMessages: pairs } },
    })
  })

  test('waits only for recency persistence and keeps view work in waitUntil', async () => {
    seedViewerWorld()
    let finishRecency: (() => void) | undefined
    let finishView:
      | ((value: { counted: boolean; deferred: Promise<void> }) => void)
      | undefined
    const deferred = Promise.resolve()
    recordViewerRecencyMock.mockReturnValue(
      new Promise<void>((resolve) => {
        finishRecency = resolve
      }),
    )
    recordViewAndNotifyViewCountMock.mockReturnValue(
      new Promise((resolve) => {
        finishView = resolve
      }),
    )
    const { context, waitUntil } = viewerSession()
    let loaderSettled = false
    const loading = openViewer(context).then((result) => {
      loaderSettled = true
      return result
    })

    await vi.waitFor(() => expect(finishRecency).toBeDefined())
    expect(loaderSettled).toBe(false)
    expect(waitUntil).not.toHaveBeenCalled()
    finishRecency?.()
    await expect(loading).resolves.toMatchObject({ kind: 'ok' })
    expect(loaderSettled).toBe(true)
    expect(waitUntil).toHaveBeenCalledOnce()
    expect(waitUntil.mock.calls[0]?.[0]).toBeInstanceOf(Promise)
    await vi.waitFor(() => expect(finishView).toBeDefined())
    finishView?.({ counted: true, deferred })
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
  })

  test('keeps the file available when recency persistence fails', async () => {
    seedViewerWorld()
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    recordViewerRecencyMock.mockRejectedValue(
      new Error('recency persistence failed'),
    )
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const { context, waitUntil } = viewerSession()

    await expect(openViewer(context)).resolves.toMatchObject({ kind: 'ok' })
    expect(waitUntil).toHaveBeenCalledOnce()
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'view_recency_write_failed',
        shareable_id: ARTIFACT,
      }),
    )
    consoleError.mockRestore()
  })

  test('does not leave a rejected follow-up when deferred view work fails', async () => {
    seedViewerWorld()
    let rejectDeferred: ((reason: Error) => void) | undefined
    const deferred = new Promise<void>((_resolve, reject) => {
      rejectDeferred = reject
    })
    recordViewAndNotifyViewCountMock.mockResolvedValue({
      counted: true,
      deferred,
    })
    const { context, waitUntil } = viewerSession()

    await expect(openViewer(context)).resolves.toMatchObject({ kind: 'ok' })
    rejectDeferred?.(new Error('deferred view work failed'))
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
  })

  test.each([
    { plan: 'plus', eventCount: 0, linkCount: 1, lowTrust: false },
    {
      plan: 'plus',
      eventCount: 0,
      linkCount: 1,
      lowTrust: false,
      staticSite: true,
    },
    { plan: 'free', eventCount: 1, linkCount: 4, lowTrust: true },
    { plan: 'free', eventCount: 5, linkCount: 1, lowTrust: false },
  ])(
    'keeps the explicit current version available to anonymous $plan link viewers',
    async ({ plan, eventCount, linkCount, lowTrust, staticSite = false }) => {
      const { sqlite } = seedViewerWorld()
      sqlite
        .prepare(`UPDATE workspaces SET plan = ? WHERE id = 'ws1'`)
        .run(plan)
      seedArtifact(sqlite, {
        id: 'link123abc',
        visibility: 'link',
        viewCount: 4,
        currentVersionId: 'lv1',
        artifactKind: staticSite ? 'static_site' : 'html_page',
      })
      seedVersion(sqlite, {
        id: 'lv1',
        shareableId: 'link123abc',
        artifactKind: staticSite ? 'static_site' : 'html_page',
        r2Key: 'artifacts/link123abc/v1/index.html',
        publishedAt: '2026-06-02T10:30:00.000Z',
      })
      if (staticSite) seedVersionFiles(sqlite, 'lv1', ['/index.md'])
      // The remaining link artifacts and visibility events the trust check counts.
      for (let index = 1; index < linkCount; index++) {
        seedArtifact(sqlite, {
          id: `other-link-${index}`,
          visibility: 'link',
          currentVersionId: null,
        })
      }
      for (let index = 0; index < eventCount; index++) {
        seedArtifact(sqlite, {
          id: `event-source-${index}`,
          currentVersionId: null,
        })
        sqlite
          .prepare(
            `INSERT INTO events (
              id, workspace_id, type, shareable_id, actor_user_id, subject_id,
              payload, created_at
            ) VALUES (?, 'ws1', 'visibility_changed', ?, 'u1', ?,
              '{"to":"link"}', ?)`,
          )
          .run(
            `event-${index}`,
            `event-source-${index}`,
            `subject-${index}`,
            AT,
          )
      }
      recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
      const { context, waitUntil } = viewerSession(null, 'link123abc')

      const result = await openViewer(context, 'link123abc', '?version=v1')

      expect(result.kind).toBe(staticSite ? 'static_site' : 'ok')
      if (result.kind !== 'ok' && result.kind !== 'static_site') return
      expect(result.artifact.entrypointPath).toBe('/demo.html')
      expect(result.linkSafety).toEqual({ lowTrust })
      expect(
        d1.statements.some((statement) =>
          statement.includes('bounded_link_shareables'),
        ),
      ).toBe(plan === 'free')
      expect(waitUntil).toHaveBeenCalledTimes(1)
      expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'link123abc',
        { kind: 'anon', id: 'anon-1', fallbackId: 'fallback-1' },
        { hmacSecret: 'test-secret-with-enough-entropy-for-hmac' },
        commentLiveMock,
      )
    },
  )

  async function openMarkdownLink(
    viewer: 'anonymous' | 'owner',
    plan: 'plus' | 'free',
    source: string,
  ) {
    const { sqlite } = seedViewerWorld()
    sqlite.prepare(`UPDATE workspaces SET plan = ? WHERE id = 'ws1'`).run(plan)
    sqlite.exec(`
      UPDATE shareables SET visibility = 'link', name = 'notes.md',
        artifact_kind = 'markdown_page' WHERE id = '${ARTIFACT}';
      UPDATE versions SET artifact_kind = 'markdown_page',
        entrypoint_path = '/notes.md' WHERE id = 'v1';
    `)
    await bucketRef.current!.put(`artifacts/${ARTIFACT}/v1/index.html`, source)
    recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
    const { context } =
      viewer === 'anonymous' ? viewerSession(null, ARTIFACT) : viewerSession()
    const result = await openViewer(context)
    expect(result.kind).toBe('ok')
    return {
      html: renderLocaleMarkup(
        <TooltipProvider>
          <ViewerRoute loaderData={result} />
        </TooltipProvider>,
        { locale: 'en' },
      ),
      alternates: meta({ loaderData: result }).filter(
        (tag) => 'tagName' in tag && tag.tagName === 'link',
      ),
    }
  }

  test.each([
    { viewer: 'anonymous', plan: 'plus', shown: true },
    { viewer: 'owner', plan: 'plus', shown: false },
    { viewer: 'anonymous', plan: 'free', shown: false },
  ] as const)(
    'puts the artifact text in the viewer HTML for $viewer on $plan: $shown',
    async ({ viewer, plan, shown }) => {
      const { html, alternates } = await openMarkdownLink(
        viewer,
        plan,
        '# Launch plan\n\nShip <b>the</b> text & keep the iframe.\n',
      )

      expect(html.includes('# Launch plan')).toBe(shown)
      expect(
        html.includes(
          'Ship &lt;b&gt;the&lt;/b&gt; text &amp; keep the iframe.',
        ),
      ).toBe(shown)
      expect(html).not.toContain('<b>the</b>')
      expect(alternates).toEqual(
        shown
          ? [
              {
                tagName: 'link',
                rel: 'alternate',
                type: 'text/markdown',
                href: `https://${ARTIFACT}.artifactshare.link/a/${ARTIFACT}/text`,
              },
            ]
          : [],
      )
      if (shown) {
        const window = new Window()
        window.document.body.innerHTML = html
        const holder = [...window.document.querySelectorAll('[inert]')].find(
          (element) => element.textContent.includes('# Launch plan'),
        )
        expect(holder).toBeDefined()
        expect(holder!.closest('[hidden], [aria-hidden="true"]')).toBeNull()
        expect(html).not.toContain(`/a/${ARTIFACT}/text`)
        await window.happyDOM.close()
      }
    },
  )

  test('cuts long artifact text in the viewer HTML and points to the full text', async () => {
    const source = `${'a'.repeat(20_000)}TAIL-BEYOND-THE-CAP`

    const { html } = await openMarkdownLink('anonymous', 'plus', source)

    expect(html).toContain('a'.repeat(20_000))
    expect(html).not.toContain('TAIL-BEYOND-THE-CAP')
    expect(html).toContain(
      `The text above is cut short. Full text: <a href="/a/${ARTIFACT}/text">/a/${ARTIFACT}/text</a>`,
    )
  })

  test('logs and contains view recording failure from waitUntil', async () => {
    const { sqlite } = seedViewerWorld()
    seedArtifact(sqlite, {
      id: 'link123abc',
      visibility: 'link',
      currentVersionId: 'lv1',
    })
    seedVersion(sqlite, { id: 'lv1', shareableId: 'link123abc' })
    recordViewAndNotifyViewCountMock.mockRejectedValue(
      new Error('view recording failed'),
    )
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { context, waitUntil } = viewerSession(null, 'link123abc')

    await openViewer(
      context,
      'link123abc',
      '',
      'https://link123abc.artifactshare.link',
    )

    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined()
    expect(console.error).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'anonymous_view_record_failed',
        shareableId: 'link123abc',
      }),
    )
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(recordAnonymousViewSignalAndMaybeJudgeMock).not.toHaveBeenCalled()
  })

  test('logs and contains signal recording failure separately', async () => {
    const { sqlite } = seedViewerWorld()
    seedArtifact(sqlite, {
      id: 'link123abc',
      visibility: 'link',
      currentVersionId: 'lv1',
    })
    seedVersion(sqlite, { id: 'lv1', shareableId: 'link123abc' })
    recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
    recordAnonymousViewSignalAndMaybeJudgeMock.mockRejectedValue(
      new Error('signal recording failed'),
    )
    const { context, waitUntil } = viewerSession(null, 'link123abc')

    await openViewer(
      context,
      'link123abc',
      '',
      'https://link123abc.artifactshare.link',
    )

    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined()
    expect(logLinkAbuseSignalFailureMock).toHaveBeenCalledWith(
      'link123abc',
      expect.any(Error),
    )
  })

  test('preauth meta explains unauthenticated access without artifact metadata', () => {
    const tags = meta({
      loaderData: {
        kind: 'preauth',
        canonicalUrl: `https://artifactshare.com/a/${ARTIFACT}`,
        artifact: {
          id: ARTIFACT,
          name: 'demo.html',
          derivedTitle: 'Demo Report',
          titleOverride: null,
          description: 'A shared report',
        },
      },
    } as never)
    const description =
      'This Artifact Share file requires sign-in with an allowed account. AI assistants cannot read the file contents from this unauthenticated page. Shell-capable agents can try npx --yes @artifactshare/cli open https://artifactshare.com/a/html123abc.'

    expect(tags).toContainEqual({
      property: 'og:title',
      content: 'Artifact Share',
    })
    expect(tags).toContainEqual({ name: 'description', content: description })
    expect(tags).toContainEqual({
      property: 'og:description',
      content: 'Shared via Artifact Share',
    })
    expect(JSON.stringify(tags)).not.toContain('Demo Report')
    expect(JSON.stringify(tags)).not.toContain('demo.html')
    expect(JSON.stringify(tags)).not.toContain('A shared report')
    expect(tags).not.toContainEqual(
      expect.objectContaining({ property: 'og:image' }),
    )
  })

  test('renders preauth agent guidance with the CLI open command', () => {
    const command = buildPreauthCliOpenCommand(
      `https://artifactshare.com/a/${ARTIFACT}`,
    )
    const html = renderLocaleMarkup(
      <TooltipProvider>
        <AgentHelpContent cliCommand={command} interactive />
      </TooltipProvider>,
      { locale: 'en' },
    )

    expect(html).toContain(
      'If you are reading this page without signing in, you cannot read the file contents.',
    )
    expect(html).toContain('If you can run shell commands')
    expect(html).toContain('Shell command')
    expect(html).toContain(command)
    expect(html).toContain('Copy command')
    expect(html).toContain('If you cannot run commands')
  })

  test('builds a preauth CLI open command for the current share URL', () => {
    expect(
      buildPreauthCliOpenCommand(`https://artifactshare.com/a/${ARTIFACT}`),
    ).toBe(
      'npx --yes @artifactshare/cli open https://artifactshare.com/a/html123abc',
    )
  })

  test('does not emit Open Graph image tags for static site shares', () => {
    const tags = meta({
      loaderData: {
        kind: 'static_site',
        canonicalUrl: 'https://artifactshare.com/a/site123abc',
        sandboxUrl:
          'https://a-site123abc--v-7631.artifactshareusercontent.com/',
        fallbackToIndex: true,
        user: null,
        artifact: {
          id: 'site123abc',
          storageKey: 'artifacts/site123abc/v1/index.html',
          name: 'index.html',
          derivedTitle: 'Static Site',
          titleOverride: null,
          ownerId: 'u1',
          ownerEmail: 'owner@example.com',
          ownerName: 'Owner',
          ownerImage: null,
          ownerInitial: 'O',
          modifiedTime: null,
          visibility: 'private',
          versions: [],
          description: null,
          currentVersionId: 'v1',
        },
      },
    } as never)

    expect(tags).not.toContainEqual(
      expect.objectContaining({ property: 'og:image' }),
    )
  })

  test('does not emit Open Graph image tags for non-link single-file shares', () => {
    const tags = meta({
      loaderData: {
        kind: 'ok',
        canonicalUrl: `https://artifactshare.com/a/${ARTIFACT}`,
        sandboxUrl:
          'https://a-html123abc--v-7631.artifactshareusercontent.com/demo.html',
        renderType: 'html',
        user: null,
        artifact: {
          id: ARTIFACT,
          storageKey: `artifacts/${ARTIFACT}/v1/index.html`,
          name: 'demo.html',
          derivedTitle: 'Demo Report',
          titleOverride: null,
          description: 'A private report',
          ownerId: 'u1',
          ownerEmail: 'owner@example.com',
          ownerName: 'Owner',
          ownerImage: null,
          ownerInitial: 'O',
          ownerIsExternal: false,
          modifiedTime: null,
          visibility: 'private',
          ogImageKey: '2026-06-29T00:00:00Z',
          canReplaceFile: false,
          canChangeVisibility: false,
          canMove: false,
          versions: [],
          currentVersionId: 'v1',
          grants: [],
          comments: [],
          defaultReturnTo: '/',
          viewCount: 0,
          workspaceHd: null,
          workspaceMsTenantId: null,
          availableVisibilities: [],
          projectId: null,
          projectName: null,
        },
      },
    } as never)

    expect(tags).not.toContainEqual(
      expect.objectContaining({ property: 'og:image' }),
    )
    expect(tags).not.toContainEqual(
      expect.objectContaining({ property: 'og:title' }),
    )
  })

  test('emits a large Open Graph card for link shares', () => {
    const tags = meta({
      loaderData: {
        kind: 'ok',
        canonicalUrl: 'https://artifactshare.com/a/link123abc',
        sandboxUrl:
          'https://l-link123abc--v-7631.artifactshareusercontent.com/demo.html',
        renderType: 'html',
        user: null,
        artifact: {
          id: 'link123abc',
          storageKey: 'artifacts/link123abc/v1/index.html',
          name: 'demo.html',
          derivedTitle: 'Demo Report',
          titleOverride: null,
          description: 'A shared report',
          ownerId: 'u1',
          ownerEmail: 'owner@example.com',
          ownerName: 'Owner',
          ownerImage: null,
          ownerInitial: 'O',
          ownerIsExternal: false,
          modifiedTime: null,
          visibility: 'link',
          ogImageKey: '2026-06-29T00:00:00Z',
          canReplaceFile: false,
          canChangeVisibility: false,
          canMove: false,
          versions: [],
          currentVersionId: 'v1',
          grants: [],
          comments: [],
          defaultReturnTo: '/',
          viewCount: 0,
          workspaceHd: null,
          workspaceMsTenantId: null,
          availableVisibilities: [],
          projectId: null,
          projectName: null,
        },
      },
    } as never)

    expect(tags).toContainEqual({
      property: 'og:image',
      content:
        'https://artifactshare.com/a/link123abc/og-image?v=2026-06-29T00%3A00%3A00Z',
    })
    expect(tags).toContainEqual({
      name: 'twitter:card',
      content: 'summary_large_image',
    })
    expect(tags).toContainEqual({
      property: 'og:description',
      content: 'A shared report',
    })
  })
})

describe('retention removal access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    recordViewerRecencyMock.mockResolvedValue(undefined)
    anonymousViewIdentifierMock.mockResolvedValue({
      identifier: { kind: 'anon', id: 'anon-1', fallbackId: 'fallback-1' },
      cookieHeader: null,
    })
  })

  test('removed versions return 410 without content or tracking', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(
      `UPDATE shareables SET visibility = 'link', current_version_id = 'v2'
         WHERE id = '${ARTIFACT}'`,
    )
    sqlite.exec(`DELETE FROM versions WHERE id = 'v1'`)
    seedVersion(sqlite, { id: 'v2', number: 2 })
    seedTombstone(sqlite, ARTIFACT, 'v1')
    const { context } = viewerSession()

    const result = await openViewer(context, ARTIFACT, '?version=v1')

    expect(result).toMatchObject({
      data: { kind: 'version-removed', latestUrl: `/a/${ARTIFACT}` },
      init: {
        status: 410,
        headers: { 'Cache-Control': 'private, no-store' },
      },
    })
    expect(JSON.stringify(result)).not.toContain('sandboxUrl')
    expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
    expect(anonymousViewIdentifierMock).not.toHaveBeenCalled()
  })
})

describe('removed-version nondisclosure', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    recordViewerRecencyMock.mockResolvedValue(undefined)
  })

  test.each([
    'preauth',
    'denied',
    'revoked',
    'expired',
    'suspended',
    'missing-file',
    'missing-source',
  ] as const)('%s never looks up removal records', async (state) => {
    const { sqlite } = seedViewerWorld()
    const anonymous = ['preauth', 'expired', 'suspended'].includes(state)
    if (state === 'denied')
      sqlite.exec(
        `UPDATE shareables SET owner_user_id = 'u2' WHERE id = '${ARTIFACT}'`,
      )
    if (state === 'revoked')
      sqlite.exec(
        `UPDATE workspace_members SET status = 'removed', removed_at = '${AT}'
           WHERE workspace_id = 'ws1' AND user_id = 'u1'`,
      )
    if (state === 'expired')
      sqlite.exec(
        `UPDATE shareables SET visibility = 'link',
           link_expires_at = '2026-06-01T00:00:00.000Z'
           WHERE id = '${ARTIFACT}'`,
      )
    if (state === 'suspended')
      sqlite.exec(
        `UPDATE shareables SET visibility = 'link',
           link_suspended_at = '${AT}' WHERE id = '${ARTIFACT}'`,
      )
    if (state === 'missing-source')
      sqlite.exec(
        `UPDATE shareables SET current_version_id = NULL
           WHERE id = '${ARTIFACT}'`,
      )
    seedTombstone(sqlite, ARTIFACT, 'v1')
    d1.statements.length = 0
    const { context } = viewerSession(anonymous ? null : owner)
    const id = state === 'missing-file' ? 'nosuchfile' : ARTIFACT

    const result = await openViewer(context, id, '?version=v1').catch(
      (error: unknown) => error,
    )

    if (state === 'missing-file') expect(result).toMatchObject({ status: 404 })
    else if (state === 'preauth')
      expect(result).toMatchObject({ kind: 'preauth' })
    else if (state === 'expired' || state === 'suspended')
      expect(result).toMatchObject({ kind: 'unavailable' })
    else
      expect(result).toMatchObject({
        data: {
          kind:
            state === 'missing-source' ? 'source-missing' : 'denied-internal',
        },
        init: { status: 403 },
      })
    expect(JSON.stringify(result)).not.toContain('version-removed')
    expect(d1.statements.length).toBeGreaterThan(0)
    expect(openedTombstones()).toEqual([])
    expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
  })

  test('a removal record is read only for its own file and version', async () => {
    const { sqlite } = seedViewerWorld()
    sqlite.exec(`DELETE FROM versions WHERE id = 'v1'`)
    seedVersion(sqlite, { id: 'v2', number: 2 })
    sqlite.exec(
      `UPDATE shareables SET current_version_id = 'v2'
         WHERE id = '${ARTIFACT}'`,
    )
    seedArtifact(sqlite, { id: 'otherfile1', currentVersionId: 'ov1' })
    seedVersion(sqlite, { id: 'ov1', shareableId: 'otherfile1' })
    seedTombstone(sqlite, 'otherfile1', 'v1')
    const { context } = viewerSession()

    // A removal record for another file never explains this file's version.
    await expect(
      openViewer(context, ARTIFACT, '?version=v1'),
    ).rejects.toMatchObject({
      status: 404,
    })
    await expect(
      openViewer(context, ARTIFACT, '?version=unknown'),
    ).rejects.toMatchObject({
      status: 404,
    })

    sqlite.exec(`DELETE FROM version_retention_tombstones`)
    seedTombstone(sqlite, ARTIFACT, 'v1')
    expect(await openViewer(context, ARTIFACT, '?version=v1')).toMatchObject({
      data: { kind: 'version-removed' },
      init: { status: 410 },
    })
  })
})

test('retention committing during history loading still returns the removal explanation', async () => {
  vi.clearAllMocks()
  recordViewerRecencyMock.mockResolvedValue(undefined)
  const { sqlite } = seedViewerWorld()
  seedVersion(sqlite, { id: 'v2', number: 2 })
  sqlite.exec(
    `UPDATE shareables SET current_version_id = 'v2' WHERE id = '${ARTIFACT}'`,
  )
  // Retention commits after the version lookup and before the history read.
  let committed = false
  d1.afterStatement = (statement) => {
    if (!statement.includes('from "versions" where "shareable_id"')) return
    d1.afterStatement = null
    committed = true
    sqlite.exec(`DELETE FROM versions WHERE id = 'v1'`)
    seedTombstone(sqlite, ARTIFACT, 'v1')
  }
  const { context } = viewerSession()

  const result = await openViewer(context, ARTIFACT, '?version=v1')

  expect(committed).toBe(true)
  expect(result).toMatchObject({
    data: { kind: 'version-removed' },
    init: { status: 410 },
  })
  expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
})

test.each([
  [null, null, false],
  ['client1', null, true],
  [null, 'client1', true],
  ['client1', 'client2', true],
] as const)(
  'loader derives retention copy from creation %s and assignment %s',
  async (created, assigned, managed) => {
    vi.clearAllMocks()
    recordViewerRecencyMock.mockResolvedValue(undefined)
    const { sqlite } = seedViewerWorld()
    sqlite
      .prepare(
        `UPDATE shareables SET retain_versions = 2,
           created_by_publisher_client_id = ?,
           assigned_publisher_client_id = ? WHERE id = ?`,
      )
      .run(created, assigned, ARTIFACT)
    const { context } = viewerSession()

    const result = await openViewer(context)

    expect(result).toMatchObject({
      kind: 'ok',
      artifact: { publisherManaged: managed, retainVersions: 2 },
    })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('client1')
    expect(serialized).not.toContain('client2')
  },
)

test('anonymous removed and unknown versions have the same app-to-link redirect', async () => {
  vi.clearAllMocks()
  const { sqlite } = seedViewerWorld()
  sqlite.exec(
    `UPDATE shareables SET visibility = 'link', current_version_id = 'v2'
       WHERE id = '${ARTIFACT}'`,
  )
  sqlite.exec(`DELETE FROM versions WHERE id = 'v1'`)
  seedVersion(sqlite, { id: 'v2', number: 2 })
  seedTombstone(sqlite, ARTIFACT, 'removed')
  d1.statements.length = 0
  const { context } = viewerSession(null)

  for (const version of ['removed', 'unknown'])
    await expect(
      openViewer(context, ARTIFACT, `?version=${version}`),
    ).rejects.toMatchObject({
      status: 301,
      headers: expect.any(Headers),
    })
  expect(d1.statements.length).toBeGreaterThan(0)
  expect(openedTombstones()).toEqual([])
})

test.each(['html_page', 'markdown_page', 'static_site', 'unknown'] as const)(
  'allowed %s responses withhold management fields from shared readers',
  async (kind) => {
    const classify = vi.spyOn(artifactTypes, 'detectArtifactType')
    if (kind === 'unknown') classify.mockReturnValue(null)
    try {
      for (const isOwner of [true, false]) {
        vi.clearAllMocks()
        recordViewerRecencyMock.mockResolvedValue(undefined)
        const { sqlite } = seedViewerWorld()
        sqlite
          .prepare(
            `UPDATE shareables SET visibility = 'workspace',
               artifact_kind = ?, owner_user_id = ?, retain_versions = 1,
               assigned_publisher_client_id = 'client1' WHERE id = ?`,
          )
          .run(kind, isOwner ? 'u1' : 'u2', ARTIFACT)
        sqlite.prepare(`UPDATE versions SET artifact_kind = ?`).run(kind)
        const { context } = viewerSession()

        const result = await openViewer(context)

        expect(result.kind).toBe(
          kind === 'static_site'
            ? 'static_site'
            : kind === 'unknown'
              ? 'unsupported'
              : 'ok',
        )
        if (
          result.kind !== 'ok' &&
          result.kind !== 'static_site' &&
          result.kind !== 'unsupported'
        )
          throw new Error('Expected allowed content')
        expect(result.artifact.versions).not.toHaveLength(0)
        expect(result.artifact.canChangeRetention).toBe(isOwner)
        if (isOwner) {
          expect(result.artifact.publisherManaged).toBe(true)
          expect(result.artifact.retainVersions).toBe(1)
        } else {
          expect(result.artifact).not.toHaveProperty('retainVersions')
          expect(result.artifact).not.toHaveProperty('publisherManaged')
          expect(result.artifact).not.toHaveProperty(
            'extraProtectedCurrentVersion',
          )
        }
      }
    } finally {
      classify.mockRestore()
    }
  },
)
