import { createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { waitForBrowserLayout } from '~/test/browser-layout'
import '~/app.css'
import Home from '../_public/($locale)/_home/index'
import Files from './_protected/files'
import type { FileRowData } from '~/lib/file-row-data'

const openUploadDialog = vi.fn()
const layoutContext = {
  signedIn: true,
  user: {
    id: 'u-owner',
    email: 'owner@example.com',
    name: 'Owner',
    image: null,
  },
  openUploadDialog,
  selfUploadEnabled: true,
}

vi.mock('~/services/db.server', () => ({ createDb: vi.fn() }))

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    useLocation: () => ({ hash: '', state: null }),
    useNavigate: () => vi.fn(),
    useNavigation: () => ({ state: 'idle' }),
    useOutletContext: () => layoutContext,
    useViewTransitionState: () => false,
  }
})

vi.mock('~/components/app/page-breadcrumb', () => ({
  PageBreadcrumb: ({ children, ...props }: { children: ReactNode }) =>
    createElement('nav', props, children),
}))

vi.mock('~/components/app/app-more-link', () => ({
  AppMoreLink: ({ children, to }: { children: ReactNode; to: string }) =>
    createElement('a', { href: to }, children),
}))

vi.mock('./+components/file-row-dialogs', () => ({
  FileRowDialogs: () => null,
  useFileRowActions: () => ({ active: null, close: vi.fn() }),
}))

vi.mock('./+hooks/use-bulk-actions', () => ({
  useBulkActions: () => ({}),
}))

vi.mock('./+components/bulk-bar', () => ({
  BulkBar: () => null,
}))

vi.mock('./+components/empty-state', () => ({
  EmptyState: ({
    showUploadAction = true,
    variant = 'files',
  }: {
    showUploadAction?: boolean
    variant?: 'files' | 'recent'
  }) =>
    createElement(
      'div',
      { 'data-testid': 'empty' },
      showUploadAction && variant === 'files'
        ? createElement('button', { type: 'button' }, 'Upload file')
        : null,
    ),
}))

vi.mock('~/hooks/use-viewer-calendar', () => ({
  useViewerCalendar: () => ({
    hydrated: true,
    timeZone: 'UTC',
    now: '2026-01-01T00:00:00.000Z',
  }),
}))

let root: Root | undefined

const recentFile: FileRowData = {
  id: 'recent-file',
  fileName: 'recent.html',
  derivedTitle: 'Recent file',
  titleOverride: null,
  artifactKind: 'html_page',
  ownerEmail: 'owner@example.com',
  ownerId: 'u-owner',
  ownerName: 'Owner',
  ownerImage: null,
  ownerInitial: 'O',
  ownerIsExternal: false,
  registeredByMe: true,
  visibility: 'private',
  viewCount: 0,
  commentCount: 0,
  modifiedTime: '2026-01-01T00:00:00.000Z',
}

const railFile: FileRowData = {
  ...recentFile,
  id: 'rail-file',
  fileName: 'rail-file.html',
  derivedTitle:
    'A deliberately long rail title that must remain inside the production column',
  viewCount: 123,
  commentCount: 45,
}

afterEach(() => {
  root?.unmount()
  root = undefined
  openUploadDialog.mockReset()
  document.body.replaceChildren()
})

async function mount(element: ReactNode) {
  const host = document.createElement('div')
  host.className = listMainClassName
  document.body.replaceChildren(host)
  root = createRoot(host)
  root.render(
    createElement(RouterProvider, {
      router: createMemoryRouter([{ path: '*', element }], {
        initialEntries: ['/'],
      }),
    }) as never,
  )
  await vi.waitFor(() => expect(host.querySelector('h1')).not.toBeNull())
  await waitForBrowserLayout()
  return {
    heading: host.querySelector('h1')!.getBoundingClientRect(),
    shellPadding: getComputedStyle(host).padding,
  }
}

