vi.mock('~/services/version-retention.server', () => ({
  hasExtraProtectedCurrentVersion: async () => false,
}))
import * as artifactTypes from '~/lib/artifact-type'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { ViewerShell } from './+components/viewer-shell'
import { createViewerRevisitFixture } from '~/test/viewer-revisit-fixture'
import * as viewerRevisitService from '~/services/viewer/viewer-revisit.server'
import type { ViewerRevisitContext } from '~/lib/viewer-revisit'
import { VersionRows } from './+components/version-rows'
import { bindI18n } from '~/lib/i18n'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { BOT_EMAIL_DOMAIN } from '~/lib/bot-account'
import { verifySandboxTokenDetailed } from '~/lib/sandbox-token'
import {
  ctxContext,
  linkDomainContext,
  userContext,
} from '~/middleware/context'

const commentLiveMock = vi.hoisted(() => ({
  getByName: vi.fn(),
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    APP_ENV: 'production',
    ARTIFACT_DELIVERY_STAGE: 'usercontent',
    BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-hmac',
    BETTER_AUTH_URL: 'https://artifactshare.com',
    VIEW_DEDUP: {},
    ARTIFACT_LIVE: commentLiveMock,
  },
}))

const dbMock = vi.hoisted(() => ({
  selectFrom: vi.fn(),
  updateTable: vi.fn(),
}))
const accessFactsResultMock = vi.hoisted(() => vi.fn())
const isWorkspaceAccessRevokedMock = vi.hoisted(() => vi.fn())
const listGrantsMock = vi.hoisted(() => vi.fn())
const canUpdateShareableVersionMock = vi.hoisted(() => vi.fn())
const countShareableViewersMock = vi.hoisted(() => vi.fn())
const recordViewerRecencyMock = vi.hoisted(() => vi.fn())
const recordViewAndNotifyViewCountMock = vi.hoisted(() => vi.fn())
const anonymousViewIdentifierMock = vi.hoisted(() => vi.fn())
const recordAnonymousViewSignalAndMaybeJudgeMock = vi.hoisted(() => vi.fn())
const logLinkAbuseSignalFailureMock = vi.hoisted(() => vi.fn())

vi.mock('~/services/db.server', () => ({
  createDb: () => dbMock,
}))
vi.mock('~/modules/access', async (original) => {
  const actual = await original<typeof import('~/modules/access')>()
  const { openShareableFrom } = await import('~/test/open-shareable-mock')
  const facts = async (...args: unknown[]) => {
    const result = await accessFactsResultMock(...args)
    if (!result) return result
    const input = args[1] as { viewerUserId: string | null }
    const allowed =
      result.kind !== 'access-denied' && result.kind !== 'link-suspended'
    return {
      visibility: allowed ? 'link' : 'private',
      viewerUserId: input.viewerUserId,
      ownerUserId: 'owner-1',
      viewerWorkspaceId: 'viewer-workspace',
      artifactWorkspaceId: 'artifact-workspace',
      viewerEmailVerified: true,
      anonymousLinkAllowed: allowed && input.viewerUserId === null,
      linkSuspended: result.kind === 'link-suspended',
      isTeamAdmin: false,
      hasShareableGrant: allowed && input.viewerUserId !== null,
      containerKind: null,
      containerBaseVisibility: null,
      isProjectCreator: false,
      isProjectAdmin: false,
      hasProjectGrant: false,
      workspaceAccessRevoked: result.workspaceAccessRevoked ?? false,
    }
  }
  return {
    ...actual,
    isWorkspaceAccessRevoked: isWorkspaceAccessRevokedMock,
    isActiveShareableOwner: async (
      db: never,
      shareable: { owner_user_id: string; workspace_id: string },
      userId: string,
    ) =>
      shareable.owner_user_id === userId &&
      !(await isWorkspaceAccessRevokedMock(db, shareable.workspace_id, userId)),
    facts,
    openShareable: openShareableFrom(
      facts as never,
      actual.viewerAccessAllowed,
    ),
  }
})
vi.mock('~/services/owned-shareables.server', () => ({
  canUpdateShareableVersion: canUpdateShareableVersionMock,
}))
vi.mock('~/services/shareable/shareable-sharing.server', () => ({
  listGrants: listGrantsMock,
}))
vi.mock('~/services/viewer/viewer-list.server', () => ({
  countShareableViewers: countShareableViewersMock,
}))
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

const viewerLocale = vi.hoisted(() => ({ value: null as 'en' | 'ja' | null }))

vi.mock('~/hooks/use-t', () => ({
  useT: () =>
    viewerLocale.value
      ? bindI18n(viewerLocale.value)
      : {
          locale: 'en',
          t: (key: string) =>
            ({
              'lp.invite.aiBody':
                'If you are reading this page without signing in, you cannot read the file contents.',
              'lp.invite.cliTitle': 'If you can run shell commands',
              'lp.invite.cliBody':
                'Use the CLI to open this link, then sign in with an account included in the sharing settings.',
              'lp.invite.chatTitle': 'If you cannot run commands',
              'lp.invite.chatBody':
                'Ask the user to attach the file, sign in with an allowed account, or ask the person who shared it to add access or change the sharing settings.',
              'lp.invite.commandLabel': 'Shell command',
              'lp.invite.copyCommand': 'Copy command',
              'lp.invite.copyCopied': 'Copied',
              'lp.invite.copyFailed': 'Copy failed',
            })[key] ?? key,
          tPlural: (key: string, n: number) => `${key}:${n}`,
        },
}))

import { AgentHelpContent, buildPreauthCliOpenCommand } from './+viewer'
import { loader, meta } from './index'

