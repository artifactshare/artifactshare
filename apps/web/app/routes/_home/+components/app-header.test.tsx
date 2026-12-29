import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { AppHeader } from './app-header'
import type { NavMenuData } from '~/components/app/nav-menu'

const user = {
  id: 'u1',
  email: 'u1@example.com',
  name: 'User',
  image: null,
  initial: 'U',
}

function menuAt(pathname: string, menu: NavMenuData = {}) {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <RouterProvider
        router={createMemoryRouter(
          [
            {
              path: '*',
              element: (
                <AppHeader workspaceName="Workspace" user={user} {...menu} />
              ),
            },
          ],
          { initialEntries: [pathname] },
        )}
      />
    </TooltipProvider>,
  )
  const nav = html.match(/<nav aria-label="Menu"[^>]*>[\s\S]*<\/nav>/)![0]
  return [...nav.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)].map(
    ([, attributes, body]) => ({
      to: attributes!.match(/href="([^"]*)"/)![1],
      text: body!.match(/title="([^"]*)"/)![1],
      current: attributes!.includes('aria-current="page"'),
    }),
  )
}

function project(id: string) {
  return { id, name: id.toUpperCase(), newCount: 0 }
}

function projects(count: number) {
  return Array.from({ length: count }, (_, index) => project(`p${index + 1}`))
}

function current(pathname: string, menu?: NavMenuData) {
  return menuAt(pathname, menu)
    .filter((link) => link.current)
    .map((link) => link.to)
}

describe('AppHeader menu', () => {
  test('lists every section as text, with settings last', () => {
    expect(
      menuAt('/', { skills: true, meetings: true }).map((link) => link.text),
    ).toEqual([
      'Home',
      'Recently seen',
      'My files',
      'Meetings',
      'Skills',
      'Projects',
      'Settings',
    ])
  })

  test('leaves skills and meetings out where they are off', () => {
    const links = menuAt('/').map((link) => link.to)
    expect(links).not.toContain('/skills')
    expect(links).not.toContain('/meetings')
  })

  test.each([
    ['/', '/'],
    ['/recent', '/recent'],
    ['/files', '/files'],
    ['/skills/s1', '/skills'],
    ['/projects', '/projects'],
    ['/settings/tokens', '/settings/tokens'],
    ['/settings/general', '/settings/tokens'],
  ])('%s marks only %s current', (pathname, to) => {
    expect(
      current(pathname, { skills: true, joinedProjects: projects(1) }),
    ).toEqual([to])
  })

  test.each(['/projects/p1', '/projects/p1/files', '/projects/p1/activity'])(
    '%s marks the followed project, not the list',
    (pathname) => {
      expect(current(pathname, { joinedProjects: projects(2) })).toEqual([
        '/projects/p1',
      ])
    },
  )

  test('a project that is not listed marks Projects', () => {
    expect(current('/projects/other', { joinedProjects: projects(2) })).toEqual(
      ['/projects'],
    )
  })

  test('p1 is not current on p10', () => {
    expect(current('/projects/p10', { joinedProjects: projects(1) })).toEqual([
      '/projects',
    ])
  })

  test('offers all projects only when the list is cut', () => {
    const labels = (count: number) =>
      menuAt('/', { joinedProjects: projects(count) }).map((link) => link.text)
    expect(labels(8)).toContain('P8')
    expect(labels(8)).not.toContain('All projects')
    expect(labels(9)).toContain('All projects')
    expect(labels(9)).not.toContain('P9')
  })
})
