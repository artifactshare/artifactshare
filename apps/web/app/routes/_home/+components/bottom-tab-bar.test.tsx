import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, test } from 'vitest'
import { BottomTabBar } from './bottom-tab-bar'
import { primaryNavItems } from './primary-nav'
import { iconGlyph } from '~/test/icon-glyph'

function renderAt(pathname: string) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[pathname]}>
      <BottomTabBar />
    </MemoryRouter>,
  )
}

describe('BottomTabBar primary navigation', () => {
  test('uses the agreed primary order', () => {
    const html = renderAt('/')
    const home = html.indexOf('href="/"')
    const recent = html.indexOf('href="/recent"')
    const files = html.indexOf('href="/files"')
    const projects = html.indexOf('href="/projects"')
    expect(home).toBeGreaterThanOrEqual(0)
    expect(home).toBeLessThan(recent)
    expect(recent).toBeLessThan(files)
    expect(files).toBeLessThan(projects)
  })

  test.each([
    ['/', 'Home'],
    ['/recent', 'Recently seen'],
    ['/files', 'My files'],
    ['/projects', 'Projects'],
    ['/projects/p1', 'Projects'],
    ['/projects/p1/files', 'Projects'],
    ['/projects/p1/activity', 'Projects'],
  ])('%s marks only %s current', (pathname, label) => {
    const html = renderAt(pathname)
    expect(html).toMatch(
      new RegExp(`aria-label="${label}"[^>]*aria-current="page"`),
    )
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  })

  test.each([
    ['/', 'Home'],
    ['/recent', 'Recently seen'],
    ['/files', 'My files'],
    ['/projects/p1', 'Projects'],
  ])('%s fills only the %s icon', (pathname, label) => {
    const html = renderAt(pathname)
    const links = [
      ...html.matchAll(/<a [^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/a>/g),
    ]
    for (const [, linkLabel, body] of links) {
      const filled = primaryNavItems.some(([, , Icon]) =>
        body!.includes(iconGlyph(Icon, 'fill')),
      )
      expect(filled).toBe(linkLabel === label)
    }
  })

  test('settings keeps all items without a false current section', () => {
    const html = renderAt('/settings/general')
    expect(html).toContain('href="/recent"')
    expect(html).toContain('href="/files"')
    expect(html).toContain('href="/projects"')
    expect(html).not.toContain('aria-current="page"')
    for (const [, , Icon] of primaryNavItems)
      expect(html).not.toContain(iconGlyph(Icon, 'fill'))
  })
})