describe('/a/:id loader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    viewerLocale.value = null
    isWorkspaceAccessRevokedMock.mockResolvedValue(false)
    canUpdateShareableVersionMock.mockResolvedValue(false)
    recordViewerRecencyMock.mockResolvedValue(undefined)
    countShareableViewersMock.mockResolvedValue({
      requesterEligible: false,
      viewerCount: 0,
    })
    anonymousViewIdentifierMock.mockResolvedValue({
      identifier: { kind: 'anon', id: 'anon-1', fallbackId: 'fallback-1' },
      cookieHeader: null,
    })
    recordAnonymousViewSignalAndMaybeJudgeMock.mockResolvedValue(undefined)
  })

  test('a format classified as unsupported retains the unsupported viewer', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        version_artifact_kind: 'unknown',
        artifact_kind: 'unknown',
        name: 'archive.zip',
        entrypoint_path: '/archive.zip',
      },
    })
    // All currently persisted kinds are supported; exercise the loader's existing
    // fallback classifier branch without expanding its format/access policy.
    const classify = vi
      .spyOn(artifactTypes, 'detectArtifactType')
      .mockReturnValue(null)
    try {
      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request('https://artifactshare.com/a/html123abc'),
        context,
      } as never)
      expect(result.kind).toBe('unsupported')
      if (result.kind !== 'unsupported')
        throw new Error('Expected unsupported viewer')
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
      viewerLocale.value = locale
      recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
      const { context } = setupHtmlShareable({
        shareable: {
          visibility: 'link',
          current_version_id: 'v2',
          created_by_publisher_client_id: scheduled ? 'client1' : null,
        },
      })
      if (anonymous) {
        context.set(userContext, null)
        context.set(linkDomainContext, { shareableId: 'html123abc' })
      }
      const select = dbMock.selectFrom.getMockImplementation()!
      dbMock.selectFrom.mockImplementation((table: string) => {
        if (table !== 'versions') return select(table)
        return chain({
          executeTakeFirst: vi.fn().mockResolvedValue({
            id: historical ? 'v1' : 'v2',
            artifact_kind: 'html_page',
            entrypoint_path: '/demo.html',
            r2_key: 'artifacts/html123abc/v1/index.html',
            published_at: '2026-05-23T00:00:00.000Z',
            count: 2,
          }),
          execute: vi.fn().mockResolvedValue(
            ['v2', 'v1'].map((id, index) => ({
              id,
              number: 2 - index,
              createdAt: '2026-05-23T00:00:00.000Z',
              publisherClientId: scheduled ? 'client1' : null,
              sizeBytes: 128,
            })),
          ),
        })
      })
      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request(
          `https://artifactshare.com/a/html123abc${historical ? '?version=v1' : ''}`,
        ),
        context,
      } as never)
      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') throw new Error('Expected published viewer')
      expect(result.artifact.displayedVersionId).toBe(historical ? 'v1' : 'v2')
      expect(result.artifact.isHistoricalVersion).toBe(historical)
      const router = createMemoryRouter([
        {
          path: '/',
          Component: () => (
            <TooltipProvider>
              <ViewerShell
                artifact={result.artifact}
                user={result.user}
                renderType={null}
                sandboxUrl={null}
                bundlePaths={[]}
              />
            </TooltipProvider>
          ),
        },
      ])
      try {
        const html = renderToStaticMarkup(<RouterProvider router={router} />)
        expect(html).not.toMatch(/Data updated|データ更新/)
        // Use the translated activity label so both locales inspect the same chrome.
        const activityAside = html
          .split('<aside')
          .slice(1)
          .find((part) =>
            part
              .split('>')[0]
              .includes(bindI18n(locale).t('vw.activityStatus')),
          )
        expect(activityAside).toBeDefined()
        expect(activityAside!.split('>')[0].includes('hidden=""')).toBe(
          anonymous,
        )
        if (!anonymous) expect(html).toContain('aria-expanded="false"')
      } finally {
        router.dispose()
      }
    },
  )

  test('returns preauth without artifact metadata for anonymous shares', async () => {
    const shareable = {
      id: 'html123abc',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'demo.html',
      derived_title: 'Demo Report',
      title_override: null,
      description: 'A shared report',
      visibility: 'private',
      current_version_id: 'v1',
      owner_email: 'owner@example.com',
      owner_name: 'Owner',
      owner_image: null,
      r2_key: 'artifacts/html123abc/v1/index.html',
      entrypoint_path: '/demo.html',
      version_artifact_kind: 'html_page',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'version_retention_tombstones') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    accessFactsResultMock.mockResolvedValue({ kind: 'access-denied' })
    const context = new Map()
    context.set(userContext, null)

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result).toEqual({
      kind: 'preauth',
      canonicalUrl: 'https://artifactshare.com/a/html123abc',
      artifact: {
        id: 'html123abc',
        name: null,
        derivedTitle: null,
        titleOverride: null,
        description: null,
      },
    })
  })

  test('returns unavailable for non-link visibility on the link domain', async () => {
    dbMock.selectFrom.mockReturnValue(
      shareableQuery({
        id: 'html123abc',
        visibility: 'private',
        current_version_id: 'v1',
        r2_key: 'artifacts/html123abc/v1/index.html',
      }),
    )
    accessFactsResultMock.mockResolvedValue({ kind: 'access-denied' })
    const context = new Map()
    context.set(userContext, {
      id: 'owner',
      email: 'owner@example.com',
      workspaceId: 'ws1',
    })
    context.set(linkDomainContext, { shareableId: 'html123abc' })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://html123abc.artifactshare.link/'),
      context,
    } as never)

    expect(result).toEqual({
      kind: 'unavailable',
      user: null,
      appOrigin: 'https://artifactshare.com',
    })
  })

  test('redirects an allowed anonymous link without caching the redirect', async () => {
    const shareable = {
      id: 'html123abc',
      visibility: 'link',
      current_version_id: 'v2',
      r2_key: 'artifacts/html123abc/v2/index.html',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'version_retention_tombstones') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    const context = new Map()
    context.set(userContext, null)
    accessFactsResultMock.mockResolvedValue({
      kind: 'access-granted',
      meta: {
        modifiedTime: null,
        name: 'demo.html',
        mimeType: 'text/html',
        ownerEmail: null,
      },
    })

    const response = (await loader({
      params: { id: 'html123abc' },
      request: new Request(
        'https://artifactshare.com/a/html123abc?version=v1&gclid=click-id',
      ),
      context,
    } as never).catch((error: unknown) => error)) as Response

    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(
      'https://html123abc.artifactshare.link/?gclid=click-id',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  test('returns only the generic suspended reason to an anonymous viewer', async () => {
    dbMock.selectFrom.mockReturnValue(
      shareableQuery({
        id: 'html123abc',
        workspace_id: 'ws1',
        owner_user_id: 'u1',
        visibility: 'link',
        link_suspended_at: '2026-09-08T00:00:00.000Z',
        link_suspended_reason: 'private operator reason',
        current_version_id: 'v1',
        r2_key: 'artifacts/html123abc/v1/index.html',
      }),
    )
    accessFactsResultMock.mockResolvedValue({ kind: 'link-suspended' })
    const context = new Map()
    context.set(userContext, null)

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result).toEqual({
      kind: 'unavailable',
      user: null,
      appOrigin: 'https://artifactshare.com',
      reason: 'link-suspended',
    })
    expect(JSON.stringify(result)).not.toContain('private operator reason')
  })

  test('serializes the saved suspension reason and appeal flag for the owner', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        visibility: 'link',
        link_suspended_at: '2026-09-08T00:00:00.000Z',
        link_suspended_reason: 'private operator reason',
        link_expires_at: null,
        link_sharing_enabled: 1,
        external_posting_enabled: 1,
        link_expiry_default_days: 30,
        link_expiry_max_days: null,
        plan: 'plus',
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      linkSuspended: true,
      linkSuspendedReason: 'private operator reason',
      canAppealLinkSuspension: true,
    })
    expect(accessFactsResultMock).toHaveBeenCalledWith(dbMock, {
      shareableId: 'html123abc',
      viewerUserId: 'u1',
      now: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
    })
  })

  test.each([false, true])(
    'renders a labeled historical version without recording a view (outside history cap: %s)',
    async (outsideCap) => {
      const shareable = {
        id: 'html123abc',
        workspace_id: 'ws1',
        owner_user_id: 'u1',
        name: 'demo.html',
        artifact_kind: 'html_page',
        derived_title: null,
        title_override: null,
        description: null,
        visibility: 'private',
        current_version_id: 'v2',
        current_published_at: '2026-05-25T00:00:00Z',
        owner_email: 'owner@example.com',
        owner_name: 'Owner',
        owner_image: null,
        owner_kind: 'human',
        r2_key: 'artifacts/html123abc/v2/index.html',
        entrypoint_path: '/index.html',
        fallback_to_index: 0,
        version_artifact_kind: 'html_page',
        view_count: 2,
        updated_at: '2026-05-25T00:00:00Z',
      }
      let versionQueryCount = 0
      dbMock.selectFrom.mockImplementation((table: string) => {
        if (table === 'shareables') return shareableQuery(shareable)
        if (table === 'versions') {
          versionQueryCount += 1
          if (versionQueryCount === 1) {
            return chain({
              executeTakeFirst: vi.fn().mockResolvedValue({
                id: 'v1',
                artifact_kind: 'html_page',
                entrypoint_path: '/index.html',
                r2_key: 'artifacts/html123abc/v1/index.html',
                fallback_to_index: 0,
                published_at: '2026-05-24T00:00:00Z',
              }),
            })
          }
          if (outsideCap && versionQueryCount === 3)
            return chain({
              executeTakeFirst: vi.fn().mockResolvedValue({
                id: 'v1',
                label: 'Restructured',
                publisherClientId: 'client1',
                createdByName: 'Scheduled Owner',
                createdByEmail: 'owner@example.com',
                ordinal: 41,
                createdAt: '2026-05-24T00:00:00Z',
                sizeBytes: 128,
              }),
            })
          return chain({
            executeTakeFirst: vi
              .fn()
              .mockResolvedValue({ count: outsideCap ? 51 : 2 }),
            execute: vi.fn().mockResolvedValue(
              [
                {
                  id: 'v2',
                  number: 52,
                  createdByName: 'Human Owner',
                  createdAt: '2026-05-25T00:00:00Z',
                  sizeBytes: 256,
                },
                {
                  id: 'v1',
                  number: 41,
                  label: 'Restructured',
                  publisherClientId: 'client1',
                  createdByName: 'Scheduled Owner',
                  createdByEmail: 'owner@example.com',
                  createdAt: '2026-05-24T00:00:00Z',
                  sizeBytes: 128,
                },
              ].filter((row) => !outsideCap || row.id !== 'v1'),
            ),
          })
        }
        if (table === 'workspaces' || table === 'workspace_members') {
          return emptyFirstQuery()
        }
        throw new Error(`unexpected table ${table}`)
      })
      accessFactsResultMock.mockResolvedValue({
        kind: 'ok',
        meta: {
          modifiedTime: '2026-05-25T00:00:00Z',
          name: 'demo.html',
          mimeType: 'text/html',
          ownerEmail: 'owner@example.com',
        },
      })
      listGrantsMock.mockResolvedValue({ kind: 'ok', grants: [] })
      const context = new Map()
      context.set(userContext, {
        id: 'u1',
        email: 'owner@example.com',
        name: 'Owner',
        image: null,
        workspaceId: 'ws1',
        hd: 'example.com',
        locale: 'en',
      })
      context.set(ctxContext, { waitUntil: vi.fn() })

      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request(
          'https://artifactshare.com/a/html123abc?version=v1',
        ),
        context,
      } as never)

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
        expect(html).not.toContain('owner@example.com')
        expect(html).toContain('Human Owner')
        expect(html).toContain('Restructured')
      }
      expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
      // A retained history link can disappear between visits after pruning.
      dbMock.selectFrom.mockImplementation((table: string) => {
        if (table === 'shareables') return shareableQuery(shareable)
        return emptyFirstQuery()
      })
      await expect(
        loader({
          params: { id: 'html123abc' },
          request: new Request(
            'https://artifactshare.com/a/html123abc?version=v1',
          ),
          context,
        } as never),
      ).rejects.toMatchObject({ status: 404 })
      // Historical versions never query or expose the viewer list.
      expect(countShareableViewersMock).not.toHaveBeenCalled()
      expect(result.artifact).toMatchObject({
        showViewerListMetaEntry: false,
        viewerListCount: 0,
      })
    },
  )

  test('exposes viewer-list fields for an active human member of the file workspace', async () => {
    const { context } = setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    countShareableViewersMock.mockResolvedValue({
      requesterEligible: true,
      viewerCount: 3,
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(countShareableViewersMock).toHaveBeenCalledWith(expect.anything(), {
      shareableId: 'html123abc',
      requesterUserId: 'u1',
    })
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: true,
      viewerListCount: 3,
    })
    // Internal derivation only; never serialized into the loader payload.
    expect(result.artifact).not.toHaveProperty('canViewViewerList')
  })

  test('loads bridge requester attribution for the displayed bot-published version', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        artifact_workspace_hd: 'example.com',
        container_creator_email: 'owner@example.com',
      },
      bridgeAttribution: {
        requester_display_name: 'Aki Tanaka',
        requester_verified_email: 'aki@example.org',
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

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
    const { context } = setupHtmlShareable({
      shareable: {
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        artifact_workspace_hd: 'example.com',
        container_creator_email: 'owner@example.com',
      },
      bridgeAttribution: {
        requester_display_name: null,
        requester_verified_email: 'aki@example.com',
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.bridgeRequesterLabel).toBe('aki@example.com')
  })

  test('does not expose requester email fallback to authenticated external link viewers', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        workspace_id: 'external-ws',
        visibility: 'link',
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
      },
      bridgeAttribution: {
        requester_display_name: null,
        requester_verified_email: 'aki@example.org',
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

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
    const { context } = setupHtmlShareable({
      shareable: {
        workspace_id: 'external-ws',
        visibility: 'link',
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        artifact_workspace_hd: 'example.com',
        container_creator_email: 'owner@example.com',
      },
      bridgeAttribution: {
        requester_display_name: 'Aki Tanaka',
        requester_verified_email: 'aki@example.org',
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: true,
    })
  })

  test.each([
    [
      'workspace email domain',
      { artifact_workspace_email_domain: 'example.org' },
      undefined,
    ],
    ['claimed domain', {}, 'ws1'],
  ])(
    'does not mark a bridge requester from the %s as external',
    async (_label, shareable, bridgeRequesterClaimWorkspaceId) => {
      const { context } = setupHtmlShareable({
        shareable: {
          owner_kind: 'bot',
          owner_name: 'Publishing bot',
          owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
          artifact_workspace_hd: null,
          artifact_workspace_email_domain: null,
          ...shareable,
        },
        bridgeAttribution: {
          requester_display_name: 'Aki Tanaka',
          requester_verified_email: 'aki@example.org',
        },
        bridgeRequesterClaimWorkspaceId,
      })

      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request('https://artifactshare.com/a/html123abc'),
        context,
      } as never)

      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') return
      expect(result.artifact).toMatchObject({
        bridgeRequesterLabel: 'Aki Tanaka',
        ownerIsExternal: false,
      })
    },
  )

  test('does not mark an active workspace member as external in a domainless workspace', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        artifact_workspace_hd: null,
        artifact_workspace_email_domain: null,
        container_creator_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
      },
      bridgeAttribution: {
        requester_display_name: 'Aki Tanaka',
        requester_verified_email: 'aki@example.com',
      },
      bridgeRequesterIsActiveMember: true,
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: 'Aki Tanaka',
      ownerIsExternal: false,
    })
  })

  test('does not expose requester email fallback to anonymous link viewers', async () => {
    const { context } = setupHtmlShareable({
      shareable: {
        visibility: 'link',
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
      },
      bridgeAttribution: {
        requester_display_name: null,
        requester_verified_email: 'aki@example.org',
      },
    })
    context.set(userContext, null)
    context.set(linkDomainContext, { shareableId: 'html123abc' })
    accessFactsResultMock.mockResolvedValue({
      kind: 'access-granted',
      meta: {
        modifiedTime: '2026-05-24T00:00:00Z',
        name: 'demo.html',
        mimeType: 'text/html',
        ownerEmail: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
      },
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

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
      const { context } = setupHtmlShareable({
        shareable: {
          visibility: 'link',
          owner_kind: 'bot',
          owner_name: 'Publishing bot',
          owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        },
        bridgeAttribution: {
          requester_display_name: requesterDisplayName,
          requester_verified_email: 'aki@example.org',
        },
      })
      context.set(userContext, null)
      context.set(linkDomainContext, { shareableId: 'html123abc' })
      accessFactsResultMock.mockResolvedValue({
        kind: 'access-granted',
        meta: {
          modifiedTime: '2026-05-24T00:00:00Z',
          name: 'demo.html',
          mimeType: 'text/html',
          ownerEmail: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        },
      })

      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request('https://artifactshare.com/a/html123abc'),
        context,
      } as never)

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
    const error = new Error('temporary domain claim failure')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { context } = setupHtmlShareable({
      shareable: {
        owner_kind: 'bot',
        owner_name: 'Publishing bot',
        owner_email: `publishing-bot@${BOT_EMAIL_DOMAIN}`,
        artifact_workspace_hd: 'example.com',
      },
      bridgeAttribution: {
        requester_display_name: 'Aki Tanaka',
        requester_verified_email: 'aki@example.org',
      },
      bridgeRequesterClaimError: error,
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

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
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(error.message)
    consoleError.mockRestore()
  })

  test('keeps the viewer available when bridge attribution cannot be loaded', async () => {
    const error = new Error('temporary bridge attribution failure')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { context } = setupHtmlShareable({
      shareable: { owner_kind: 'bot' },
      bridgeAttributionError: error,
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      bridgeRequesterLabel: null,
    })
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'bridge attribution failed',
        cause: 'Error',
      }),
    )
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(error.message)
    consoleError.mockRestore()
  })

  test('keeps the meta entry visible with a zero count in a multi-member workspace', async () => {
    const { context } = setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    countShareableViewersMock.mockResolvedValue({
      requesterEligible: true,
      viewerCount: 0,
    })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: true,
      viewerListCount: 0,
    })
  })

  test('queries audience eligibility for a viewer from another workspace', async () => {
    setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    const context = new Map()
    context.set(userContext, {
      id: 'u9',
      email: 'guest@outside.example',
      name: 'Guest',
      image: null,
      workspaceId: 'ws2',
      hd: 'outside.example',
      locale: 'en',
    })
    context.set(ctxContext, { waitUntil: vi.fn() })

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(countShareableViewersMock).toHaveBeenCalledWith(expect.anything(), {
      shareableId: 'html123abc',
      requesterUserId: 'u9',
    })
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: false,
      viewerListCount: 0,
    })
  })

  test('degrades viewer-list fields to false/0 when the count query fails', async () => {
    const { context } = setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)
    countShareableViewersMock.mockRejectedValue(new Error('D1 unavailable'))
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact).toMatchObject({
      showViewerListMetaEntry: false,
      viewerListCount: 0,
    })
    consoleError.mockRestore()
  })

  test('preserves the legacy html fallback for stored file artifacts', async () => {
    const shareable = {
      id: 'site123abc',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'data.bin',
      derived_title: null,
      title_override: null,
      description: null,
      visibility: 'private',
      current_version_id: 'v1',
      current_published_at: '2026-05-24T00:00:00.000Z',
      owner_email: 'owner@example.com',
      owner_name: 'Owner',
      owner_image: null,
      owner_created_at: '2026-01-01T00:00:00.000Z',
      r2_key: 'artifacts/site123abc/v1/data.bin',
      entrypoint_path: '/data.bin',
      version_artifact_kind: 'file',
      artifact_kind: 'file',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'versions') return versionsQuery()
      if (table === 'workspaces') return emptyFirstQuery()
      if (table === 'workspace_members') return emptyFirstQuery()
      if (table === 'comment_threads') return emptyRowsQuery()
      if (table === 'comment_messages') return emptyFirstQuery()
      if (table === 'shareable_viewer_recency') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    accessFactsResultMock.mockResolvedValue({
      kind: 'access-granted',
      meta: {
        modifiedTime: '2026-05-24T00:00:00Z',
        name: 'data.bin',
        mimeType: 'application/octet-stream',
        ownerEmail: 'owner@example.com',
      },
    })
    listGrantsMock.mockResolvedValue({ kind: 'ok', grants: [] })
    const context = new Map()
    context.set(userContext, {
      id: 'u1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      workspaceId: 'ws1',
      hd: 'example.com',
      locale: 'en',
    })
    context.set(ctxContext, { waitUntil: vi.fn() })

    const result = await loader({
      params: { id: 'site123abc' },
      request: new Request('https://artifactshare.com/a/site123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    expect(countShareableViewersMock).toHaveBeenCalled()
  })

  test('returns static_site loader data with a signed sandbox URL', async () => {
    const shareable = {
      id: 'abc123def4',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'index.md',
      derived_title: null,
      title_override: null,
      description: null,
      visibility: 'private',
      current_version_id: 'v1',
      owner_email: 'owner@example.com',
      owner_name: 'Owner',
      owner_image: null,
      r2_key: 'ws1/abc123def4/v1/index.md',
      entrypoint_path: '/index.md',
      fallback_to_index: 0,
      version_artifact_kind: 'static_site',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'versions') return versionsQuery()
      if (table === 'version_files') return versionFilesQuery()
      if (table === 'workspaces') return emptyFirstQuery()
      if (table === 'workspace_members') return emptyFirstQuery()
      if (table === 'comment_threads') return emptyRowsQuery()
      if (table === 'comment_messages') return emptyFirstQuery()
      if (table === 'shareable_viewer_recency') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    dbMock.updateTable.mockReturnValue(updateQuery())
    accessFactsResultMock.mockResolvedValue({
      kind: 'ok',
      meta: {
        modifiedTime: '2026-05-24T00:00:00Z',
        name: 'index.md',
        mimeType: 'text/html',
        ownerEmail: 'owner@example.com',
      },
    })
    listGrantsMock.mockResolvedValue({ kind: 'ok', grants: [] })
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)

    const waitUntil = vi.fn()
    const context = new Map()
    context.set(userContext, {
      id: 'u1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      workspaceId: 'ws1',
      hd: 'example.com',
      locale: 'en',
    })
    context.set(ctxContext, { waitUntil })

    const result = await loader({
      params: { id: 'abc123def4' },
      request: new Request('https://artifactshare.com/a/abc123def4'),
      context,
    } as never)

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
    const payload = await verifySandboxTokenDetailed(
      token!,
      'test-secret-with-enough-entropy-for-hmac',
    )
    expect(payload).toMatchObject({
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

    const viewerContext = new Map()
    viewerContext.set(userContext, {
      id: 'u2',
      email: 'viewer@example.com',
      name: 'Viewer',
      image: null,
      workspaceId: 'ws1',
      hd: 'example.com',
      locale: 'en',
    })
    viewerContext.set(ctxContext, { waitUntil: vi.fn() })

    const viewerResult = await loader({
      params: { id: 'abc123def4' },
      request: new Request('https://artifactshare.com/a/abc123def4'),
      context: viewerContext,
    } as never)

    expect(viewerResult.kind).toBe('static_site')
    if (viewerResult.kind !== 'static_site') return
    expect(viewerResult.artifact.canReplaceFile).toBe(false)
  })

  test('allows a non-owner with version-write access to add a browser version', async () => {
    const { context } = setupHtmlShareable()
    context.set(userContext, {
      id: 'external-user',
      email: 'viewer@outside.example',
      emailVerified: true,
      selfUploadEnabled: true,
      name: 'External viewer',
      image: null,
      workspaceId: 'external-workspace',
      hd: 'outside.example',
      msTenantId: null,
      locale: 'en',
      kind: 'human',
    })
    canUpdateShareableVersionMock.mockResolvedValue(true)

    const result = await loader({
      params: { id: 'abc123def4' },
      request: new Request('https://artifactshare.com/a/abc123def4'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.canReplaceFile).toBe(true)
    expect(canUpdateShareableVersionMock).toHaveBeenCalledWith(
      dbMock,
      expect.objectContaining({ id: 'external-user' }),
      'html123abc',
    )
  })

  test('keeps version upload hidden when a writable viewer cannot self-upload', async () => {
    const { context } = setupHtmlShareable()
    context.set(userContext, {
      id: 'email-code-viewer',
      email: 'viewer@outside.example',
      emailVerified: true,
      selfUploadEnabled: false,
      name: 'Email code viewer',
      image: null,
      workspaceId: 'external-workspace',
      hd: null,
      msTenantId: null,
      locale: 'en',
      kind: 'human',
    })
    canUpdateShareableVersionMock.mockResolvedValue(true)

    const result = await loader({
      params: { id: 'abc123def4' },
      request: new Request('https://artifactshare.com/a/abc123def4'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.artifact.canReplaceFile).toBe(false)
    expect(canUpdateShareableVersionMock).not.toHaveBeenCalled()
  })

  test('uses root sandbox URL for static_site index.html entrypoints', async () => {
    const shareable = {
      id: 'site123abc',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'index.html',
      derived_title: null,
      title_override: null,
      description: null,
      visibility: 'private',
      current_version_id: 'v1',
      owner_email: 'owner@example.com',
      owner_name: 'Owner',
      owner_image: null,
      r2_key: 'ws1/site123abc/v1/index.html',
      entrypoint_path: '/index.html',
      fallback_to_index: 1,
      version_artifact_kind: 'static_site',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'versions') return versionsQuery()
      if (table === 'version_files') return versionFilesQuery()
      if (table === 'workspaces') return emptyFirstQuery()
      if (table === 'workspace_members') return emptyFirstQuery()
      if (table === 'comment_threads') return emptyRowsQuery()
      if (table === 'comment_messages') return emptyFirstQuery()
      if (table === 'shareable_viewer_recency') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    dbMock.updateTable.mockReturnValue(updateQuery())
    accessFactsResultMock.mockResolvedValue({
      kind: 'ok',
      meta: {
        modifiedTime: '2026-05-24T00:00:00Z',
        name: 'index.html',
        mimeType: 'text/html',
        ownerEmail: 'owner@example.com',
      },
    })
    listGrantsMock.mockResolvedValue({ kind: 'ok', grants: [] })
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)

    const context = new Map()
    context.set(userContext, {
      id: 'u1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      workspaceId: 'ws1',
      hd: 'example.com',
      locale: 'en',
    })
    context.set(ctxContext, { waitUntil: vi.fn() })

    const result = await loader({
      params: { id: 'site123abc' },
      request: new Request('https://artifactshare.com/a/site123abc'),
      context,
    } as never)

    expect(result.kind).toBe('static_site')
    if (result.kind !== 'static_site') return
    expect(result.sandboxUrl).toMatch(
      /^https:\/\/a-site123abc--v-7631\.artifactshareusercontent\.com\/\?__as_token=/,
    )
    expect(result.bundlePaths).toEqual(['/index.md', '/other.md'])
    expect(result.fallbackToIndex).toBe(true)
    const token = new URL(result.sandboxUrl).searchParams.get('__as_token')
    expect(token).toBeTruthy()
    const payload = await verifySandboxTokenDetailed(
      token!,
      'test-secret-with-enough-entropy-for-hmac',
    )
    expect(payload).toMatchObject({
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
    const { context, waitUntil } = setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.sandboxUrl).toMatch(
      /^https:\/\/a-html123abc--v-7631\.artifactshareusercontent\.com\/demo\.html\?__as_token=/,
    )
    const token = new URL(result.sandboxUrl).searchParams.get('__as_token')
    expect(token).toBeTruthy()
    const payload = await verifySandboxTokenDetailed(
      token!,
      'test-secret-with-enough-entropy-for-hmac',
    )
    expect(payload).toMatchObject({
      ok: true,
      payload: {
        uid: 'u1',
        wid: 'ws1',
        aid: 'html123abc',
        vid: 'v1',
        fid: 'artifacts/html123abc/v1/index.html',
        t: 'html',
      },
    })
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  test('does not record a view for prefetch requests', async () => {
    const { context, waitUntil } = setupHtmlShareable()

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc.data', {
        headers: { 'Sec-Purpose': 'prefetch' },
      }),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    expect(waitUntil).not.toHaveBeenCalled()
    expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
    expect(dbMock.updateTable).not.toHaveBeenCalled()
  })

  test('records a view for non-prefetch data requests', async () => {
    const { context, waitUntil } = setupHtmlShareable()
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)

    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc.data'),
      context,
    } as never)

    expect(result.kind).toBe('ok')
    expect(waitUntil).toHaveBeenCalledTimes(1)
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
    expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledTimes(1)
    expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'html123abc',
      { kind: 'user', id: 'u1' },
      expect.objectContaining({
        versionSeenThroughAt: '2026-05-24T00:00:00.000Z',
      }),
      expect.anything(),
    )
  })

  test('returns old-boundary entry IDs before persisting recency, then removes them on revisit', async () => {
    const fixture = createViewerRevisitFixture('html123abc')
    const realLoad = viewerRevisitService.loadViewerRevisitContext
    const { recordViewerRecency } = await vi.importActual<
      typeof import('~/services/viewer/views.server')
    >('~/services/viewer/views.server')
    const { context } = setupHtmlShareable()
    fixture.sqlite.exec(`
      INSERT INTO comment_threads (id, shareable_id, status, created_by_id, created_at, updated_at)
        VALUES ('thread-1', 'html123abc', 'open', 'u2', '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
      INSERT INTO comment_messages (id, thread_id, body, created_by_id, created_at, updated_at)
        VALUES ('message-1', 'thread-1', 'A new reaction', 'u2', '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
    `)
    let entrySnapshot: ViewerRevisitContext | null = null
    const loadSpy = vi
      .spyOn(viewerRevisitService, 'loadViewerRevisitContext')
      .mockImplementation(async (_db, input) => {
        entrySnapshot = await realLoad(fixture.db, input)
        return entrySnapshot
      })
    const originalSelect = dbMock.selectFrom.getMockImplementation()!
    dbMock.selectFrom.mockImplementation((table: string) =>
      table === 'comment_messages'
        ? fixture.db.selectFrom('comment_messages')
        : originalSelect(table),
    )
    const pairs = [{ messageId: 'message-1', threadId: 'thread-1' }]
    recordViewerRecencyMock.mockImplementation(
      async (_db, id, userId, options) => {
        expect(loadSpy).toHaveBeenCalled()
        if (recordViewerRecencyMock.mock.calls.length === 1)
          expect(entrySnapshot?.newCommentMessages).toEqual(pairs)
        await recordViewerRecency(fixture.db, id, userId, options)
      },
    )
    try {
      const request = () =>
        loader({
          params: { id: 'html123abc' },
          request: new Request('https://artifactshare.com/a/html123abc.data'),
          context,
        } as never)
      const first = await request()
      expect(first).toMatchObject({
        kind: 'ok',
        artifact: {
          revisitContext: { commentCount: 1, newCommentMessages: pairs },
        },
      })
      expect(
        (
          await fixture.db
            .selectFrom('shareable_viewer_recency')
            .select('comment_seen_through_at')
            .executeTakeFirstOrThrow()
        ).comment_seen_through_at,
      ).toBe('2026-01-03T00:00:00.000Z')
      expect(await request()).toMatchObject({
        kind: 'ok',
        artifact: { revisitContext: null },
      })
      expect(first).toMatchObject({
        artifact: { revisitContext: { newCommentMessages: pairs } },
      })
    } finally {
      loadSpy.mockRestore()
      await fixture.db.destroy()
    }
  })

  test('waits only for recency persistence and keeps view work in waitUntil', async () => {
    const { context, waitUntil } = setupHtmlShareable()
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
    let loaderSettled = false
    const loading = loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc.data'),
      context,
    } as never).then((result) => {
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
    const { context, waitUntil } = setupHtmlShareable()
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    recordViewerRecencyMock.mockRejectedValue(
      new Error('recency persistence failed'),
    )
    recordViewAndNotifyViewCountMock.mockResolvedValue(undefined)

    await expect(
      loader({
        params: { id: 'html123abc' },
        request: new Request('https://artifactshare.com/a/html123abc.data'),
        context,
      } as never),
    ).resolves.toMatchObject({ kind: 'ok' })
    expect(waitUntil).toHaveBeenCalledOnce()
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'view_recency_write_failed',
        shareable_id: 'html123abc',
      }),
    )
    consoleError.mockRestore()
  })

  test('does not leave a rejected follow-up when deferred view work fails', async () => {
    const { context, waitUntil } = setupHtmlShareable()
    let rejectDeferred: ((reason: Error) => void) | undefined
    const deferred = new Promise<void>((_resolve, reject) => {
      rejectDeferred = reject
    })
    recordViewAndNotifyViewCountMock.mockResolvedValue({
      counted: true,
      deferred,
    })

    const loading = loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc.data'),
      context,
    } as never)
    await expect(loading).resolves.toMatchObject({ kind: 'ok' })
    rejectDeferred?.(new Error('deferred view work failed'))
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toEqual([undefined])
  })

  test.each([
    { plan: 'plus', eventCount: null, linkCount: null, lowTrust: false },
    {
      plan: 'plus',
      eventCount: null,
      linkCount: null,
      lowTrust: false,
      staticSite: true,
    },
    { plan: 'free', eventCount: 1, linkCount: 4, lowTrust: true },
    { plan: 'free', eventCount: 5, linkCount: 1, lowTrust: false },
  ])(
    'keeps the explicit current version available to anonymous $plan link viewers',
    async ({ plan, eventCount, linkCount, lowTrust, staticSite = false }) => {
      const shareable = {
        id: 'link123abc',
        workspace_id: 'ws1',
        owner_user_id: 'u1',
        name: 'demo.html',
        derived_title: null,
        title_override: null,
        description: null,
        visibility: 'link',
        view_count: 4,
        current_version_id: 'v1',
        current_published_at: '2026-06-02T10:30:00.000Z',
        owner_email: 'owner@example.com',
        owner_name: 'Owner',
        owner_image: null,
        owner_created_at: '2026-01-01T00:00:00.000Z',
        r2_key: 'artifacts/link123abc/v1/index.html',
        entrypoint_path: '/demo.html',
        fallback_to_index: 0,
        version_artifact_kind: staticSite ? 'static_site' : 'html_page',
        artifact_kind: staticSite ? 'static_site' : 'html_page',
        container_id: null,
        return_project_kind: null,
        return_project_base_visibility: null,
        return_project_id: null,
        return_project_name: null,
        artifact_workspace_hd: null,
        artifact_workspace_plan: plan,
        container_creator_email: null,
      }
      let shareableQueryCount = 0
      let boundedCountQuery = 0
      dbMock.selectFrom.mockImplementation((table: unknown) => {
        if (typeof table !== 'string') {
          const count = boundedCountQuery++ === 0 ? eventCount : linkCount
          return shareableQuery({ count })
        }
        if (table === 'version_files') return versionFilesQuery()
        if (table === 'events') return chain({})
        if (table === 'shareables') {
          shareableQueryCount += 1
          return shareableQuery(shareableQueryCount === 1 ? shareable : null)
        }
        throw new Error(`unexpected table ${table}`)
      })
      accessFactsResultMock.mockResolvedValue({
        kind: 'access-granted',
        meta: {
          modifiedTime: '2026-05-24T00:00:00Z',
          name: 'demo.html',
          mimeType: 'text/html',
          ownerEmail: 'owner@example.com',
        },
      })
      recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })

      const waitUntil = vi.fn()
      const context = new Map()
      context.set(userContext, null)
      context.set(linkDomainContext, { shareableId: 'link123abc' })
      context.set(ctxContext, { waitUntil })

      const result = await loader({
        params: { id: 'link123abc' },
        request: new Request(
          'https://artifactshare.com/a/link123abc?version=v1',
        ),
        context,
      } as never)

      expect(result.kind).toBe(staticSite ? 'static_site' : 'ok')
      if (result.kind !== 'ok' && result.kind !== 'static_site') return
      expect(result.artifact.entrypointPath).toBe('/demo.html')
      expect(result.linkSafety).toEqual({ lowTrust })
      expect(shareableQueryCount).toBe(plan === 'free' ? 2 : 1)
      expect(boundedCountQuery).toBe(plan === 'free' ? 2 : 0)
      expect(waitUntil).toHaveBeenCalledTimes(1)
      expect(recordViewAndNotifyViewCountMock).toHaveBeenCalledWith(
        dbMock,
        {},
        'link123abc',
        { kind: 'anon', id: 'anon-1', fallbackId: 'fallback-1' },
        { hmacSecret: 'test-secret-with-enough-entropy-for-hmac' },
        commentLiveMock,
      )
    },
  )

  test('logs and contains view recording failure from waitUntil', async () => {
    const shareable = {
      id: 'link123abc',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'demo.html',
      visibility: 'link',
      view_count: 0,
      current_version_id: 'v1',
      r2_key: 'artifacts/link123abc/v1/index.html',
      entrypoint_path: '/demo.html',
      fallback_to_index: 0,
      version_artifact_kind: 'html_page',
      artifact_kind: 'html_page',
      artifact_workspace_plan: 'plus',
      updated_at: '2026-09-06T00:00:00.000Z',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'version_retention_tombstones') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    accessFactsResultMock.mockResolvedValue({
      kind: 'access-granted',
      meta: {
        modifiedTime: null,
        name: 'demo.html',
        mimeType: 'text/html',
        ownerEmail: null,
      },
    })
    recordViewAndNotifyViewCountMock.mockRejectedValue(
      new Error('view recording failed'),
    )
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const waitUntil = vi.fn()
    const context = new Map()
    context.set(userContext, null)
    context.set(linkDomainContext, { shareableId: 'link123abc' })
    context.set(ctxContext, { waitUntil })

    await loader({
      params: { id: 'link123abc' },
      request: new Request('https://link123abc.artifactshare.link/'),
      context,
    } as never)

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
    const shareable = {
      id: 'link123abc',
      workspace_id: 'ws1',
      owner_user_id: 'u1',
      name: 'demo.html',
      visibility: 'link',
      view_count: 0,
      current_version_id: 'v1',
      r2_key: 'artifacts/link123abc/v1/index.html',
      entrypoint_path: '/demo.html',
      fallback_to_index: 0,
      version_artifact_kind: 'html_page',
      artifact_kind: 'html_page',
      artifact_workspace_plan: 'plus',
      updated_at: '2026-09-06T00:00:00.000Z',
    }
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables') return shareableQuery(shareable)
      if (table === 'version_retention_tombstones') return emptyFirstQuery()
      throw new Error(`unexpected table ${table}`)
    })
    accessFactsResultMock.mockResolvedValue({
      kind: 'access-granted',
      meta: {
        modifiedTime: null,
        name: 'demo.html',
        mimeType: 'text/html',
        ownerEmail: null,
      },
    })
    recordViewAndNotifyViewCountMock.mockResolvedValue({ counted: true })
    recordAnonymousViewSignalAndMaybeJudgeMock.mockRejectedValue(
      new Error('signal recording failed'),
    )
    const waitUntil = vi.fn()
    const context = new Map()
    context.set(userContext, null)
    context.set(linkDomainContext, { shareableId: 'link123abc' })
    context.set(ctxContext, { waitUntil })

    await loader({
      params: { id: 'link123abc' },
      request: new Request('https://link123abc.artifactshare.link/'),
      context,
    } as never)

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
        canonicalUrl: 'https://artifactshare.com/a/html123abc',
        artifact: {
          id: 'html123abc',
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
      'https://artifactshare.com/a/html123abc',
    )
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <AgentHelpContent cliCommand={command} interactive />
      </TooltipProvider>,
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
      buildPreauthCliOpenCommand('https://artifactshare.com/a/html123abc'),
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
        canonicalUrl: 'https://artifactshare.com/a/html123abc',
        sandboxUrl:
          'https://a-html123abc--v-7631.artifactshareusercontent.com/demo.html',
        renderType: 'html',
        user: null,
        artifact: {
          id: 'html123abc',
          storageKey: 'artifacts/html123abc/v1/index.html',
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

function shareableQuery(row: unknown) {
  return chain({
    executeTakeFirst: vi.fn().mockResolvedValue(row),
  })
}

function versionsQuery() {
  return chain({
    executeTakeFirst: vi.fn().mockResolvedValue({ count: 1 }),
    execute: vi.fn().mockResolvedValue([
      {
        id: 'v1',
        createdAt: '2026-05-24T00:00:00Z',
        sizeBytes: 128,
      },
    ]),
  })
}

function emptyFirstQuery() {
  return chain({
    executeTakeFirst: vi.fn().mockResolvedValue(undefined),
  })
}

function emptyRowsQuery() {
  return chain({
    execute: vi.fn().mockResolvedValue([]),
  })
}

function versionFilesQuery() {
  return chain({
    execute: vi
      .fn()
      .mockResolvedValue([{ path: '/index.md' }, { path: '/other.md' }]),
  })
}

function setupHtmlShareable(options?: {
  shareable?: Record<string, unknown>
  bridgeAttribution?: {
    requester_display_name: string | null
    requester_verified_email: string
  }
  bridgeAttributionError?: Error
  bridgeRequesterClaimWorkspaceId?: string
  bridgeRequesterClaimError?: Error
  bridgeRequesterIsActiveMember?: boolean
}) {
  const shareable = {
    id: 'html123abc',
    workspace_id: 'ws1',
    owner_user_id: 'u1',
    name: 'demo.html',
    derived_title: null,
    title_override: null,
    description: null,
    visibility: 'private',
    current_version_id: 'v1',
    current_published_at: '2026-05-24T00:00:00.000Z',
    owner_email: 'owner@example.com',
    owner_name: 'Owner',
    owner_image: null,
    owner_kind: 'human',
    owner_created_at: '2026-01-01T00:00:00.000Z',
    artifact_workspace_plan: 'plus',
    r2_key: 'artifacts/html123abc/v1/index.html',
    entrypoint_path: '/demo.html',
    version_artifact_kind: 'html_page',
    ...options?.shareable,
  }
  dbMock.selectFrom.mockImplementation((table: string) => {
    if (table === 'shareables') return shareableQuery(shareable)
    if (table === 'versions') return versionsQuery()
    if (table === 'workspaces') return emptyFirstQuery()
    if (table === 'workspace_members') return emptyFirstQuery()
    if (table === 'comment_threads') return emptyRowsQuery()
    if (table === 'comment_messages') return emptyFirstQuery()
    if (table === 'shareable_viewer_recency') return emptyFirstQuery()
    if (table === 'events') {
      return chain({
        executeTakeFirst: vi.fn().mockResolvedValue({ count: 0 }),
      })
    }
    if (table === 'workspace_domain_claims') {
      const executeTakeFirst = options?.bridgeRequesterClaimError
        ? vi.fn().mockRejectedValue(options.bridgeRequesterClaimError)
        : vi
            .fn()
            .mockResolvedValue(
              options?.bridgeRequesterClaimWorkspaceId
                ? { workspace_id: options.bridgeRequesterClaimWorkspaceId }
                : undefined,
            )
      return chain({
        executeTakeFirst,
      })
    }
    if (table === 'users') {
      return chain({
        executeTakeFirst: vi
          .fn()
          .mockResolvedValue(
            options?.bridgeRequesterIsActiveMember
              ? { id: 'requester-user' }
              : undefined,
          ),
      })
    }
    if (table === 'bridge_operations') {
      return chain({
        executeTakeFirst: options?.bridgeAttributionError
          ? vi.fn().mockRejectedValue(options.bridgeAttributionError)
          : vi.fn().mockResolvedValue(options?.bridgeAttribution),
      })
    }
    throw new Error(`unexpected table ${table}`)
  })
  dbMock.updateTable.mockReturnValue(updateQuery())
  accessFactsResultMock.mockResolvedValue({
    kind: 'ok',
    meta: {
      modifiedTime: '2026-05-24T00:00:00Z',
      name: 'demo.html',
      mimeType: 'text/html',
      ownerEmail: 'owner@example.com',
    },
  })
  listGrantsMock.mockResolvedValue({ kind: 'ok', grants: [] })

  const waitUntil = vi.fn()
  const context = new Map()
  context.set(userContext, {
    id: 'u1',
    email: 'owner@example.com',
    name: 'Owner',
    image: null,
    workspaceId: 'ws1',
    hd: 'example.com',
    locale: 'en',
  })
  context.set(ctxContext, { waitUntil })
  return { context, waitUntil }
}

function updateQuery() {
  return chain({
    execute: vi.fn().mockResolvedValue(undefined),
  })
}

function chain<T extends Record<string, unknown>>(terminal: T): T {
  const target: Record<string, unknown> = { ...terminal }
  for (const method of [
    'innerJoin',
    'leftJoin',
    'select',
    'where',
    'groupBy',
    'orderBy',
    'limit',
    'as',
    'set',
  ]) {
    target[method] = vi.fn(() => target)
  }
  return target as T
}

describe('retention removal access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isWorkspaceAccessRevokedMock.mockResolvedValue(false)
  })
  test.each([false])(
    'removed versions return 410 without content or tracking (anonymous: %s)',
    async (anonymous) => {
      const { context } = setupHtmlShareable()
      if (anonymous) context.set(userContext, null)
      dbMock.selectFrom.mockImplementation((table: string) => {
        if (table === 'shareables')
          return shareableQuery({
            id: 'html123abc',
            visibility: 'link',
            workspace_id: 'ws1',
            owner_user_id: 'u1',
            current_version_id: 'v2',
            r2_key: 'key2',
          })
        if (table === 'version_retention_tombstones')
          return chain({ executeTakeFirst: async () => ({ version_id: 'v1' }) })
        return emptyFirstQuery()
      })
      const result = await loader({
        params: { id: 'html123abc' },
        request: new Request(
          'https://artifactshare.com/a/html123abc?version=v1',
        ),
        context,
      } as never)
      expect(result).toMatchObject({
        data: {
          kind: 'version-removed',
          latestUrl: anonymous
            ? 'https://html123abc.artifactshare.link/'
            : '/a/html123abc',
        },
        init: {
          status: 410,
          headers: { 'Cache-Control': 'private, no-store' },
        },
      })
      expect(JSON.stringify(result)).not.toContain('sandboxUrl')
      expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
      expect(anonymousViewIdentifierMock).not.toHaveBeenCalled()
    },
  )
})

