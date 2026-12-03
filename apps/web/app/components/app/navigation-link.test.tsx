import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { PulseIcon, StackIcon } from '@phosphor-icons/react'
import { describe, expect, test } from 'vitest'
import { NavigationLink, NavigationLinkDisabled } from './navigation-link'
import { iconGlyph } from '~/test/icon-glyph'

function renderAt(path: string, node: ReactNode) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>,
  )
}

// Here: the element a reader gets, its destination, the props passed through
// to it, and the disabled state a screen reader announces.
describe('NavigationLink', () => {
  test('topbar variant renders a labeled link to its destination', () => {
    const html = renderAt(
      '/',
      <NavigationLink
        variant="topbar"
        to="/projects"
        icon={StackIcon}
        label="Projects"
      />,
    )

    expect(html).toContain('href="/projects"')
    expect(html).toContain('>Projects<')
  })

  test('forwards trigger props to the rendered topbar link', () => {
    const html = renderAt(
      '/',
      <NavigationLink
        variant="topbar"
        to="/settings"
        icon={StackIcon}
        label="Settings"
        aria-describedby="settings-tooltip"
        data-state="closed"
      />,
    )

    expect(html).toContain('aria-describedby="settings-tooltip"')
    expect(html).toContain('data-state="closed"')
  })

  test.each([
    ['/projects', 'fill'],
    ['/', 'regular'],
  ] as const)('at %s the Projects icon is drawn %s', (path, weight) => {
    const html = renderAt(
      path,
      <NavigationLink
        variant="topbar"
        to="/projects"
        icon={StackIcon}
        label="Projects"
      />,
    )

    expect(html).toContain(iconGlyph(StackIcon, weight))
  })

  test('a disabled settings entry is announced and is not a link', () => {
    const html = renderToStaticMarkup(
      <NavigationLinkDisabled icon={PulseIcon} label="Activity" />,
    )

    expect(html).toContain('aria-disabled="true"')
    expect(html).toContain('>Activity<')
    expect(html).not.toContain('<a')
    expect(html).not.toContain('href')
  })
})
