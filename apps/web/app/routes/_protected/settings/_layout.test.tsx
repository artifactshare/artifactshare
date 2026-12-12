// @vitest-environment happy-dom
import { LocaleProvider } from '~/hooks/use-t'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test, vi } from 'vitest'
import { bindI18n } from '~/lib/i18n'
import SettingsLayout from './_layout'

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('./+lib/settings-request.server', () => ({
  loadSettingsShell: () => ({}),
}))

const LOADER_DATA = {
  kind: 'team' as const,
  workspace: {
    id: 'workspace',
    name: 'Example workspace',
    hd: null,
    plan: 'team' as const,
    storageUsedBytes: 0,
    storageQuotaBytes: 100,
  },
  currentUserIsAdmin: true,
  currentUserRole: 'owner' as const,
  skillsEnabled: false,
  user: {
    id: 'owner',
    name: 'Owner',
    email: 'owner@example.com',
    image: null,
    initial: 'O',
  },
}

test.each([
  ['en', '/settings', 'Members'],
  ['en', '/settings/billing', 'team.billing'],
  ['ja', '/settings/general', 'team.general'],
  ['ja', '/settings/inventory/projects', 'team.inventory'],
] as const)(
  'names the %s page at %s in its heading and at the end of the breadcrumb',
  (locale, path, key) => {
    const { t } = bindI18n(locale)
    const name = key === 'Members' ? t('team.members') : t(key)
    const html = renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="settings"
              element={<SettingsLayout loaderData={LOADER_DATA} />}
            >
              <Route path="*" element={null} />
            </Route>
          </Routes>
        </MemoryRouter>
      </LocaleProvider>,
    )
    const document = new DOMParser().parseFromString(html, 'text/html')
    expect(document.querySelector('h1')?.textContent).toBe(name)
    const crumbs = [
      ...document.querySelectorAll(
        `nav[aria-label="${t('project.location')}"] li`,
      ),
    ]
      .map((item) => item.textContent)
      .filter(Boolean)
    expect(crumbs).toEqual(['Example workspace', t('team.settings'), name])
  },
)

test.each(['checkout-success', 'forbidden', 'ok', 'unknown'])(
  '%s notice is in the settings content column after navigation',
  (status) => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale="en">
        <MemoryRouter
          initialEntries={[
            `/settings/${status === 'forbidden' ? 'integrations' : 'billing'}?status=${status}`,
          ]}
        >
          <SettingsLayout
            loaderData={{
              kind: 'team',
              workspace: {
                id: 'workspace',
                name: 'Example workspace',
                hd: null,
                plan: 'team',
                storageUsedBytes: 0,
                storageQuotaBytes: 100,
              },
              currentUserIsAdmin: true,
              currentUserRole: 'owner',
              skillsEnabled: false,
              user: {
                id: 'owner',
                name: 'Owner',
                email: 'owner@example.com',
                image: null,
                initial: 'O',
              },
            }}
          />
        </MemoryRouter>
      </LocaleProvider>,
    )
    const document = new DOMParser().parseFromString(html, 'text/html')
    const notice = document.querySelector(
      status === 'checkout-success' ? '[role="status"]' : '[role="alert"]',
    )
    const navigation = document.querySelector(
      `nav[aria-label="${bindI18n('en').t('team.nav.label')}"]`,
    )
    if (status === 'ok' || status === 'unknown') {
      expect(document.querySelector('[data-settings-status]')).toBeNull()
      return
    }
    expect(notice).not.toBeNull()
    expect(navigation).not.toBeNull()
    if (!notice || !navigation) throw new Error('Missing settings content')
    expect(
      navigation.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(notice.parentElement?.querySelector('nav')).toBeNull()
    expect(notice.parentElement?.closest('main')).not.toBeNull()
  },
)
