import { type ComponentProps } from 'react'
import { Window } from 'happy-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { FileRow } from './file-row'
import { fileTableHeadClassName } from './file-list-styles'

function parse(html: string) {
  const doc = new Window().document
  doc.body.innerHTML = html
  return doc.body
}

// A utility class that hides an element at a breakpoint is one token of a set,
// so ask whether the set holds it rather than matching the whole attribute.
function hasClass(body: ReturnType<typeof parse>, token: string) {
  return Array.from(body.querySelectorAll('*')).some((element) =>
    element.classList.contains(token),
  )
}

const copyButtonProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}))
const fileRowMenuProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}))
const copyShareableUrlMock = vi.hoisted(() => vi.fn())
const sharingSignal = vi.hoisted(() => new AbortController().signal)

vi.mock('react-router', async () => {
  const actual =
    await vi.importActual<typeof import('react-router')>('react-router')
  return { ...actual, useViewTransitionState: () => false }
})

vi.mock('../+hooks/use-file-labels', () => ({
  useFileLabels: () => ({
    owner: 'Alice',
    modified: '2026-07-29',
    activity: 'Viewed',
    visibility: 'Public',
  }),
}))
vi.mock('~/hooks/use-t', () => ({
  useT: () => ({
    t: (key: string, vars: Record<string, string | number> = {}) => {
      if (vars.version != null) return `${key}:${vars.version}`
      if (vars.count != null) return `${key}:${vars.count}`
      return key
    },
    tPlural: (
      key: string,
      n: number,
      vars: Record<string, string | number> = {},
    ) => `${key}${n === 1 ? 'One' : 'Other'}:${vars.count ?? n}`,
  }),
}))
vi.mock('~/components/app/author-avatar', () => ({
  AuthorAvatar: () => <span>avatar</span>,
}))
vi.mock('~/components/app/ext-tag', () => ({
  ExtTag: () => <span>external</span>,
}))
vi.mock('~/components/app/file-type-icon', () => ({
  FileTypeIcon: () => <span>icon</span>,
}))
vi.mock('~/components/app/visibility-chip', () => ({
  VisibilityChip: () => <span>visibility</span>,
}))
vi.mock('./copy-url-button', () => ({
  CopyUrlButton: (props: Record<string, unknown>) => {
    copyButtonProps.current = props
    return <span>copy</span>
  },
  copyShareableUrl: copyShareableUrlMock,
}))
vi.mock('./file-row-menu', async () => {
  const actual =
    await vi.importActual<typeof import('./file-row-menu')>('./file-row-menu')
  const ActualFileRowMenu = actual.FileRowMenu
  return {
    FileRowMenu: (props: Record<string, unknown>) => {
      fileRowMenuProps.current = props
      return (
        <ActualFileRowMenu
          {...(props as ComponentProps<typeof ActualFileRowMenu>)}
        />
      )
    },
  }
})
vi.mock('~/hooks/use-sharing-recovery-signal', () => ({
  useSharingRecoverySignal: (scope: string | null) =>
    scope === null ? undefined : sharingSignal,
}))

const data = {
  id: 'abc',
  fileName: 'photo.png',
  derivedTitle: null,
  titleOverride: null,
  renderType: 'md',
  visibility: 'link',
  ownerId: 'user',
  ownerImage: null,
  ownerInitial: 'A',
  ownerIsExternal: false,
  ownerEmail: 'alice@example.com',
  ownerName: 'Alice',
  registeredByMe: true,
  viewCount: 0,
  commentCount: 0,
  projectName: null,
  modifiedTime: '2026-07-29T00:00:00.000Z',
} as const

describe('FileRow', () => {
  test.each([
    [false, 'grid-cols-[minmax(280px,1fr)_112px_90px_120px_36px]', false],
    [
      true,
      'grid-cols-[minmax(280px,1fr)_112px_90px_120px_minmax(120px,0.35fr)_36px]',
      true,
    ],
  ])(
    'keeps the %s column definition and cells aligned',
    (showOwner, columns, hasOwner) => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <FileRow data={data} display={{ showOwner }} />
        </MemoryRouter>,
      )
      expect(html).toContain(columns)
      expect(html).toContain('2026-07-29')
      expect(
        (html.match(/data-regression-responsive="desktop-only"/g) ?? []).length,
      ).toBe(hasOwner ? 3 : 2)
    },
  )
})

describe('file table header', () => {
  test('carries no grid column definition of its own', () => {
    // The caller pairs fileTableHeadClassName with fileTableColumns or
    // filesTableColumns; a second definition here would fight the rows.
    expect(fileTableHeadClassName).not.toContain('grid-cols-')
  })

  test('shows a contextual workspace beside a project name only when supplied', () => {
    const crossWorkspace = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...data,
            projectName: 'A very long project name',
            contextualWorkspaceLabel: 'A very long workspace name',
          }}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(crossWorkspace).toContain('A very long project name')
    expect(crossWorkspace).toContain('A very long workspace name')
    expect(crossWorkspace).toContain('text-faint')

    const sameWorkspace = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, projectName: 'A very long project name' }}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(sameWorkspace).not.toContain('A very long workspace name')
  })
})

