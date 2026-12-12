import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { LocaleProvider } from '~/hooks/use-t'
import { Window } from 'happy-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { bindI18n } from '~/lib/i18n'

const services = vi.hoisted(() => ({
  previewWorkspaceExternalAccessPolicy: vi.fn(),
  updateWorkspaceExternalAccessPolicy: vi.fn(),
  loadWorkspaceLinkPolicy: vi.fn(),
}))
vi.mock('~/modules/sharing', () => services)
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
const language = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ja' }))
import ExternalAccessPage, { action } from './external-access'

const viewer = sessionUser({ id: 'owner', workspaceId: 'workspace' })

beforeEach(() => {
  vi.clearAllMocks()
  language.locale = 'en'
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'preview',
    previousMaximumDays: 30,
    maximumDays: 30,
    shortenedLinkCount: 0,
  })
})

test('preview parses the complete draft and resume without invoking a mutation', async () => {
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'preview',
    maximumDays: 30,
    shortenedLinkCount: 2,
  })
  const form = new URLSearchParams({
    intent: 'preview-external-access',
    defaultDays: '7',
    maxDays: '30',
    linkSharingEnabled: 'false',
    resume: 'linkSharing',
  })
  const result = await action({
    request: new Request('https://example.test/settings/external-access', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/external-access'),
    pattern: '/settings/external-access',
  })
  expect(result.init?.status).toBe(200)
  expect(result.data).toEqual({
    ok: true,
    intent: 'preview-external-access',
    code: 'preview',
    maximumDays: 30,
    shortenedLinkCount: 2,
    draft: {
      defaultDays: '7',
      maxDays: '30',
      defaultUnlimited: false,
      maxUnlimited: false,
      linkSharingEnabled: false,
    },
    resume: 'linkSharing',
  })
  expect(services.previewWorkspaceExternalAccessPolicy).toHaveBeenCalledWith(
    {},
    viewer,
    {
      linkExpiryDefaultDays: 7,
      linkExpiryMaxDays: 30,
      linkSharingEnabled: true,
    },
  )
  expect(services.updateWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
})

test.each(['forbidden', 'invalid-policy'])(
  'failed save %s is inline so the draft survives',
  async (kind) => {
    services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({ kind })
    const result = await action({
      request: new Request('https://example.test/settings/external-access', {
        method: 'POST',
        body: new URLSearchParams({
          intent: 'update-external-access',
          defaultDays: '7',
          maxDays: '30',
        }),
      }),
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/external-access'),
      pattern: '/settings/external-access',
    })
    expect(result.init?.status).toBe(kind === 'invalid-policy' ? 400 : 403)
    expect(result.data).toMatchObject({
      ok: false,
      code: kind,
      intent: 'update-external-access',
      draft: { defaultDays: '7', maxDays: '30' },
    })
  },
)

function postAction(fields: Record<string, string>) {
  return action({
    request: new Request('https://example.test/settings/external-access', {
      method: 'POST',
      body: new URLSearchParams(fields),
    }),
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/external-access'),
    pattern: '/settings/external-access',
  })
}

