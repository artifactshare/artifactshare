import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { data } from 'react-router'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { linkDomainContext, userContext } from '~/middleware/context'
import type { SessionUser } from '~/lib/user'
import { TooltipProvider } from '~/components/ui/tooltip'
import { t as translate } from '~/lib/i18n'
import type { DB } from '~/types/db'

const dbHolder = vi.hoisted(() => ({ db: null as unknown }))
const layoutContext = vi.hoisted(() => ({
  signedIn: true as boolean,
  query: '',
}))
vi.mock('~/services/db.server', () => ({ createDb: () => dbHolder.db }))
vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
    useLocation: () => ({ state: null, pathname: '/', search: '', hash: '' }),
    useFetcher: () => ({ formData: undefined, submit: () => {} }),
    useSearchParams: () => [new URLSearchParams(layoutContext.query)],
    useRouteLoaderData: () => ({ maintenance: false }),
    useRevalidator: () => ({ state: 'idle', revalidate: async () => {} }),
    useOutletContext: () =>
      layoutContext.signedIn
        ? {
            signedIn: true,
            workspaceId: 'ws-a',
            workspaceName: 'example.com',
            user: {
              id: 'u-owner',
              email: 'owner@example.com',
              name: 'Owner',
              image: null,
            },
            defaultVisibility: 'workspace',
            workspaceHd: 'example.com',
            availableVisibilities: ['private', 'workspace'],
            selfUploadEnabled: true,
            openUploadDialog: () => {},
          }
        : { signedIn: false },
  }
})
vi.mock('~/hooks/use-hydrated', () => ({ useHydrated: () => false }))
import Home, { loader, meta } from '../_public/($locale)/_home/index'
import * as viewerRoute from '../a.$id/+loader.server'

const TS = '2026-06-14T00:00:00.000Z'

function sessionUser(over: Partial<SessionUser> & Pick<SessionUser, 'id'>) {
  return {
    email: `${over.id}@example.com`,
    name: over.id,
    image: null,
    workspaceId: 'ws-a',
    hd: 'example.com',
    locale: null,
    ...over,
  } as SessionUser
}

async function loadHome(
  viewer: SessionUser | null,
  path = '/',
  headers: HeadersInit = {},
) {
  const context = new Map()
  context.set(userContext, viewer)
  return await loader({
    request: new Request(`https://artifactshare.com${path}`, { headers }),
    context,
    params: path === '/ja' ? { locale: 'ja' } : {},
  } as never)
}