describe('FileRow row actions', () => {
  test('threads the owner visibility action into direct and menu copy paths', () => {
    const onAction = vi.fn()
    renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, isOwner: true }}
          onAction={onAction}
          display={{ showOwner: false, menuEnabled: true }}
        />
      </MemoryRouter>,
    )

    const directOpen = copyButtonProps.current?.onOpenSharing as () => void
    directOpen()
    expect(onAction).toHaveBeenCalledWith('visibility')
    expect(copyButtonProps.current?.sharingActionSignal).toBe(sharingSignal)

    const menuCopy = fileRowMenuProps.current?.onCopyUrl as () => void
    menuCopy()
    const options = copyShareableUrlMock.mock.calls.at(-1)?.[3]
    options.onOpenSharing()
    expect(onAction).toHaveBeenCalledTimes(2)
    expect(onAction).toHaveBeenLastCalledWith('visibility')
    expect(options.sharingActionSignal).toBe(sharingSignal)
  })

  test('does not expose a visibility recovery action on a non-owner row', () => {
    renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, isOwner: false }}
          onAction={vi.fn()}
          display={{ showOwner: false, menuEnabled: true }}
        />
      </MemoryRouter>,
    )

    expect(copyButtonProps.current?.onOpenSharing).toBeUndefined()
    const menuCopy = fileRowMenuProps.current?.onCopyUrl as () => void
    menuCopy()
    expect(
      copyShareableUrlMock.mock.calls.at(-1)?.[3].onOpenSharing,
    ).toBeUndefined()
  })

  test('menuEnabled widens the action column and shows the kebab', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={data}
          display={{ showOwner: false, menuEnabled: true }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain(
      'grid-cols-[minmax(280px,1fr)_112px_90px_120px_76px]',
    )
    expect(html).toContain('vw.more')
  })

  test('the default action zone keeps copy-only behavior without a hover preview', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={data} display={{ showOwner: false }} />
      </MemoryRouter>,
    )
    expect(html).not.toContain('vw.more')
    expect(html).not.toContain('hover-card-trigger')
  })

  test('lost-access rows render neither copy nor menu', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, lostAccess: true }}
          display={{ showOwner: false, menuEnabled: true }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('vw.more')
    expect(html).not.toContain('copy')
  })
})

describe('FileRow unread motion layout', () => {
  test.each([false, true])(
    'inline owner puts motion in a separate mobile row (compact: %s)',
    (homeCompact) => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <FileRow
            data={{ ...data, unreadCommentCount: 2 }}
            homeCompact={homeCompact}
            unreadBadges
            now="2026-07-29T00:00:00.000Z"
            display={{ inlineOwner: true, hideMobileOwner: true }}
          />
        </MemoryRouter>,
      )
      const body = parse(html)
      const mobile = body.querySelector(
        '[data-regression-responsive="mobile-only"]',
      )!
      const motion = Array.from(mobile.querySelectorAll('span')).find(
        (element) => element.textContent === 'row.newCommentsOther:2',
      )
      expect(motion?.classList.contains('truncate')).toBe(true)
      // The desktop subline stands down at narrow widths so only the mobile
      // meta row remains; compact home hides it one breakpoint earlier.
      expect(
        hasClass(
          body,
          homeCompact
            ? '@max-[theme(--breakpoint-stack)]:hidden'
            : 'max-wide:hidden',
        ),
      ).toBe(true)
    },
  )

  test('the desktop subline hides at narrow widths so the mobile meta row is not duplicated', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, unreadCommentCount: 1 }}
          unreadBadges
          now="2026-07-29T00:00:00.000Z"
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(hasClass(parse(html), 'max-wide:hidden')).toBe(true)
  })
})

describe('FileRow richStats', () => {
  test('rich shows the view count even at zero and hides zero comments', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={data} richStats display={{ showOwner: false }} />
      </MemoryRouter>,
    )
    expect(html).toContain('card.viewCount')
    expect(html).not.toContain('card.commentCount')
    expect(html).toContain('2026-07-29')
  })

  test('rich keeps the view count on the mobile-only meta row', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={data} richStats display={{ showOwner: false }} />
      </MemoryRouter>,
    )
    const mobile = html.split('data-regression-responsive="mobile-only"')[1]
    expect(mobile).toContain('card.viewCount')
  })

  test('without richStats the compact joined string remains', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={data} display={{ showOwner: false }} />
      </MemoryRouter>,
    )
    expect(html).toContain('Viewed')
    expect(html).not.toContain('card.viewCount')
  })

  test('rich shows comment count when above zero', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...data, commentCount: 3 }}
          richStats
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('card.commentCount')
  })
})