describe('removed-version nondisclosure', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isWorkspaceAccessRevokedMock.mockResolvedValue(false)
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
    const { context } = setupHtmlShareable()
    const anonymous = ['preauth', 'expired', 'suspended'].includes(state)
    if (anonymous) context.set(userContext, null)
    const row = {
      id: 'html123abc',
      workspace_id: 'ws1',
      owner_user_id: state === 'denied' ? 'u2' : 'u1',
      visibility:
        state === 'expired' || state === 'suspended' ? 'link' : 'private',
      current_version_id: 'v2',
      r2_key: state === 'missing-source' ? null : 'key2',
    }
    accessFactsResultMock.mockResolvedValue({
      kind: state === 'suspended' ? 'link-suspended' : 'access-denied',
      workspaceAccessRevoked: state === 'revoked',
    })
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables')
        return shareableQuery(state === 'missing-file' ? null : row)
      if (table === 'version_retention_tombstones')
        throw new Error('unauthorized removal lookup')
      return emptyFirstQuery()
    })
    const result = await loader({
      params: { id: 'html123abc' },
      context,
      request: new Request('https://artifactshare.com/a/html123abc?version=v1'),
    } as never).catch((error) => error)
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
    expect(dbMock.selectFrom).not.toHaveBeenCalledWith(
      'version_retention_tombstones',
    )
    expect(recordViewAndNotifyViewCountMock).not.toHaveBeenCalled()
  })

  test('a missing version lookup is scoped to both file and version, and unknown IDs stay 404', async () => {
    const { context } = setupHtmlShareable()
    const tombstones = chain({
      executeTakeFirst: vi.fn().mockResolvedValue(undefined),
    })
    dbMock.selectFrom.mockImplementation((table: string) => {
      if (table === 'shareables')
        return shareableQuery({
          id: 'html123abc',
          workspace_id: 'ws1',
          owner_user_id: 'u1',
          visibility: 'private',
          current_version_id: 'v2',
          r2_key: 'key2',
        })
      if (table === 'version_retention_tombstones') return tombstones
      return emptyFirstQuery()
    })
    await expect(
      loader({
        params: { id: 'html123abc' },
        context,
        request: new Request(
          'https://artifactshare.com/a/html123abc?version=v1',
        ),
      } as never),
    ).rejects.toMatchObject({ status: 404 })
    const where = (tombstones as unknown as { where: ReturnType<typeof vi.fn> })
      .where
    expect(where).toHaveBeenCalledWith('shareable_id', '=', 'html123abc')
    expect(where).toHaveBeenCalledWith('version_id', '=', 'v1')
  })
})