describe('/ home loader', () => {
  let db: Kysely<DB>
  beforeEach(async () => {
    ;({ db } = createMigratedInMemoryDb())
    dbHolder.db = db
    await seed(db)
  })
  afterEach(async () => {
    await db.destroy()
  })

  test('returns the current home payload', async () => {
    const result = await loadHome(sessionUser({ id: 'u-owner' }))
    expect(result.signedIn).toBe(true)
    if (!result.signedIn) return
    expect(result.rail?.files.length).toBeLessThanOrEqual(5)
    expect(result.unopened?.files.map((file) => file.id)).toEqual([
      's-owner-private',
      's-owner-project',
      's-owner-workspace',
    ])
    expect(result.unopened?.total).toBe(3)
    expect(result.recent?.rows).toBeDefined()
  })

  test('computes the AI entry for a user in the experiment', async () => {
    const result = await loadHome(sessionUser({ id: 'u-owner' }))
    expect(result.signedIn && result.aiEntry).toEqual({ kind: 'connect' })
  })

  test('renders Home as today when the AI entry query fails', async () => {
    dbHolder.db = db.withPlugin({
      transformQuery({ node }) {
        if (JSON.stringify(node).includes('oauthConsent'))
          throw new Error('AI entry query failed')
        return node
      },
      async transformResult({ result }) {
        return result
      },
    })
    const result = await loadHome(sessionUser({ id: 'u-owner' }))
    expect(result.signedIn && result.aiEntry).toEqual({ kind: 'holdout' })
    expect(result.signedIn && result.rail?.errors.files).toBe(false)
  })

  test.each(['count', 'list'])(
    'isolates an unopened %s query failure',
    async (failure) => {
      dbHolder.db = db.withPlugin({
        transformQuery({ node }) {
          const query = JSON.stringify(node)
          if (
            query.includes('unopened_recency') &&
            query.includes('"name":"total"') === (failure === 'count')
          ) {
            throw new Error('Unopened query failed')
          }
          return node
        },
        async transformResult({ result }) {
          return result
        },
      })
      const result = await loadHome(sessionUser({ id: 'u-owner' }))
      expect(result.signedIn).toBe(true)
      if (!result.signedIn) return
      expect(result.unopened).toEqual({ files: [], total: 0, error: true })
      expect(result.rail?.errors.files).toBe(false)
      expect(result.recent?.rows).toBeDefined()
    },
  )

  test.each([
    ['/ja', 'en', {}, 'ja'],
    ['/', 'en', { 'accept-language': 'ja' }, 'en'],
    ['/', 'ja', {}, 'ja'],
    ['/', null, { 'accept-language': 'ja' }, 'ja'],
    ['/', null, { cookie: '__as_locale=ja' }, 'ja'],
  ] as const)(
    'restricted fallback follows page locale at %s with user locale %s and headers %j',
    async (path, locale, headers, expectedLocale) => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'private' })
        .where('id', '=', 's-other-workspace')
        .execute()
      await db
        .insertInto('shareable_viewer_recency')
        .values({
          shareable_id: 's-other-workspace',
          viewer_user_id: 'u-owner',
          first_viewed_at: TS,
          last_viewed_at: TS,
          version_seen_through_at: TS,
          comment_seen_through_at: TS,
        })
        .execute()
      const result = await loadHome(
        sessionUser({ id: 'u-owner', locale }),
        path,
        headers,
      )
      expect(result.signedIn).toBe(true)
      if (!result.signedIn) return
      expect(result.recent?.rows).toEqual([
        expect.objectContaining({
          kind: 'restricted',
          shareableId: 's-other-workspace',
          title: translate(expectedLocale, 'recent.unavailableTitle'),
        }),
      ])
    },
  )

  test('loads the link-host root through the existing viewer', async () => {
    const context = new Map()
    context.set(linkDomainContext, { shareableId: 'abc123def4' })
    context.set(userContext, null)
    const request = new Request('https://example.test/?panel=comments')
    const viewerData = {
      kind: 'unavailable' as const,
      user: null,
      appOrigin: 'https://example.test',
    }
    const viewerLoader = vi
      .spyOn(viewerRoute, 'loader')
      .mockResolvedValue(viewerData)
    try {
      const result = await loader({ request, context, params: {} } as never)
      expect(viewerLoader).toHaveBeenCalledWith({
        request,
        context,
        params: { id: 'abc123def4' },
      })
      expect(result).toEqual({
        signedIn: false,
        locale: 'en',
        linkViewer: viewerData,
      })
      expect(meta({ loaderData: result })).toContainEqual({
        name: 'robots',
        content: 'noindex, nofollow',
      })
    } finally {
      viewerLoader.mockRestore()
    }
  })

  test('preserves viewer response headers on the link-host root', async () => {
    const context = new Map()
    context.set(linkDomainContext, { shareableId: 'abc123def4' })
    context.set(userContext, null)
    const request = new Request('https://example.test/')
    const viewerData = {
      kind: 'unavailable' as const,
      user: null,
      appOrigin: 'https://example.test',
    }
    const viewerLoader = vi.spyOn(viewerRoute, 'loader').mockResolvedValue(
      data(viewerData, {
        headers: { 'Set-Cookie': '__as_viewer=token; Path=/' },
      }) as never,
    )
    try {
      const result = (await loader({
        request,
        context,
        params: {},
      } as never)) as never as {
        data: { signedIn: false; locale: 'en'; linkViewer: typeof viewerData }
        init: ResponseInit | null
      }
      expect(result.data).toEqual({
        signedIn: false,
        locale: 'en',
        linkViewer: viewerData,
      })
      expect(new Headers(result.init?.headers).get('Set-Cookie')).toBe(
        '__as_viewer=token; Path=/',
      )
    } finally {
      viewerLoader.mockRestore()
    }
  })

  test('unsigned users get signedIn false', async () => {
    const result = await loadHome(null)
    expect(result).toEqual({ signedIn: false, locale: 'en' })
  })
})

