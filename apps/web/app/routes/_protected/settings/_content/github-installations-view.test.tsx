import { LocaleProvider } from '~/hooks/use-t'
import { Window } from 'happy-dom'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { t } from '~/lib/i18n'
import type { IntegrationsLoaderData } from '../+components/integrations-page'
import IntegrationsPage from './integrations'

vi.mock('cloudflare:workers', () => ({ env: {} }))

function render(loaderData: IntegrationsLoaderData) {
  const router = createMemoryRouter([
    {
      path: '/',
      element: <Outlet context={{ currentUserIsAdmin: true }} />,
      children: [
        { index: true, element: <IntegrationsPage loaderData={loaderData} /> },
      ],
    },
  ])
  const html = renderToStaticMarkup(
    <LocaleProvider locale="en">
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </LocaleProvider>,
  )
  router.dispose()
  const doc = new Window().document
  doc.body.innerHTML = html
  return { html, text: doc.body.textContent }
}

test('the GitHub section is absent when the loader withholds it', () => {
  for (const github of [undefined, null]) {
    const { html, text } = render({ connections: [], github })
    expect(text).not.toContain(t('en', 'team.integrations.github.title'))
    expect(html).not.toContain('/integrations/github/install')
  }
})

test('an empty GitHub section offers the link action', () => {
  const { html, text } = render({
    connections: [],
    github: { installations: [] },
  })
  expect(text).toContain(t('en', 'team.integrations.github.empty'))
  expect(html).toContain('href="/integrations/github/install"')
})

test('linked installations show account, linker, state, and GitHub settings', () => {
  const { html, text } = render({
    connections: [],
    github: {
      installations: [
        {
          installationId: 42,
          accountLogin: 'example-org',
          accountType: 'Organization',
          linkedAt: '2026-12-01T00:00:00.000Z',
          linkedByName: 'Admin A',
          suspended: false,
        },
        {
          installationId: 43,
          accountLogin: 'someone',
          accountType: 'User',
          linkedAt: '2026-12-02T00:00:00.000Z',
          linkedByName: null,
          suspended: true,
        },
      ],
    },
  })
  expect(text).toContain('example-org')
  expect(text).toContain('Admin A')
  expect(text).toContain(t('en', 'team.integrations.github.suspended'))
  expect(text).toContain(t('en', 'team.integrations.github.suspendedBody'))
  expect(text).toContain(t('en', 'team.integrations.github.addAnother'))
  expect(html).toContain(
    'https://github.com/organizations/example-org/settings/installations/42',
  )
  expect(html).toContain('https://github.com/settings/installations/43')
  expect(html).toContain('id="unlink-github-42"')
})