test('retention committing during history loading still returns the removal explanation', async () => {
  vi.clearAllMocks()
  const { context } = setupHtmlShareable()
  const version = chain({
    executeTakeFirst: vi
      .fn()
      .mockResolvedValueOnce({
        id: 'v1',
        artifact_kind: 'html_page',
        entrypoint_path: '/index.html',
        r2_key: 'key1',
        published_at: '2026-09-01',
      })
      .mockResolvedValue(undefined),
    execute: vi.fn().mockResolvedValue([]),
  })
  dbMock.selectFrom.mockImplementation((table: string) => {
    if (table === 'shareables')
      return shareableQuery({
        id: 'html123abc',
        workspace_id: 'ws1',
        owner_user_id: 'u1',
        visibility: 'private',
        current_version_id: 'v2',
        r2_key: 'key2',
      })
    if (table === 'versions') return version
    if (table === 'version_retention_tombstones')
      return chain({
        executeTakeFirst: vi.fn().mockResolvedValue({ version_id: 'v1' }),
      })
    return emptyFirstQuery()
  })
  const result = await loader({
    params: { id: 'html123abc' },
    context,
    request: new Request('https://artifactshare.com/a/html123abc?version=v1'),
  } as never)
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
    isWorkspaceAccessRevokedMock.mockResolvedValue(false)
    const { context } = setupHtmlShareable({
      shareable: {
        retain_versions: 2,
        created_by_publisher_client_id: created,
        assigned_publisher_client_id: assigned,
      },
    })
    const result = await loader({
      params: { id: 'html123abc' },
      request: new Request('https://artifactshare.com/a/html123abc'),
      context,
    } as never)
    expect(result).toMatchObject({
      kind: 'ok',
      artifact: { publisherManaged: managed, retainVersions: 2 },
    })
    expect(dbMock.selectFrom.mock.results[0].value.select).toHaveBeenCalledWith(
      expect.arrayContaining([
        'shareables.created_by_publisher_client_id',
        'shareables.assigned_publisher_client_id',
      ]),
    )
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('client1')
    expect(serialized).not.toContain('client2')
  },
)

