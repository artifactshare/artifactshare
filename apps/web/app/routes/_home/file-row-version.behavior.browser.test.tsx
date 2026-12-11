import { afterEach, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { HomeUnopenedFiles } from './+components/home-unopened-files'
import { FileRow } from './+components/file-row'
import type { FileRowData } from '~/lib/file-row-data'
import { waitForBrowserLayout } from '~/test/browser-layout'
import '~/app.css'

vi.mock('./+hooks/use-file-labels', () => ({
  useFileLabels: () => ({
    owner: 'A deliberately long owner name for compact layout',
    modified: '2026-07-31',
    activity: 'Viewed',
    visibility: 'Workspace',
  }),
}))

const file: FileRowData = {
  id: 'home-compact-file',
  fileName: 'home-compact-file.html',
  derivedTitle:
    'A deliberately long home title that must wrap only twice in a compact row',
  titleOverride: null,
  artifactKind: 'html_page',
  ownerEmail: 'owner@example.com',
  ownerId: 'owner',
  ownerName: 'A deliberately long owner name for compact layout',
  ownerImage: null,
  ownerInitial: 'O',
  ownerIsExternal: false,
  registeredByMe: true,
  visibility: 'workspace',
  viewCount: 42,
  commentCount: 7,
  modifiedTime: '2026-07-31T11:00:00.000Z',
  projectName: 'Content-rich project',
}

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

test.each([390, 1280])(
  'My files distinguishes recent v2 from same-name v1 at %s px',
  async (width) => {
    await page.viewport(width, 800)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <RouterProvider
        router={createMemoryRouter([
          {
            path: '*',
            element: (
              <>
                {[2, 1].map((versionCount) => (
                  <FileRow
                    key={versionCount}
                    data={{
                      ...file,
                      id: `file-v${versionCount}`,
                      versionCount,
                      latestPublishedAt: '2026-07-31T00:00:00Z',
                      unreadCommentCount: 0,
                      commentCount: 0,
                    }}
                    richStats
                    now="2026-07-31T12:00:00Z"
                    display={{
                      versionDisplay: 'recent',
                      showOwner: false,
                      hideMobileOwner: true,
                      hideMobileVisibility: true,
                    }}
                  />
                ))}
              </>
            ),
          },
        ])}
      />,
    )
    await vi.waitFor(() =>
      expect(host.querySelectorAll('a[aria-label]')).toHaveLength(2),
    )
    await waitForBrowserLayout()
    const labels = [...host.querySelectorAll<HTMLElement>('span')].filter(
      (el) => el.textContent === 'Updated to v2' && !el.querySelector('span'),
    )
    expect(labels.filter((el) => el.checkVisibility())).toHaveLength(1)
    expect(host.textContent).not.toContain('Updated to v1')
    expect(host.querySelector('.bg-link.size-2')).toBeNull()
    expect(host.textContent).not.toContain('new comment')
  },
)

test.each([390, 1280])(
  'inline owner keeps motion on a separate mobile line at %s px',
  async (width) => {
    await page.viewport(width, 800)
    const host = document.createElement('div')
    host.style.containerType = 'inline-size'
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <RouterProvider
        router={createMemoryRouter([
          {
            path: '*',
            element: (
              <FileRow
                data={{
                  ...file,
                  projectName: null,
                  ownerIsExternal: true,
                  versionCount: 2,
                  latestPublishedAt: '2026-07-31T00:00:00Z',
                  unreadCommentCount: 2,
                }}
                homeCompact
                unreadBadges
                recencyPresentation="grouped"
                now="2026-07-31T12:00:00Z"
                display={{ inlineOwner: true, hideMobileOwner: true }}
              />
            ),
          },
        ])}
      />,
    )
    await vi.waitFor(() => expect(host.textContent).toContain('Updated to v2'))
    await waitForBrowserLayout()
    const motions = [...host.querySelectorAll<HTMLElement>('span')].filter(
      (el) =>
        el.textContent?.includes('Updated to v2') &&
        el.textContent.includes('2 new comments') &&
        ![...el.children].some((child) =>
          child.textContent?.includes('Updated to v2'),
        ) &&
        el.checkVisibility(),
    )
    expect(motions).toHaveLength(1)
    const motion = motions[0]
    const external = [...host.querySelectorAll<HTMLElement>('span')].find(
      (el) => el.textContent === 'External' && el.checkVisibility(),
    )!
    expect(external).toBeDefined()
    if (width === 390) {
      expect(motion!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        external.getBoundingClientRect().bottom,
      )
      expect(
        motion!.closest('[data-regression-responsive="mobile-only"]'),
      ).not.toBeNull()
      expect(getComputedStyle(motion!).gridColumn).toBe('span 2 / span 2')
    } else {
      expect(
        Math.abs(
          motion!.getBoundingClientRect().top -
            external.getBoundingClientRect().top,
        ),
      ).toBeLessThan(4)
    }
  },
)

test.each([
  { locale: 'en', total: 6, more: 'All my files (+1 unopened)' },
  { locale: 'en', total: 12, more: 'All my files (+7 unopened)' },
  { locale: 'ja', total: 6, more: 'すべて見る（ほかに未確認 1 件）' },
  { locale: 'ja', total: 12, more: 'すべて見る（ほかに未確認 7 件）' },
] as const)(
  '$locale unopened header stays on one line with total $total at 390 px',
  async ({ locale, total, more }) => {
    await page.viewport(390, 800)
    const host = document.createElement('div')
    host.style.width = '358px'
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <RouterProvider
        router={createMemoryRouter([
          {
            path: '*',
            element: (
              <LocaleProvider locale={locale}>
                <HomeUnopenedFiles
                  files={Array.from({ length: 5 }, (_, i) => ({
                    ...file,
                    id: `unopened-${i}`,
                  }))}
                  total={total}
                  error={false}
                  now="2026-07-31T12:00:00Z"
                />
              </LocaleProvider>
            ),
          },
        ])}
      />,
    )
    await vi.waitFor(() =>
      expect(host.querySelector('a[href="/files"]')).not.toBeNull(),
    )
    await waitForBrowserLayout()
    const link = host.querySelector<HTMLElement>('a[href="/files"]')!
    const heading = host.querySelector<HTMLElement>('h2')!
    expect(link.textContent).toBe(more)
    for (const element of [link, heading]) {
      expect(element.getBoundingClientRect().height).toBeLessThanOrEqual(
        parseFloat(getComputedStyle(element).lineHeight) + 1,
      )
    }
    expect(heading.getBoundingClientRect().right).toBeLessThanOrEqual(
      link.getBoundingClientRect().left,
    )
  },
)
