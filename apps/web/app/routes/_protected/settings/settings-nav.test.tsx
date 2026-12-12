import { LocaleProvider } from '~/hooks/use-t'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test, vi } from 'vitest'
import { bindI18n } from '~/lib/i18n'
import type { Locale } from '~/i18n/messages'
const language = vi.hoisted(() => ({ locale: 'en' as Locale }))
import { SettingsNav } from './+components/settings-nav'
import { CardsIcon, PlugIcon, TerminalWindowIcon } from '@phosphor-icons/react'
import { iconGlyph } from '~/test/icon-glyph'

/** The menu as the Settings shell route at `shell` renders it at `path`. */
function renderShell(path: string, nav: ReactNode, shell = 'settings') {
  return renderToStaticMarkup(
    <LocaleProvider locale={language.locale}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={shell} element={nav}>
            <Route path="*" element={null} />
          </Route>
        </Routes>
      </MemoryRouter>
    </LocaleProvider>,
  )
}
test.each(['en', 'ja'] as const)(
  'ordered purpose groups preserve role visibility in %s',
  (locale) => {
    language.locale = locale
    for (const [admin, kind] of [
      [true, 'upgrade'],
      [true, 'team'],
      [false, 'team'],
    ] as const) {
      const html = renderShell(
        '/settings/inventory/projects',
        <SettingsNav currentUserIsAdmin={admin} workspaceKind={kind}>
          Content
        </SettingsNav>,
      )
      const link = (href: string) =>
        html.match(new RegExp(`href="${href}"[^>]*>(<svg.*?)</a>`))?.[1]
      expect(link('/settings/tokens')).toContain(iconGlyph(TerminalWindowIcon))
      expect(link('/settings/integrations')).toContain(iconGlyph(PlugIcon))
      if (admin && kind === 'team')
        expect(link('/settings/inventory')).toContain(
          iconGlyph(CardsIcon, 'fill'),
        )
      const paths = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
      expect(paths).toEqual([
        '/settings/tokens',
        '/settings/analytics',
        '/settings/general',
        '/settings',
        ...(admin ? ['/settings/bots'] : []),
        '/settings/external-access',
        '/settings/integrations',
        ...(admin ? ['/settings/activity'] : []),
        ...(admin && kind === 'team' ? ['/settings/inventory'] : []),
        '/settings/billing',
      ])
      const { t } = bindI18n(locale)
      const groupHeadings = [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map(
        (m) => m[1],
      )
      expect(groupHeadings).toEqual([
        t('settings.group.your'),
        t('settings.group.workspace'),
        ...(admin ? [t('settings.group.admin')] : []),
      ])
      if (admin && kind === 'team')
        expect(html).toMatch(
          /aria-current="page"[^>]*href="\/settings\/inventory"/,
        )
    }
  },
)

test.each([
  ['/settings/', '/settings', 'Members', 'Workspace'],
  ['/settings/general/details', '/settings/general', 'General', 'Workspace'],
  ['/settings/unknown', null, 'Settings', null],
])('marks only the matching item for %s', (path, activePath, label, group) => {
  language.locale = 'en'
  const html = renderShell(
    path,
    <SettingsNav currentUserIsAdmin workspaceKind="team">
      Content
    </SettingsNav>,
  )
  const active = [
    ...html.matchAll(/aria-current="page"[^>]*href="([^"]+)"/g),
  ].map((match) => match[1])
  expect(active).toEqual(activePath ? [activePath] : [])
  const trigger = html.match(/<button[^>]*>(.*?)<\/button>/)?.[1]
  expect(trigger?.replace(/<[^>]+>/g, '')).toBe(label + (group ?? ''))
})

test('links and marks items under the route that mounts the shell', () => {
  language.locale = 'en'
  const html = renderShell(
    '/dev/settings/team-member/tokens',
    <SettingsNav currentUserIsAdmin={false} workspaceKind="team">
      Content
    </SettingsNav>,
    'dev/settings/:state',
  )
  const paths = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
  expect(paths).toEqual([
    '/dev/settings/team-member/tokens',
    '/dev/settings/team-member/analytics',
    '/dev/settings/team-member/general',
    '/dev/settings/team-member',
    '/dev/settings/team-member/external-access',
    '/dev/settings/team-member/integrations',
    '/dev/settings/team-member/billing',
  ])
  const active = [
    ...html.matchAll(/aria-current="page"[^>]*href="([^"]+)"/g),
  ].map((match) => match[1])
  expect(active).toEqual(['/dev/settings/team-member/tokens'])
})

test('lists the skill pages only where the workspace has skills on', () => {
  language.locale = 'ja'
  const paths = (skillsEnabled: boolean) =>
    [
      ...renderShell(
        '/settings/skills',
        <SettingsNav
          currentUserIsAdmin={false}
          workspaceKind="team"
          skillsEnabled={skillsEnabled}
        >
          Content
        </SettingsNav>,
      ).matchAll(/href="([^"]+)"/g),
    ].map((m) => m[1])
  expect(paths(true)).toEqual([
    '/settings/tokens',
    '/settings/skills',
    '/settings/analytics',
    '/settings/general',
    '/settings',
    '/settings/workspace-skills',
    '/settings/external-access',
    '/settings/integrations',
    '/settings/billing',
  ])
  expect(paths(false)).not.toContain('/settings/skills')
  expect(paths(false)).not.toContain('/settings/workspace-skills')
})