test.each([
  [
    'preview-external-access',
    { defaultDays: '7', maxDays: 'abc' },
    { maxDays: ['externalAccess.expiry.daysInvalid'] },
  ],
  [
    'update-external-access',
    { defaultDays: '', maxDays: '400' },
    {
      defaultDays: ['externalAccess.expiry.daysInvalid'],
      maxDays: ['externalAccess.expiry.daysInvalid'],
    },
  ],
  [
    'update-external-access',
    { defaultDays: '60', maxDays: '30' },
    { defaultDays: ['externalAccess.expiry.defaultOverMax'] },
  ],
  [
    'update-external-access',
    { defaultUnlimited: 'true', maxDays: '30' },
    {
      defaultUnlimited: ['externalAccess.expiry.defaultUnlimitedNeedsNoLimit'],
    },
  ],
] as const)(
  '%s with invalid days returns field errors without invoking a service',
  async (intent, fields, fieldErrors) => {
    const result = await postAction({ intent, ...fields })
    expect(result.init?.status).toBe(400)
    expect(result.data).toMatchObject({
      intent,
      result: { error: { fieldErrors } },
    })
    expect(services.previewWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
    expect(services.updateWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
  },
)

test.each([
  ['preview', 'max', { maxDays: ['externalAccess.expiry.daysInvalid'] }],
  ['update', 'default', { defaultDays: ['externalAccess.expiry.daysInvalid'] }],
  [
    'update',
    'relationship',
    { defaultDays: ['externalAccess.expiry.defaultOverMax'] },
  ],
] as const)(
  'a %s refused for the %s expiry returns the error on that field',
  async (stage, field, fieldErrors) => {
    const refused = { kind: 'invalid-policy', field }
    if (stage === 'preview')
      services.previewWorkspaceExternalAccessPolicy.mockResolvedValue(refused)
    else services.updateWorkspaceExternalAccessPolicy.mockResolvedValue(refused)
    const result = await postAction({
      intent: 'update-external-access',
      defaultDays: '7',
      maxDays: '30',
    })
    expect(result.init?.status).toBe(400)
    expect(result.data).toMatchObject({
      intent: 'update-external-access',
      result: { error: { fieldErrors } },
    })
  },
)

test.each([
  ['ok', 200],
  ['forbidden', 403],
] as const)(
  'resume link sharing turns on sharing alone and reports %s',
  async (kind, status) => {
    const policy = {
      plan: 'plus',
      linkSharingEnabled: true,
      linkExpiryDefaultDays: 7,
      linkExpiryMaxDays: 30,
    }
    services.updateWorkspaceExternalAccessPolicy.mockResolvedValue(
      kind === 'ok' ? { kind, policy, shortenedLinkCount: 0 } : { kind },
    )
    const result = await postAction({
      intent: 'resume-link-sharing',
      defaultDays: '0',
      maxDays: '9',
    })
    expect(result.init?.status).toBe(status)
    expect(result.data).toEqual(
      kind === 'ok'
        ? {
            ok: true,
            code: 'ok',
            intent: 'resume-link-sharing',
            shortenedLinkCount: 0,
            policy,
          }
        : { ok: false, code: kind, intent: 'resume-link-sharing' },
    )
    expect(services.updateWorkspaceExternalAccessPolicy).toHaveBeenCalledWith(
      {},
      viewer,
      { linkSharingEnabled: true },
    )
    expect(services.previewWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
  },
)

test('successful save returns the authoritative shortened count', async () => {
  services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'ok',
    shortenedLinkCount: 3,
  })
  const result = await action({
    request: new Request('https://example.test/settings/external-access', {
      method: 'POST',
      body: new URLSearchParams({
        intent: 'update-external-access',
        defaultDays: '7',
        maxDays: '30',
      }),
    }),
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/external-access'),
    pattern: '/settings/external-access',
  })
  expect(result).toMatchObject({
    data: {
      ok: true,
      code: 'ok',
      intent: 'update-external-access',
      shortenedLinkCount: 3,
    },
    init: { status: 200 },
  })
})

test('Free owners see link sharing only and explicit page-wide save instructions', () => {
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <Outlet
          context={{ currentUserRole: 'owner', currentUserIsAdmin: true }}
        />
      ),
      children: [
        {
          index: true,
          element: (
            <ExternalAccessPage
              loaderData={{
                policy: {
                  plan: 'free',
                  linkSharingEnabled: true,
                  linkExpiryDefaultDays: 30,
                  linkExpiryMaxDays: null,
                },
              }}
            />
          ),
        },
      ],
    },
  ])
  const html = renderToStaticMarkup(
    <LocaleProvider locale={language.locale}>
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
  expect(html).not.toMatch(/external posting/i)
  expect(html).toContain('All changes on this page require Save changes.')
  expect(html).not.toContain('Unsaved changes')
  router.dispose()
})