describe('/ home page', () => {
  beforeEach(() => {
    layoutContext.signedIn = true
  })

  test.each([
    ['en', 'Home · Artifact Share'],
    ['ja', 'ホーム · Artifact Share'],
  ] as const)(
    'a signed-in %s Home names itself in the title',
    (locale, title) => {
      expect(meta({ loaderData: { signedIn: true, locale } } as never)).toEqual(
        [{ title }],
      )
    },
  )

  test.each([
    ['en', 'https://artifactshare.com/'],
    ['ja', 'https://artifactshare.com/ja'],
  ] as const)(
    'landing metadata is self-canonical for %s',
    (locale, canonical) => {
      const metadata = meta({
        loaderData: { signedIn: false, locale },
      } as never)
      expect(metadata).toContainEqual({
        tagName: 'link',
        rel: 'canonical',
        href: canonical,
      })
      expect(metadata).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'en',
        href: 'https://artifactshare.com/',
      })
      expect(metadata).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'ja',
        href: 'https://artifactshare.com/ja',
      })
      expect(metadata).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'x-default',
        href: 'https://artifactshare.com/',
      })
      expect(metadata).toContainEqual({
        property: 'og:url',
        content: canonical,
      })
    },
  )

  test('loader resolves the English and Japanese home locales', async () => {
    const context = new Map()
    context.set(linkDomainContext, null)
    context.set(userContext, null)
    expect(await loader({ params: {}, context } as never)).toEqual({
      signedIn: false,
      locale: 'en',
    })
    expect(
      await loader({ params: { locale: 'ja' }, context } as never),
    ).toEqual({
      signedIn: false,
      locale: 'ja',
    })
  })

  test.each(['', '?next=/projects/example', '?next=/a/example'])(
    'anonymous Landing with query %j renders its heading without the signed-in hydration marker',
    (query) => {
      layoutContext.signedIn = false
      layoutContext.query = query
      try {
        const html = renderToStaticMarkup(
          <TooltipProvider>
            {createElement(Home, {
              loaderData: { signedIn: false, locale: 'en' },
            } as never)}
          </TooltipProvider>,
        )
        expect(html).toMatch(/<main[^>]*>[\s\S]*<h1[ >]/)
        expect(html).not.toContain('data-recent-hydrated')
      } finally {
        layoutContext.signedIn = true
        layoutContext.query = ''
      }
    },
  )

  test('renders the rail destinations without global activity links', () => {
    const html = renderToStaticMarkup(
      createElement(Home, {
        loaderData: {
          signedIn: true,
          recent: {
            rows: [],
            relation: 'all',
            unread: false,
            total: 0,
            historyCardinality: 0,
            error: false,
            now: TS,
          },
          rail: {
            files: [],
            projects: [],
            errors: { files: false, projects: false },
          },
        },
      } as never),
    )
    expect(html.match(/<h1[^>]*>[^<]+<\/h1>/g)).toHaveLength(1)
    expect(html).not.toContain('aria-label="Location"')
    expect(html).toContain('href="/files"')
    expect(html).toContain('href="/projects"')
    expect(html).toContain('href="/recent"')
    expect(html).not.toContain('href="/activity')
    expect(html).not.toContain('feed=')
  })

  test('empty home has no global activity empty state', () => {
    const html = renderToStaticMarkup(
      createElement(Home, {
        loaderData: {
          signedIn: true,
          recent: {
            rows: [],
            relation: 'all',
            unread: false,
            total: 0,
            historyCardinality: 0,
            error: false,
            now: TS,
          },
          rail: {
            files: [],
            projects: [],
            errors: { files: false, projects: false },
          },
        },
      } as never),
    )
    expect(html).not.toContain('home.noActivity')
    expect(html).not.toContain('feed=')
  })

  describe('AI entry', () => {
    const fileRow = { id: 's-1', title: 'Report' }
    function renderAiHome(
      aiEntry: unknown,
      {
        owned = false,
        history = 0,
      }: { owned?: boolean; history?: number } = {},
    ) {
      return renderToStaticMarkup(
        <TooltipProvider>
          {createElement(Home, {
            loaderData: {
              signedIn: true,
              ...(aiEntry ? { aiEntry } : {}),
              recent: {
                rows: [],
                relation: 'all',
                unread: false,
                total: 0,
                historyCardinality: history,
                error: false,
                now: TS,
              },
              rail: {
                files: owned ? [{ ...fileRow, name: 'report.html' }] : [],
                projects: [],
                errors: { files: false, projects: false },
              },
            },
          } as never)}
        </TooltipProvider>,
      )
    }
    const en = (key: Parameters<typeof translate>[1]) => translate('en', key)

    test.each([
      ['holdout', { kind: 'holdout' }],
      ['done', { kind: 'done' }],
      ['a missing entry', undefined],
    ])('renders Home as today for %s', (_, aiEntry) => {
      const html = renderAiHome(aiEntry)
      expect(html).not.toContain(en('home.ai.connect'))
      expect(html).not.toContain(en('home.ai.firstRunTitle'))
      expect(html).toContain(en('home.recentViewed'))
      expect(html).toContain(en('home.recentPurpose'))
    })

    test.each([
      ['an empty holdout user', { kind: 'holdout' }, {}, true],
      ['an empty user offered the AI entry', { kind: 'connect' }, {}, true],
      ['a user who owns files', { kind: 'holdout' }, { owned: true }, false],
      [
        'a user with viewing history',
        { kind: 'connect' },
        { history: 1 },
        false,
      ],
    ])('links the post-files guide for %s: %s', (_, aiEntry, state, shown) => {
      expect(
        renderAiHome(aiEntry, state).includes('href="/guides/post-files"'),
      ).toBe(shown)
    })

    test('offers the first-run panel, without the duplicate button, to an empty user', () => {
      const html = renderAiHome({ kind: 'connect' })
      expect(html).not.toContain(en('home.ai.connect'))
      expect(html).toContain(en('home.ai.firstRunTitle'))
      expect(html).toContain(en('home.firstRunPurpose'))
      expect(html).toContain('npx --yes @artifactshare/cli init')
      expect(html).toContain('https://artifactshare.com/mcp')
      expect(html).toContain(en('tb.addFile'))
      expect(html).not.toContain(en('home.recentViewed'))
    })

    test.each([
      ['owns files', { owned: true }],
      ['has viewing history', { history: 1 }],
    ])(
      'keeps the recent section and only the button when the user %s',
      (_, state) => {
        const html = renderAiHome({ kind: 'connect' }, state)
        expect(html).toContain(en('home.ai.connect'))
        expect(html).not.toContain(en('home.ai.firstRunTitle'))
        expect(html).toContain(en('home.recentViewed'))
      },
    )

    test('tells a connected user the file is on its way', () => {
      const html = renderAiHome({ kind: 'waiting' })
      expect(html).not.toContain(en('home.ai.connect'))
      expect(html).toContain(en('home.ai.waitingTitle'))
      expect(html).toContain(en('home.ai.waitingLead'))
      expect(html).not.toContain(en('home.ai.firstRunTitle'))
    })

    test('announces the first AI file with a link to it', () => {
      const html = renderAiHome({ kind: 'arrived', file: fileRow })
      expect(html).toContain(en('home.ai.arrived'))
      expect(html).toContain('Report')
      expect(html).toContain('href="/a/s-1"')
      expect(html).not.toContain(en('home.ai.connect'))
      expect(html).toContain(en('home.recentViewed'))
    })
  })

  test('rail errors remain without a global activity error region', () => {
    const html = renderToStaticMarkup(
      createElement(Home, {
        loaderData: {
          signedIn: true,
          recent: {
            rows: [],
            relation: 'all',
            unread: false,
            total: 0,
            historyCardinality: 0,
            error: false,
            now: TS,
          },
          rail: {
            files: [],
            projects: [],
            errors: { files: true, projects: true },
          },
        },
      } as never),
    )
    expect(html).toContain('Reload')
    expect(html).toContain('Could not load this list.')
    expect(html).not.toContain('Could not load activity.')
  })
})

