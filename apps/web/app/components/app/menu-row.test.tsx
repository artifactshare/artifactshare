import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { StackIcon } from '@phosphor-icons/react'
import { describe, expect, test } from 'vitest'
import { AppMenuRow } from './menu-row'
import { iconGlyph } from '~/test/icon-glyph'

function render(node: ReactNode) {
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>)
}

describe('AppMenuRow', () => {
  test('renders its label as text in a link to its destination', () => {
    const html = render(
      <AppMenuRow
        to="/projects"
        icon={StackIcon}
        label="Projects"
        current={false}
      />,
    )

    expect(html).toContain('href="/projects"')
    expect(html).toContain('>Projects<')
    expect(html).not.toContain('aria-current')
  })

  test.each([
    [true, 'fill'],
    [false, 'regular'],
  ] as const)('current=%s draws the icon %s', (current, weight) => {
    const html = render(
      <AppMenuRow
        to="/projects"
        icon={StackIcon}
        label="Projects"
        current={current}
      />,
    )

    expect(html).toContain(iconGlyph(StackIcon, weight))
    expect(html.includes('aria-current="page"')).toBe(current)
  })

  test('a row without an icon shows its mark, detail and count', () => {
    const html = render(
      <AppMenuRow
        to="/projects/p1"
        mark={<i>P</i>}
        label="Plan"
        detail="partner.example"
        trailing={<b>3 new</b>}
        current={false}
      />,
    )

    expect(html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')).toBe(
      '|P|Plan|partner.example|3 new|',
    )
  })
})