test('stale-page extension requires the current reduction preview before any mutation', async () => {
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'preview',
    previousMaximumDays: 180,
    maximumDays: 120,
    shortenedLinkCount: 2,
  })
  services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'ok',
    shortenedLinkCount: 2,
  })
  const form = new URLSearchParams({
    intent: 'update-external-access',
    defaultDays: '30',
    maxDays: '120',
  })
  const submit = () =>
    action({
      request: new Request('https://example.test/settings/external-access', {
        method: 'POST',
        body: form,
      }),
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/external-access'),
      pattern: '/settings/external-access',
    })
  expect((await submit()).data).toMatchObject({
    code: 'preview',
    previousMaximumDays: 180,
    shortenedLinkCount: 2,
    draft: { defaultDays: '30', maxDays: '120' },
  })
  expect(services.updateWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
  form.set('confirmedPreviousMaximum', '90')
  form.set('confirmedMaximum', '120')
  expect((await submit()).data).toMatchObject({ code: 'preview' })
  expect(services.updateWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
  form.set('confirmedPreviousMaximum', '180')
  expect((await submit()).data).toMatchObject({ ok: true, code: 'ok' })
  expect(services.updateWorkspaceExternalAccessPolicy).toHaveBeenCalledTimes(1)
})

test('a field error from a submit made before hydration renders the draft as unsaved', async () => {
  const returned = await postAction({
    intent: 'update-external-access',
    defaultDays: '7',
    maxDays: '0',
    linkSharingEnabled: 'false',
  })
  const router = createMemoryRouter(
    [
      {
        element: (
          <Outlet
            context={{ currentUserRole: 'owner', currentUserIsAdmin: true }}
          />
        ),
        children: [
          {
            id: 'settings',
            path: '/',
            element: (
              <ExternalAccessPage
                loaderData={{
                  policy: {
                    plan: 'team',
                    linkSharingEnabled: true,
                    linkExpiryDefaultDays: 30,
                    linkExpiryMaxDays: 90,
                  },
                }}
              />
            ),
          },
        ],
      },
    ],
    { hydrationData: { actionData: { settings: returned.data } } },
  )
  try {
    const html = renderToStaticMarkup(
      <LocaleProvider locale={language.locale}>
        <RouterProvider router={router} />
      </LocaleProvider>,
    )
    expect(html).toContain('value="0"')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('Unsaved changes')
  } finally {
    router.dispose()
  }
})