const motionNow = '2026-07-29T12:00:00.000Z'

const motionBase = {
  ...data,
  versionCount: 3,
  latestPublishedAt: '2026-07-28T00:00:00.000Z',
}

describe('FileRow unreadBadges', () => {
  test('does not render unread owner motion or preview for own files', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...motionBase,
            latestUnreadComment: {
              id: 'c',
              authorId: 'other',
              authorName: 'Other',
              authorImage: null,
              body: 'hidden',
              createdAt: motionNow,
            },
          }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('hidden「')
    expect(html).not.toContain('row.newComment')
  })

  test('renders latest unread comment preview and remaining count', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...motionBase,
            unreadCommentCount: 3,
            unreadCommentRemainingCount: 2,
            latestUnreadComment: {
              id: 'comment-1',
              authorId: 'author-1',
              authorName: 'Bob',
              authorImage: null,
              body: 'A long comment https://example.com/a very long continuation',
              createdAt: '2026-07-29T11:00:00.000Z',
            },
          }}
          unreadBadges
          recencyPresentation="grouped-with-preview"
          now={motionNow}
          display={{ showOwner: false, inlineOwner: true }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('row.newComment')
    expect(html).toContain('Bob</span>: A long comment')
    expect(html).toContain('row.moreComments:2')
    expect(html).toContain('line-clamp-2')
  })

  test('does not render preview when comment body is unavailable', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...motionBase, unreadCommentCount: 2 }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('row.newComment</span>')
    expect(html).toContain('row.newCommentsOther:2')
  })

  test('hides row-level modified time when a day heading owns recency', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={motionBase} recencyPresentation="grouped" />
      </MemoryRouter>,
    )
    expect(html).not.toContain('2026-07-29')
  })

  test('shows unread dot and aria-label when there is unread motion', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...motionBase,
            unreadVersionCount: 1,
          }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('bg-link size-2')
    expect(html).toContain('aria-label="photo.png · row.unread"')
  })

  test('hides dot and unread aria suffix when there is no unread motion', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...motionBase, unreadVersionCount: 0, unreadCommentCount: 0 }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('bg-link size-2')
    expect(html).toContain('aria-label="photo.png"')
  })

  test('shows plural new-comment copy for three unread comments', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...motionBase, unreadCommentCount: 3 }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('row.newCommentsOther:3')
  })

  test('caps unread comment label at 99+', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{ ...motionBase, unreadCommentCount: 100 }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('row.newCommentsOther:99+')
  })

  test('shows version badge within seven days even with zero unread', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...motionBase,
            unreadVersionCount: 0,
            unreadCommentCount: 0,
          }}
          unreadBadges
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('project.versionBadge:3')
  })

  test('does not show unread UI when unreadBadges is omitted', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow
          data={{
            ...motionBase,
            unreadVersionCount: 2,
            unreadCommentCount: 5,
          }}
          now={motionNow}
          display={{ showOwner: false }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('bg-link size-2')
    expect(html).not.toContain('row.unread')
    expect(html).not.toContain('row.newComments')
    expect(html).not.toContain('project.versionBadge')
  })
})

describe('My files recent version facts', () => {
  test.each([
    [2, '2026-07-29T00:00:00Z', true],
    [2, '2026-07-22T00:00:00Z', true],
    [2, '2026-07-21T23:59:59Z', false],
    [1, '2026-07-29T00:00:00Z', false],
    [2, null, false],
    [2, 'invalid', false],
  ])(
    'version %s published %s eligible=%s',
    (versionCount, latestPublishedAt, eligible) => {
      const render = (versionDisplay?: 'with-unread' | 'recent') =>
        renderToStaticMarkup(
          <MemoryRouter>
            <FileRow
              data={{
                ...data,
                versionCount,
                latestPublishedAt,
                unreadCommentCount: 0,
              }}
              now="2026-07-29T00:00:00Z"
              display={{
                versionDisplay: versionDisplay,
                hideMobileOwner: true,
                showOwner: false,
              }}
            />{' '}
          </MemoryRouter>,
        )
      const html = render('recent')
      expect(html.includes('project.versionBadge:2')).toBe(eligible)
      expect(html).not.toContain('bg-link size-2')
      expect(html).not.toContain('recent.newComments')
      expect(render('with-unread')).not.toContain('project.versionBadge:2')
      expect(render()).not.toContain('project.versionBadge:2')
    },
  )
})

test('unopened marker appears visibly and in the file link name only with evidence', () => {
  for (const isUnopened of [true, false, undefined]) {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <FileRow data={{ ...data, isUnopened }} />
      </MemoryRouter>,
    )
    if (isUnopened) {
      expect(html).toMatch(/aria-label="[^"]*row.unopened/)
      expect(html).toContain('>row.unopened</span>')
    } else expect(html).not.toContain('row.unopened')
  }
})
