import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, test } from 'vitest'
import { MenuTabBar } from './menu-tab-bar'
import { tabBarNav } from '~/components/app/menu-items'
import { iconGlyph } from '~/test/icon-glyph'

function renderAt(pathname: string) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: <MenuTabBar workspaceName="Workspace" skills />,
      },
    ],
    { initialEntries: [pathname] },
  )
  return renderToStaticMarkup(<RouterProvider router={router} />)
}

function tabs(html: string) {
  return [...html.matchAll(/<(a|button) ([^>]*)>(.*?)<\/\1>/g)].map(
    ([, , attributes, body]) => ({
      label: body!.replace(/<[^>]+>/g, ''),
      current: /aria-current="page"|data-current="true"/.test(attributes!),
      filled: tabBarNav.some(({ icon }) =>
        body!.includes(iconGlyph(icon, 'fill')),
      ),
    }),
  )
}

describe('MenuTabBar', () => {
  test('has four labeled tabs, the last one opening the menu', () => {
    const html = renderAt('/')
    expect(tabs(html).map((tab) => tab.label)).toEqual([
      'Home',
      'My files',
      'Projects',
      'Menu',
    ])
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"/)
  })

  test.each([
    ['/', 'Home'],
    ['/files', 'My files'],
    ['/projects', 'Projects'],
    ['/projects/p1', 'Projects'],
    ['/projects/p1/activity', 'Projects'],
  ])('%s marks and fills only %s', (pathname, label) => {
    for (const tab of tabs(renderAt(pathname))) {
      expect(tab.current).toBe(tab.label === label)
      expect(tab.filled).toBe(tab.label === label)
    }
  })

  test.each(['/recent', '/skills/s1', '/settings/general'])(
    '%s is reached through Menu, so Menu is marked without claiming to be the page',
    (pathname) => {
      const html = renderAt(pathname)
      expect(html).not.toContain('aria-current="page"')
      expect(
        tabs(html)
          .filter((tab) => tab.current)
          .map((tab) => tab.label),
      ).toEqual(['Menu'])
    },
  )

  test('search results belong to no tab', () => {
    expect(tabs(renderAt('/search')).some((tab) => tab.current)).toBe(false)
  })
})
