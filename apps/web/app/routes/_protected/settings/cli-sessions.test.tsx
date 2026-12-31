import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { LocaleProvider } from '~/hooks/use-t'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Locale } from '~/i18n/messages'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const services = vi.hoisted(() => ({
  revokeAllCliRefreshCredentialFamilies: vi.fn(),
  revokeCliRefreshCredentialFamily: vi.fn(),
}))

vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/cli/cli-refresh-credentials.server', () => ({
  listCliRefreshCredentialFamilies: vi.fn(),
  revokeAllCliRefreshCredentialFamilies:
    services.revokeAllCliRefreshCredentialFamilies,
  revokeCliRefreshCredentialFamily: services.revokeCliRefreshCredentialFamily,
}))

const language = vi.hoisted(() => ({ locale: 'en' as Locale }))
import { CliSessionsSection } from './+components/cli-sessions-section'
import { action } from './_content/tokens'

const viewer = sessionUser({ id: 'current-user' })
test.each([
  [
    'en',
    'Access',
    'Full access',
    'Agent (one project)',
    'Manage and download created or assigned files and sites',
  ],
  [
    'ja',
    '権限',
    'すべての操作',
    'エージェント（1 つのプロジェクト）',
    '作成・割り当て済みのファイルとサイトの管理・ダウンロード',
  ],
] as const)(
  'shows translated access labels in %s, including legacy families',
  (locale, label, unrestricted, agent, publisher) => {
    language.locale = locale
    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <CliSessionsSection
            onRevoked={vi.fn()}
            cliFamilies={(
              [undefined, 'unrestricted', 'agent', 'publisher'] as const
            ).map((preset, index) => ({
              familyId: `family-${index}`,
              preset,
              deviceName: null,
              publisherClientName:
                preset === 'publisher' ? 'Employee dashboard' : null,
              createdAt: '2026-01-01T00:00:00.000Z',
              lastUsedAt: null,
              expiresAt: '2099-01-01T00:00:00.000Z',
            }))}
          />
        ),
      },
    ])
    const html = renderToStaticMarkup(
      <LocaleProvider locale={language.locale}>
        <RouterProvider router={router} />
      </LocaleProvider>,
    )
    router.dispose()
    for (const access of [unrestricted, agent, publisher])
      expect(html).toContain(`${label}: ${access}`)
    expect(html).toContain('Employee dashboard')
    expect(html).not.toContain(`${label}: unrestricted`)
  },
)

test('names a sign-in left by an older meeting app, and no other app', () => {
  const html = (publisherClientName: string) => {
    const router = createMemoryRouter([
      {
        path: '/',
        element: (
          <CliSessionsSection
            onRevoked={vi.fn()}
            cliFamilies={[
              {
                familyId: 'family-app',
                preset: 'publisher',
                deviceName: null,
                publisherClientName,
                createdAt: '2026-01-01T00:00:00.000Z',
                lastUsedAt: null,
              },
            ]}
          />
        ),
      },
    ])
    try {
      return renderToStaticMarkup(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      )
    } finally {
      router.dispose()
    }
  }
  const label = 'An older version of the meeting app.'
  expect(html('Artifact Share Meetings Office Mac')).toContain(label)
  expect(html('Employee dashboard')).not.toContain(label)
})

function request(values: Record<string, string>) {
  const form = new FormData()
  for (const [key, value] of Object.entries(values)) form.set(key, value)
  return new Request('https://example.test/settings/cli-sessions', {
    method: 'POST',
    body: form,
  })
}

describe('/settings/cli-sessions actions', () => {
  beforeEach(() => vi.clearAllMocks())

  test('revokes one family for the current user', async () => {
    services.revokeCliRefreshCredentialFamily.mockResolvedValue('ok')
    const result = await action({
      request: request({ intent: 'revoke-cli-family', familyId: 'family-a' }),
      context: routeContext({ user: viewer }),
      url: new URL('https://example.test/settings/tokens'),
      params: {},
      pattern: '/settings/tokens',
    })

    expect(result.data).toEqual({
      ok: true,
      code: 'revoked',
      intent: 'revoke-cli-family',
    })
    expect(services.revokeCliRefreshCredentialFamily).toHaveBeenCalledWith(
      {},
      'current-user',
      'family-a',
    )
  })

  test('does not dispatch a family revoke without a family id', async () => {
    const result = await action({
      request: request({ intent: 'revoke-cli-family' }),
      context: routeContext({ user: viewer }),
      url: new URL('https://example.test/settings/tokens'),
      params: {},
      pattern: '/settings/tokens',
    })

    expect(result.data).toEqual({
      ok: false,
      code: 'revoke-failed',
      intent: 'revoke-cli-family',
    })
    expect(services.revokeCliRefreshCredentialFamily).not.toHaveBeenCalled()
  })

  test('revokes all families for the current user', async () => {
    const result = await action({
      request: request({ intent: 'revoke-all-cli-families' }),
      context: routeContext({ user: viewer }),
      url: new URL('https://example.test/settings/tokens'),
      params: {},
      pattern: '/settings/tokens',
    })

    expect(result.data).toEqual({
      ok: true,
      code: 'revoked',
      intent: 'revoke-all-cli-families',
    })
    expect(services.revokeAllCliRefreshCredentialFamilies).toHaveBeenCalledWith(
      {},
      'current-user',
    )
  })
  test.each(['revoke-cli-family', 'revoke-all-cli-families'] as const)(
    'unexpected %s service exceptions propagate',
    async (intent) => {
      const service =
        intent === 'revoke-cli-family'
          ? services.revokeCliRefreshCredentialFamily
          : services.revokeAllCliRefreshCredentialFamilies
      service.mockRejectedValueOnce(new Error('unavailable'))
      const req = request({ intent, familyId: 'family-a' })
      await expect(
        action({
          request: req,
          context: routeContext({ user: viewer }),
          url: new URL(req.url),
          params: {},
          pattern: '/settings/tokens',
        }),
      ).rejects.toThrow('unavailable')
    },
  )
})

test('old CLI sessions URL redirects after authentication', async () => {
  const { loader } = await import('./cli-sessions')
  const response = loader({
    context: routeContext({ user: viewer }),
    params: {},
    pattern: '/settings/cli-sessions',
    url: new URL('https://example.test/settings/cli-sessions'),
    request: new Request('https://example.test/settings/cli-sessions'),
  })
  expect(response.status).toBe(302)
  expect(response.headers.get('Location')).toBe('/settings/tokens')
})