function home(rows: FileRowData[] = []) {
  return createElement(Home, {
    loaderData: {
      signedIn: true,
      rail: {
        files: [railFile],
        projects: [
          {
            id: 'rail-project',
            name: 'A deliberately long project name for the Home rail',
            joined: true,
            fileCount: 123,
            newCount: 100,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        errors: { files: false, projects: false },
      },
      recent: {
        rows,
        relation: 'all',
        unread: false,
        total: 0,
        historyCardinality: 0,
        error: false,
        now: '2026-01-01T00:00:00.000Z',
      },
    },
  } as never)
}

function files() {
  return createElement(Files, {
    loaderData: { files: [], total: 0, page: 1, query: '' },
  } as never)
}

describe('home page shell spacing', () => {
  test('renders Home recents as a flat date rail with a one-line title', async () => {
    await page.viewport(390, 844)
    await mount(home([recentFile]))

    const row = document.querySelector<HTMLElement>('[data-slot="file-row"]')!
    const dateCell = row.querySelector<HTMLElement>('[data-recent-date-cell]')!
    const title = row.querySelector<HTMLElement>('[data-recent-title-box]')!
    expect(document.querySelector('[data-recent-date-heading]')).toBeNull()
    expect(document.querySelectorAll('[data-recent-hydrated]')).toHaveLength(1)
    expect(dateCell.textContent).toContain('Today')
    expect(getComputedStyle(dateCell).display).not.toBe('none')
    expect(getComputedStyle(title).whiteSpace).toBe('nowrap')
    expect(getComputedStyle(row).gridTemplateColumns.split(' ')).toHaveLength(3)
    const rail = document.querySelector<HTMLElement>('aside')!
    const grid = rail.parentElement!
    expect(rail.textContent).toContain('A deliberately long rail title')
    expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth)
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ')).toHaveLength(
      1,
    )

    await page.viewport(1440, 900)
    await waitForBrowserLayout()
    await vi.waitFor(() =>
      expect(getComputedStyle(row).gridTemplateColumns.split(' ')).toHaveLength(
        5,
      ),
    )
    expect(dateCell.textContent).toContain('Thu, Jan 1')
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ')).toHaveLength(
      2,
    )
    expect(rail.getBoundingClientRect().width).toBe(300)
    expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth)
  })

  test('renders an empty home without the retired feed', async () => {
    await mount(home())

    const rail = document.querySelector('aside')
    expect(rail).not.toBeNull()
    expect(document.querySelector('[data-testid="feed"]')).toBeNull()
    expect(getComputedStyle(rail!.parentElement!).display).toBe('grid')
    expect(document.querySelector('[data-testid="home-tabs"]')).toBeNull()
    expect(document.querySelector('[data-testid="empty"]')).not.toBeNull()
    expect(
      Array.from(document.querySelectorAll('button')).filter(
        (button) => button.textContent?.trim() === 'Add a file',
      ),
    ).toHaveLength(1)
  })

  test('keeps Home breadcrumb-free and aligns the Home and Files left edge', async () => {
    const homeLayout = await mount(home())

    expect(document.querySelector('nav[aria-label="Location"]')).toBeNull()
    expect(document.querySelectorAll('h1')).toHaveLength(1)

    const grid = document.querySelector('aside')?.parentElement as HTMLElement

    expect(getComputedStyle(grid).display).toBe('grid')
    expect(getComputedStyle(grid).padding).toBe('0px')
    expect(homeLayout.shellPadding).not.toBe('0px')

    root?.unmount()
    root = undefined
    const filesLayout = await mount(files())

    expect(homeLayout.heading.left).toBe(filesLayout.heading.left)
  })

  test('offers the same file-add action from Home and Files', async () => {
    await mount(home())

    const homeButton = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add a file',
    )
    expect(homeButton).toBeDefined()
    homeButton!.click()
    expect(openUploadDialog).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('button')).toHaveLength(1)

    root?.unmount()
    root = undefined
    await mount(files())

    const filesButton = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Add a file',
    )
    expect(filesButton).toBeDefined()
    filesButton!.click()
    expect(openUploadDialog).toHaveBeenCalledTimes(2)
    expect(document.querySelectorAll('button')).toHaveLength(1)
  })
})

test.each([1024, 1070, 1150, 1219, 1240, 1440])(
  'beside the left menu at %ipx, Home rows use the full list and nothing collides',
  async (width) => {
    await page.viewport(width, 900)
    const host = document.createElement('div')
    document.body.replaceChildren(host)
    root = createRoot(host)
    root.render(
      createElement(
        'div',
        { 'data-left-nav': true, className: 'tablet:flex' },
        createElement('div', { className: 'w-app-nav shrink-0' }),
        createElement(
          'div',
          { className: '@container/content min-w-0 flex-1' },
          createElement(
            'main',
            { className: listMainClassName },
            createElement(RouterProvider, {
              router: createMemoryRouter([
                { path: '*', element: home([recentFile]) },
              ]),
            }),
          ),
        ),
      ),
    )
    await vi.waitFor(() =>
      expect(host.querySelector('[data-slot="file-row"]')).not.toBeNull(),
    )
    await waitForBrowserLayout()
    const row = host.querySelector('[data-slot="file-row"]')!
    const lastControl = [...row.querySelectorAll('button')]
      .filter((button) => button.checkVisibility())
      .at(-1)!
    expect(
      row.getBoundingClientRect().right -
        lastControl.getBoundingClientRect().right,
    ).toBeLessThan(24)
    const grid = host.querySelector('aside')!.parentElement!
    expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth)
    const main = grid.firstElementChild!.getBoundingClientRect()
    for (const chip of host.querySelectorAll('nav a'))
      expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(
        main.right + 1,
      )
  },
)