test.each([false, true])(
  'native action failure presentation (%s) retains the submitted draft',
  (failed) => {
    const policy = {
      plan: 'team' as const,
      linkSharingEnabled: true,
      linkExpiryDefaultDays: 30,
      linkExpiryMaxDays: 90,
    }
    const router = createMemoryRouter(
      [
        {
          element: (
            <Outlet
              context={{ currentUserRole: 'owner', currentUserIsAdmin: true }}
            />
          ),
          children: [
            {
              id: 'settings',
              path: '/',
              element: <ExternalAccessPage loaderData={{ policy }} />,
            },
          ],
        },
      ],
      {
        hydrationData: {
          actionData: failed
            ? {
                settings: {
                  code: 'forbidden',
                  ok: false,
                  intent: 'update-external-access',
                  draft: {
                    defaultDays: '7',
                    maxDays: '90',
                    defaultUnlimited: false,
                    maxUnlimited: false,
                    linkSharingEnabled: false,
                  },
                },
              }
            : null,
        },
      },
    )
    try {
      const html = renderToStaticMarkup(
        <LocaleProvider locale={language.locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      )
      if (failed) {
        expect(html).toContain('role="alert"')
        expect(html).toContain('value="7"')
        expect(html).toContain('Unsaved changes')
      } else {
        expect(html).not.toContain('role="alert"')
        expect(html).not.toContain('Unsaved changes')
      }
    } finally {
      router.dispose()
    }
  },
)

test.each([
  ['en', 0, null],
  [
    'en',
    1,
    '1 existing link was shortened to match the new maximum expiration.',
  ],
  [
    'en',
    2,
    '2 existing links were shortened to match the new maximum expiration.',
  ],
  [
    'ja',
    1,
    '既存リンク 1 件の有効期限を、新しい最長期限に合わせて短縮しました。',
  ],
  [
    'ja',
    2,
    '既存リンク 2 件の有効期限を、新しい最長期限に合わせて短縮しました。',
  ],
] as const)(
  'shortened notice in %s for %s links',
  (locale, count, expected) => {
    language.locale = locale
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <Outlet
              context={{ currentUserRole: 'owner', currentUserIsAdmin: true }}
            />
          ),
          children: [
            {
              id: 'external-access',
              index: true,
              element: (
                <ExternalAccessPage
                  loaderData={{
                    policy: {
                      plan: 'team',
                      linkSharingEnabled: true,
                      linkExpiryDefaultDays: 30,
                      linkExpiryMaxDays: 30,
                    },
                  }}
                />
              ),
            },
          ],
        },
      ],
      {
        initialEntries: ['/'],
        hydrationData: {
          actionData: {
            'external-access': {
              ok: true,
              code: 'ok',
              intent: 'update-external-access',
              shortenedLinkCount: count,
            },
          },
        },
      },
    )
    try {
      const html = renderToStaticMarkup(
        <LocaleProvider locale={language.locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      )
      if (expected === null) {
        expect(html).not.toContain('data-shortened-links')
      } else {
        expect(html).toContain(expected)
      }
    } finally {
      router.dispose()
    }
  },
)

test.each(['en', 'ja'] as const)(
  'owners and admins change expiry and resume paused sharing on every plan in %s',
  (locale) => {
    language.locale = locale
    const { t } = bindI18n(locale)
    const resumeGuidance =
      locale === 'en'
        ? 'Only the workspace owner or an admin can resume link sharing.'
        : 'リンク共有を再開できるのは、ワークスペースのオーナーと管理者だけです。'
    for (const [plan, linkSharingEnabled, linkExpiryMaxDays] of [
      ['free', false, 90],
      ['plus', false, 90],
      ['plus', true, null],
      ['team', false, 90],
    ] as const) {
      for (const role of ['member', 'admin', 'owner'] as const) {
        const restricted = role === 'member'
        const router = createMemoryRouter([
          {
            element: (
              <Outlet
                context={{
                  currentUserRole: role,
                  currentUserIsAdmin: role !== 'member',
                }}
              />
            ),
            children: [
              {
                path: '/',
                element: (
                  <ExternalAccessPage
                    loaderData={{
                      policy: {
                        plan,
                        linkSharingEnabled,
                        linkExpiryDefaultDays: 14,
                        linkExpiryMaxDays,
                      },
                    }}
                  />
                ),
              },
            ],
          },
        ])
        const doc = new Window().document
        doc.body.innerHTML = renderToStaticMarkup(
          <LocaleProvider locale={language.locale}>
            <RouterProvider router={router} />
          </LocaleProvider>,
        )
        router.dispose()
        const expiry = doc.querySelector('[name="defaultDays"]')!
        const section = expiry.closest('section:has(h2)')!
        expect(
          section.textContent.includes(t('externalAccess.expiry.managerOnly')),
        ).toBe(restricted)
        const guidance = section.querySelector('#expiry-guidance')
        for (const name of ['defaultDays', 'maxDays']) {
          const input = section.querySelector(`input[name="${name}"]`)!
          expect(input.hasAttribute('disabled')).toBe(
            restricted || (name === 'maxDays' && linkExpiryMaxDays === null),
          )
          const ids = input.getAttribute('aria-describedby')!.split(' ')
          expect(doc.getElementById(ids[0]!)?.textContent).toBe(
            t('externalAccess.expiry.days'),
          )
          expect(ids.slice(1)).toEqual(restricted ? [guidance!.id] : [])
        }
        const noLimit = section.querySelector(
          '[data-policy-control="maxUnlimited"]',
        )!
        expect(noLimit.hasAttribute('disabled')).toBe(restricted)
        expect(noLimit.getAttribute('aria-describedby')).toBe(
          restricted ? guidance!.id : null,
        )
        const noExpiration = section.querySelector(
          '[data-policy-control="defaultUnlimited"]',
        )!
        expect(noExpiration.hasAttribute('disabled')).toBe(
          restricted || linkExpiryMaxDays !== null,
        )
        const described = (noExpiration.getAttribute('aria-describedby') ?? '')
          .split(' ')
          .filter(Boolean)
          .map((id) => doc.getElementById(id)?.textContent)
        expect(described).toEqual([
          ...(linkExpiryMaxDays === null
            ? []
            : [t('externalAccess.expiry.defaultUnlimitedHint')]),
          ...(restricted ? [guidance!.textContent] : []),
        ])
        expect(doc.querySelector('#save-external-access') !== null).toBe(
          !restricted,
        )
        const policy = doc.querySelector('section')!
        const paragraphs = [...policy.querySelectorAll('p')].map(
          (p) => p.textContent,
        )
        expect(paragraphs.includes(resumeGuidance)).toBe(
          plan !== 'team' && restricted && !linkSharingEnabled,
        )
        expect(policy.querySelector('#resume-linkSharing') !== null).toBe(
          plan !== 'team' && !restricted && !linkSharingEnabled,
        )
        expect(policy.textContent).not.toMatch(
          /external posting|外部からの投稿/i,
        )
        if (plan === 'team')
          expect(
            policy.textContent.includes(t('externalAccess.readOnly')),
          ).toBe(restricted)
      }
    }
  },
)