async function seed(db: Kysely<DB>) {
  await db
    .insertInto('workspaces')
    .values([workspace('ws-a', 'example.com')])
    .execute()
  await db
    .insertInto('users')
    .values([
      user('u-owner', 'owner@example.com', 'ws-a'),
      user('u-other', 'other@example.com', 'ws-a'),
    ])
    .execute()
  await db
    .insertInto('artifact_containers')
    .values([
      inbox('inbox-owner', 'ws-a', 'u-owner'),
      inbox('inbox-other', 'ws-a', 'u-other'),
      project('project-owner', 'ws-a', 'u-owner', 'Owner Project'),
      project('project-other', 'ws-a', 'u-other', 'Other Project'),
    ])
    .execute()
  await db
    .insertInto('shareables')
    .values([
      shareable(
        's-owner-private',
        'ws-a',
        'u-owner',
        'inbox-owner',
        'private',
        '2026-06-12T00:00:00.000Z',
      ),
      shareable(
        's-owner-workspace',
        'ws-a',
        'u-owner',
        'inbox-owner',
        'workspace',
        '2026-06-13T00:00:00.000Z',
      ),
      shareable(
        's-owner-project',
        'ws-a',
        'u-owner',
        'project-owner',
        'workspace',
        '2026-06-14T00:00:00.000Z',
      ),
      shareable(
        's-other-workspace',
        'ws-a',
        'u-other',
        'inbox-other',
        'workspace',
        '2026-06-15T00:00:00.000Z',
      ),
      shareable(
        's-other-project',
        'ws-a',
        'u-other',
        'project-other',
        'workspace',
        '2026-06-16T00:00:00.000Z',
      ),
    ])
    .execute()
  await db
    .insertInto('versions')
    .values(
      (
        [
          ['s-owner-private', 'u-owner'],
          ['s-owner-workspace', 'u-owner'],
          ['s-owner-project', 'u-owner'],
          ['s-other-workspace', 'u-other'],
          ['s-other-project', 'u-other'],
        ] as const
      ).map(([shareableId, createdById]) => ({
        id: `${shareableId}-published`,
        shareable_id: shareableId,
        artifact_kind: 'html_page' as const,
        status: 'published' as const,
        entrypoint_path: '/index.html',
        r2_key: `test/${shareableId}`,
        size_bytes: 1,
        sha256: `sha-${shareableId}`,
        created_by_id: createdById,
        created_at: TS,
        published_at: TS,
      })),
    )
    .execute()
}

