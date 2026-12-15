import axe from 'axe-core'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { bindI18n } from '~/lib/i18n'
import { VersionRows } from './version-rows'
import { waitForBrowserLayout } from '~/test/browser-layout'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

for (const density of ['panel', 'popover'] as const) {
  test.each(['en', 'ja'] as const)(
    `${density} wraps labels and hides personal attribution for scheduled rows (%s)`,
    async (locale) => {
      await page.viewport(375, 812)
      const host = document.createElement('div')
      host.style.width = '280px'
      document.body.appendChild(host)
      root = createRoot(host)
      const label = 'Restructured'.repeat(6)
      root.render(
        <VersionRows
          density={density}
          locale={locale}
          t={bindI18n(locale).t}
          versions={[
            {
              id: 'v2',
              ordinal: 2,
              createdAt: '2026-09-01T00:00:00Z',
              sizeBytes: 100,
              isCurrent: true,
              createdByLabel: 'Human Author',
            },
            {
              scheduledUpdate: true,
              id: 'v1',
              ordinal: 1,
              createdAt: '2026-09-01T00:00:00Z',
              sizeBytes: 100,
              isCurrent: false,
              createdByLabel: 'Author',
              label,
            },
          ]}
        />,
      )
      await vi.waitFor(() => expect(host.querySelectorAll('a')).toHaveLength(2))
      await waitForBrowserLayout()
      const links = host.querySelectorAll('a')
      expect(links[1]!.textContent).toContain(
        bindI18n(locale).t('history.scheduledUpdate'),
      )
      expect(links[1]!.textContent).not.toContain('Author')
      expect(links[0]!.textContent).toContain('Human Author')
      expect(links[0]!.textContent).not.toContain(
        bindI18n(locale).t('history.scheduledUpdate'),
      )
      const line = Array.from(links[1]!.children).find(
        (node) => node.textContent === label,
      ) as HTMLElement
      expect(line.getBoundingClientRect().height).toBeGreaterThan(
        parseFloat(getComputedStyle(line).lineHeight),
      )
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth)
      expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth)
      await userEvent.tab()
      expect(document.activeElement).toBe(links[0])
      await userEvent.tab()
      expect(document.activeElement).toBe(links[1])
      await expect
        .element(page.getByRole('link', { name: new RegExp(label) }))
        .toHaveAttribute('href', '?version=v1')
      expect(links[0]!.textContent).not.toContain(label)
    },
  )
}

test.each(['light', 'dark'] as const)(
  'the Current badge on the displayed row keeps text contrast (%s)',
  async (theme) => {
    const previousTheme = document.documentElement.dataset.theme
    document.documentElement.dataset.theme = theme
    try {
      const host = document.createElement('div')
      host.className = 'bg-background p-4'
      host.style.width = '320px'
      document.body.appendChild(host)
      root = createRoot(host)
      root.render(
        <VersionRows
          locale="en"
          t={bindI18n('en').t}
          versions={[
            {
              id: 'v2',
              ordinal: 2,
              createdAt: '2026-09-01T00:00:00Z',
              sizeBytes: 100,
              isCurrent: true,
              isDisplayed: true,
            },
          ]}
        />,
      )
      await vi.waitFor(() =>
        expect(host.textContent).toContain(bindI18n('en').t('history.current')),
      )
      await waitForBrowserLayout()
      const results = await axe.run(host, { runOnly: ['color-contrast'] })
      expect(results.violations).toEqual([])
    } finally {
      if (previousTheme === undefined)
        delete document.documentElement.dataset.theme
      else document.documentElement.dataset.theme = previousTheme
    }
  },
)

test('a version that followed an official skill names it as official in plain text inside its row link', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <VersionRows
      locale="ja"
      t={bindI18n('ja').t}
      versions={[
        {
          id: 'v1',
          ordinal: 1,
          createdAt: '2026-09-01T00:00:00Z',
          sizeBytes: 100,
          isCurrent: true,
          skill: {
            kind: 'official',
            starter: 'dads',
            useHref: '/settings/skills',
          },
        },
      ]}
    />,
  )
  await expect
    .element(
      page.getByRole('link', {
        name: /公式スキル デジタル庁デザインシステム に沿って作成/,
      }),
    )
    .toHaveAttribute('href', '?')
  expect(host.textContent).toContain('公式 · デジタル庁')
  expect(host.querySelectorAll('a')).toHaveLength(1)
  expect(host.querySelectorAll('a a')).toHaveLength(0)
})