test.each(['free', 'plus', 'team'] as const)(
  'the %s page has one heading per section and says each thing once',
  (plan) => {
    const router = createMemoryRouter([
      {
        element: (
          <Outlet
            context={{ currentUserRole: 'owner', currentUserIsAdmin: true }}
          />
        ),
        children: [
          {
            path: '/',
            element: (
              <ExternalAccessPage
                loaderData={{
                  policy: {
                    plan,
                    linkSharingEnabled: true,
                    linkExpiryDefaultDays: 30,
                    linkExpiryMaxDays: null,
                  },
                }}
              />
            ),
          },
        ],
      },
    ])
    const doc = new Window().document
    doc.body.innerHTML = renderToStaticMarkup(
      <LocaleProvider locale="en">
        <RouterProvider router={router} />
      </LocaleProvider>,
    )
    router.dispose()
    expect(
      [...doc.querySelectorAll('h2, h3')].map(
        (heading) => `${heading.tagName} ${heading.textContent}`,
      ),
    ).toEqual([
      'H2 Link expiry',
      'H3 Default expiration',
      'H3 Maximum expiration',
    ])
    const text = doc.body.textContent
    expect(text).not.toMatch(/The (Free|Plus|Team) plan|switches/)
    expect(text.split('Link sharing').length - 1).toBe(1)
    if (plan !== 'team')
      expect(text).toContain('You can turn it on for each file.')
  },
)

test.each([
  ['en', 1, '1 existing link will be shortened to 30 days.'],
  ['en', 2, '2 existing links will be shortened to 30 days.'],
  ['ja', 2, '既存リンク 2 件の有効期限を 30 日に短縮します。'],
] as const)(
  'the %s confirmation for %s links states only what the save does',
  (locale, count, body) => {
    expect(
      bindI18n(locale).tPlural('externalAccess.expiry.confirmBody', count, {
        days: 30,
      }),
    ).toBe(body)
  },
)