test('anonymous removed and unknown versions have the same app-to-link redirect', async () => {
  const { context } = setupHtmlShareable()
  context.set(userContext, null)
  dbMock.selectFrom.mockImplementation((table: string) => {
    if (table === 'shareables')
      return shareableQuery({
        id: 'html123abc',
        visibility: 'link',
        workspace_id: 'ws1',
        owner_user_id: 'u1',
        current_version_id: 'v2',
        r2_key: 'key2',
      })
    if (table === 'version_retention_tombstones')
      return chain({
        executeTakeFirst: async () => ({ version_id: 'removed' }),
      })
    return emptyFirstQuery()
  })
  for (const version of ['removed', 'unknown']) {
    await expect(
      loader({
        params: { id: 'html123abc' },
        request: new Request(
          `https://artifactshare.com/a/html123abc?version=${version}`,
        ),
        context,
      } as never),
    ).rejects.toMatchObject({ status: 301, headers: expect.any(Headers) })
  }
  expect(dbMock.selectFrom).not.toHaveBeenCalledWith(
    'version_retention_tombstones',
  )
})

test.each(['html_page', 'markdown_page', 'static_site', 'unknown'] as const)(
  'allowed %s responses withhold management fields from shared readers',
  async (kind) => {
    isWorkspaceAccessRevokedMock.mockResolvedValue(false)
    const classify = vi.spyOn(artifactTypes, 'detectArtifactType')
    if (kind === 'unknown') classify.mockReturnValue(null)
    try {
      for (const owner of [true, false]) {
        const { context } = setupHtmlShareable({
          shareable: {
            version_artifact_kind: kind,
            artifact_kind: kind,
            owner_user_id: owner ? 'u1' : 'u2',
            retain_versions: 1,
            assigned_publisher_client_id: 'client1',
          },
        })
        const select = dbMock.selectFrom.getMockImplementation()!
        dbMock.selectFrom.mockImplementation((table: string) =>
          table === 'version_files' ? versionFilesQuery() : select(table),
        )
        const result = await loader({
          params: { id: 'html123abc' },
          request: new Request('https://artifactshare.com/a/html123abc'),
          context,
        } as never)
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
        expect(result.artifact.canChangeRetention).toBe(owner)
        if (owner) {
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