function workspace(id: string, hd: string) {
  return {
    id,
    hd,
    name: id,
    created_at: TS,
    plan: 'free' as const,
    storage_used_bytes: 0,
    storage_updated_at: TS,
  }
}

function user(id: string, email: string, workspaceId: string) {
  return {
    id,
    email,
    email_verified: 1,
    name: id,
    image: null,
    created_at: TS,
    updated_at: TS,
    workspace_id: workspaceId,
    locale: null,
  }
}

function inbox(id: string, workspaceId: string, ownerUserId: string) {
  return {
    id,
    workspace_id: workspaceId,
    kind: 'inbox' as const,
    owner_user_id: ownerUserId,
    created_by_id: ownerUserId,
    name: '未整理',
    description: null,
    base_visibility: 'workspace' as const,
    archived_at: null,
    created_at: TS,
    updated_at: TS,
  }
}

function project(
  id: string,
  workspaceId: string,
  createdById: string,
  name: string,
) {
  return {
    id,
    workspace_id: workspaceId,
    kind: 'project' as const,
    owner_user_id: null,
    created_by_id: createdById,
    name,
    description: null,
    base_visibility: 'workspace' as const,
    archived_at: null,
    created_at: TS,
    updated_at: TS,
  }
}

function shareable(
  id: string,
  workspaceId: string,
  ownerUserId: string,
  containerId: string,
  visibility: 'private' | 'workspace',
  updatedAt: string,
) {
  return {
    id,
    workspace_id: workspaceId,
    owner_user_id: ownerUserId,
    slug: null,
    name: id,
    derived_title: null,
    title_override: null,
    description: null,
    artifact_kind: 'html_page' as const,
    visibility,
    current_version_id: `${id}-published`,
    container_id: containerId,
    created_at: TS,
    updated_at: updatedAt,
    last_accessed_at: null,
  }
}
