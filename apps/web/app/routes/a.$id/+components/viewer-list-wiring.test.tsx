// @vitest-environment happy-dom
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub, Link, Outlet, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode, RefObject } from 'react'
import { ViewerShell, type ViewerShellArtifact } from './viewer-shell'
import { ViewerListPanel } from './viewer-list-panel'
import { restoreViewerPanelFocus } from './viewer-dom'

vi.mock('@artifactshare/ui/sheet', () => ({
  Sheet: ({
    open,
    children,
  }: {
    open?: boolean
    children?: ReactNode
    modal?: boolean
    onOpenChange?: (open: boolean) => void
  }) => (
    <div data-sheet data-open={String(open === true)}>
      {open ? children : null}
    </div>
  ),
  SheetContent: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  SheetHeader: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  SheetTitle: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetClose: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

vi.mock('./comment-panel', () => ({
  CommentPanel: ({
    open,
    onOpenChange,
    returnFocusRef,
    collapsedFallbackRef,
    topbarCollapsed = false,
  }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    returnFocusRef?: RefObject<HTMLElement | null>
    collapsedFallbackRef?: RefObject<HTMLElement | null>
    topbarCollapsed?: boolean
  }) => {
    const wasOpenRef = React.useRef(open)
    React.useEffect(() => {
      if (wasOpenRef.current && !open) {
        restoreViewerPanelFocus({
          returnFocusRef,
          collapsedFallbackRef,
          topbarCollapsed,
        })
      }
      wasOpenRef.current = open
    }, [collapsedFallbackRef, open, returnFocusRef, topbarCollapsed])
    return (
      <div data-testid="comment-panel" data-open={String(open)}>
        {open ? (
          <button
            type="button"
            data-testid="comment-panel-close"
            onClick={() => onOpenChange(false)}
          />
        ) : null}
      </div>
    )
  },
}))

vi.mock('./sandbox-frame', () => ({
  SandboxFrame: ({
    children,
    canViewEnvironmentDiagnostics,
    renderType,
  }: {
    children?: ReactNode
    canViewEnvironmentDiagnostics: boolean
    renderType: string
  }) => (
    <div
      data-testid="sandbox-frame"
      data-diagnostics={String(canViewEnvironmentDiagnostics)}
      data-render-type={renderType}
    >
      {children}
    </div>
  ),
}))

vi.mock('./history-panel', () => ({
  HistoryPanel: ({
    open,
    onOpenChange,
    returnFocusRef,
    collapsedFallbackRef,
    topbarCollapsed = false,
  }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    returnFocusRef?: RefObject<HTMLElement | null>
    collapsedFallbackRef?: RefObject<HTMLElement | null>
    topbarCollapsed?: boolean
  }) => {
    const wasOpenRef = React.useRef(open)
    React.useEffect(() => {
      if (wasOpenRef.current && !open) {
        restoreViewerPanelFocus({
          returnFocusRef,
          collapsedFallbackRef,
          topbarCollapsed,
        })
      }
      wasOpenRef.current = open
    }, [collapsedFallbackRef, open, returnFocusRef, topbarCollapsed])
    return (
      <div data-testid="history-panel" data-open={String(open)}>
        {open ? (
          <button
            type="button"
            data-testid="history-panel-close"
            onClick={() => onOpenChange(false)}
          />
        ) : null}
      </div>
    )
  },
  VersionWidget: ({
    hidden,
    onOpenHistory,
    onCommentsOpen,
  }: {
    hidden?: boolean
    onOpenHistory?: (returnFocusTo?: HTMLElement | null) => void
    onCommentsOpen?: (returnFocusTo?: HTMLElement | null) => void
  }) => (
    <div data-testid="version-widget" hidden={hidden}>
      <button
        type="button"
        data-testid="widget-open-history"
        onClick={() => onOpenHistory?.(null)}
      />
      <button
        type="button"
        data-testid="widget-open-comments"
        onClick={() => onCommentsOpen?.(null)}
      />
    </div>
  ),
}))

vi.mock('./inline-comment-popover', () => ({
  InlineCommentPopover: ({
    onOpenConversation,
  }: {
    onOpenConversation?: (threadId: string) => void
  }) => (
    <button
      type="button"
      data-testid="inline-open-conversation"
      onClick={() => onOpenConversation?.('thread-1')}
    />
  ),
}))

vi.mock('@artifactshare/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    ...props
  }: {
    children: ReactNode
    onSelect?: (event: Event) => void
  } & Record<string, unknown>) => (
    <button
      type="button"
      {...props}
      onClick={() => onSelect?.(new Event('select'))}
    >
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => (
    <span>{children}</span>
  ),
  DropdownMenuSeparator: () => <hr />,
}))

vi.mock('@artifactshare/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}))

vi.mock('~/components/app/avatar-menu', () => ({
  AvatarMenu: ({
    accessRequestsOpen,
    onAccessRequestsOpenChange,
  }: {
    accessRequestsOpen?: boolean
    onAccessRequestsOpenChange?: (open: boolean) => void
  }) => (
    <div data-testid="access-requests" data-open={String(accessRequestsOpen)}>
      <button
        type="button"
        data-testid="open-access-requests"
        onClick={() => onAccessRequestsOpenChange?.(true)}
      >
        Account
      </button>
      <button
        type="button"
        data-testid="close-access-requests"
        onClick={() => onAccessRequestsOpenChange?.(false)}
      >
        Close account
      </button>
    </div>
  ),
}))

vi.mock('~/components/app/analytics-consent-provider', () => ({
  useAnalyticsConsent: () => ({
    openBanner: vi.fn(),
    setCommentPanelOpen: vi.fn(),
  }),
}))

class FakeWebSocket {
  static OPEN = 1
  readyState = 0
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

function artifactFixture(id = 's1'): ViewerShellArtifact {
  return {
    id,
    artifactKind: 'html_page' as const,
    storageKey: `${id}/index.html`,
    name: 'demo.html',
    derivedTitle: 'Demo',
    titleOverride: null,
    ownerId: 'owner-1',
    ownerName: 'Owner',
    ownerEmail: 'owner@example.com',
    ownerImage: null,
    ownerInitial: 'O',
    viewCount: 7,
    canReplaceFile: false,
    canChangeVisibility: false,
    currentVersionId: 'v1',
    versions: [],
    comments: [],
    showViewerListMetaEntry: true,
    viewerListCount: 2,
  }
}

const user = {
  id: 'viewer-1',
  email: 'viewer@example.com',
  name: 'Viewer',
  image: null,
  initial: 'V',
}

function LocationProbe() {
  const location = useLocation()
  return (
    <>
      <output data-testid="location-search">{location.search}</output>
      <Link
        data-testid="access-request-link"
        to="/a/s1?access-request=request-2"
      >
        Access request
      </Link>
    </>
  )
}

describe('viewer list wiring in ViewerShell', () => {
  let root: Root
  let container: HTMLDivElement
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolve(
            new Response(
              JSON.stringify({
                viewers: [],
                nextCursor: null,
                totalViewers: 0,
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              },
            ),
          )
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    root.unmount()
    container.remove()
    vi.unstubAllGlobals()
  })

  function renderShell({
    artifact = artifactFixture(),
    viewer = user as typeof user | null,
    initialEntry = `/a/${artifact.id}`,
  }: {
    artifact?: ViewerShellArtifact
    viewer?: typeof user | null
    initialEntry?: string
  } = {}) {
    const Stub = createRoutesStub([
      {
        id: 'root',
        path: '/',
        loader: () => ({ locale: 'en' }),
        Component: () => (
          <>
            <LocationProbe />
            <Outlet />
          </>
        ),
        children: [
          {
            path: 'a/:id',
            Component: () => (
              <ViewerShell
                artifact={artifact}
                user={viewer}
                renderType="html"
                sandboxUrl="https://sandbox.example/frame"
                bundlePaths={[]}
              />
            ),
          },
        ],
      },
    ])
    return React.act(async () => {
      root.render(<Stub initialEntries={[initialEntry]} />)
    })
  }

  it.each([
    { signedIn: false, owner: false, editor: false, expected: false },
    { signedIn: false, owner: true, editor: true, expected: false },
    { signedIn: true, owner: false, editor: false, expected: false },
    { signedIn: true, owner: true, editor: false, expected: true },
    { signedIn: true, owner: false, editor: true, expected: true },
  ])(
    'wires raw diagnostics permissions on historical versions: %j',
    async ({ signedIn, owner, editor, expected }) => {
      await renderShell({
        viewer: signedIn ? user : null,
        artifact: {
          ...artifactFixture(),
          isHistoricalVersion: true,
          ownerId: owner ? user.id : 'owner-1',
          canChangeVisibility: owner,
          canReplaceFile: editor,
        },
      })
      const frame = container.querySelector('[data-testid="sandbox-frame"]')!
      expect(frame.getAttribute('data-diagnostics')).toBe(String(expected))
      expect(frame.getAttribute('data-render-type')).toBe('html')
    },
  )

  it('offers no transcript on a file without a meeting', async () => {
    await renderShell({ initialEntry: '/a/s1?panel=transcript' })
    expect(container.textContent).not.toContain('Transcript')
  })

  it('opens the transcript from a link and toggles it from the toolbar', async () => {
    await renderShell({
      artifact: {
        ...artifactFixture(),
        meeting: {
          transcript: [
            { start: 0, speaker: 'Me', text: 'First line' },
            { start: 65, speaker: 'Me', text: 'Second line' },
          ],
          notes: 'Next: Tuesday',
        },
      },
      initialEntry: '/a/s1?panel=transcript',
    })
    expect(container.textContent).toContain('Second line')
    expect(container.textContent).toContain('1:05')
    expect(container.textContent).toContain('Next: Tuesday')

    const toggle = [...container.querySelectorAll('button')].find(
      (button) =>
        button.textContent === 'Transcript' &&
        button.hasAttribute('aria-expanded'),
    )!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await React.act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('Second line')
    await React.act(async () => toggle.click())
    expect(container.textContent).toContain('Second line')
  })

  function entryButton(): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>(
      '[data-viewer-list-entry]',
    )
    if (!button) throw new Error('viewer list entry button not found')
    return button
  }

  function viewerListSheet(): HTMLElement {
    const sheet = container.querySelector<HTMLElement>('[data-sheet]')
    if (!sheet) throw new Error('viewer list sheet not found')
    return sheet
  }

  function commentPanel(): HTMLElement {
    const panel = container.querySelector<HTMLElement>(
      '[data-testid="comment-panel"]',
    )
    if (!panel) throw new Error('comment panel stub not found')
    return panel
  }

  function historyPanel(): HTMLElement {
    const panel = container.querySelector<HTMLElement>(
      '[data-testid="history-panel"]',
    )
    if (!panel) throw new Error('history panel stub not found')
    return panel
  }

  function click(element: HTMLElement) {
    return React.act(async () => {
      element.click()
    })
  }

  it('meta entry toggles the panel and aria-expanded follows the open state', async () => {
    await renderShell()
    expect(entryButton().getAttribute('aria-expanded')).toBe('false')
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('true')
    expect(entryButton().getAttribute('aria-expanded')).toBe('true')
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('false')
    expect(entryButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('menu item opens the panel and aria-expanded is origin independent', async () => {
    await renderShell()
    const menuItem = container.querySelector<HTMLButtonElement>(
      '[data-viewer-list-menu-item]',
    )
    expect(menuItem).not.toBeNull()
    await click(menuItem!)
    expect(viewerListSheet().dataset.open).toBe('true')
    expect(entryButton().getAttribute('aria-expanded')).toBe('true')
    // Clicking the meta entry while open (from the menu) closes the panel.
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('fetches the list on each open and not while closed', async () => {
    await renderShell()
    const viewerCalls = () =>
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes('/viewers'),
      ).length
    expect(viewerCalls()).toBe(0)
    await click(entryButton())
    expect(viewerCalls()).toBe(1)
    await click(entryButton())
    await click(entryButton())
    expect(viewerCalls()).toBe(2)
  })

  it('opening comments from the topbar closes the viewer list', async () => {
    await renderShell()
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('true')
    const commentsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comments"]',
    )
    expect(commentsButton).not.toBeNull()
    await click(commentsButton!)
    expect(commentPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('opening the viewer list closes the comment panel (bidirectional)', async () => {
    await renderShell()
    const commentsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comments"]',
    )
    await click(commentsButton!)
    expect(commentPanel().dataset.open).toBe('true')
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('true')
    expect(commentPanel().dataset.open).toBe('false')
  })

  it('a comment deep link opens comments, and reopening the viewer list closes them', async () => {
    await renderShell({ initialEntry: '/a/s1?comment=thread-1' })
    expect(commentPanel().dataset.open).toBe('true')
    await click(entryButton())
    expect(commentPanel().dataset.open).toBe('false')
    expect(viewerListSheet().dataset.open).toBe('true')
  })

  it('opening comments from the version widget closes the viewer list', async () => {
    await renderShell()
    await click(entryButton())
    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="widget-open-comments"]',
      )!,
    )
    expect(commentPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('opening the conversation from the inline popover closes the viewer list', async () => {
    await renderShell()
    await click(entryButton())
    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="inline-open-conversation"]',
      )!,
    )
    expect(commentPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('opening history from the version widget closes the viewer list', async () => {
    await renderShell()
    await click(entryButton())
    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="widget-open-history"]',
      )!,
    )
    expect(historyPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('opening access requests closes every viewer side panel', async () => {
    await renderShell()
    const commentsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comments"]',
    )!
    await click(commentsButton)
    expect(commentPanel().dataset.open).toBe('true')

    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="open-access-requests"]',
      )!,
    )
    expect(commentPanel().dataset.open).toBe('false')
    expect(historyPanel().dataset.open).toBe('false')
    expect(viewerListSheet().dataset.open).toBe('false')
  })

  it('opening another viewer panel closes access requests', async () => {
    await renderShell()
    const accessRequests = container.querySelector<HTMLElement>(
      '[data-testid="access-requests"]',
    )!
    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="open-access-requests"]',
      )!,
    )
    expect(accessRequests.dataset.open).toBe('true')

    await click(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Comments"]',
      )!,
    )
    expect(commentPanel().dataset.open).toBe('true')
    expect(accessRequests.dataset.open).toBe('false')
  })

  it('clears an access-request deep link when another panel opens', async () => {
    await renderShell({ initialEntry: '/a/s1?access-request=request-1' })
    const accessRequests = container.querySelector<HTMLElement>(
      '[data-testid="access-requests"]',
    )!
    expect(accessRequests.dataset.open).toBe('true')

    await click(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Comments"]',
      )!,
    )

    expect(accessRequests.dataset.open).toBe('false')
    expect(
      container.querySelector('[data-testid="location-search"]')?.textContent,
    ).toBe('')
  })

  it('opens access requests when an access-request link arrives while mounted', async () => {
    await renderShell()
    const accessRequests = () =>
      container.querySelector<HTMLElement>('[data-testid="access-requests"]')!
    expect(accessRequests().dataset.open).toBe('false')

    await click(
      container.querySelector<HTMLAnchorElement>(
        '[data-testid="access-request-link"]',
      )!,
    )

    await vi.waitFor(() => expect(accessRequests().dataset.open).toBe('true'))
  })

  it('clears an access-request deep link when its panel closes', async () => {
    await renderShell({ initialEntry: '/a/s1?access-request=request-1' })

    await click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="close-access-requests"]',
      )!,
    )

    expect(
      container.querySelector('[data-testid="location-search"]')?.textContent,
    ).toBe('')
  })

  it('does not restore an access-request deep link while consuming a comment deep link', async () => {
    await renderShell({
      initialEntry: '/a/s1?access-request=request-1&comment=thread-1',
    })

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="location-search"]')?.textContent,
      ).toBe('')
    })
    expect(commentPanel().dataset.open).toBe('true')
  })

  it('returns focus to the meta entry when the panel closes', async () => {
    await renderShell()
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('true')
    await click(entryButton())
    expect(document.activeElement).toBe(entryButton())
  })

  it('does not steal focus when opening comments force-closes the panel', async () => {
    await renderShell()
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('true')
    const commentsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Comments"]',
    )
    expect(commentsButton).not.toBeNull()
    // The comments flow moves focus (here: to the trigger, standing in for
    // wherever the opening panel puts it); the forced close must leave it.
    await React.act(async () => {
      commentsButton!.focus()
      commentsButton!.click()
    })
    expect(commentPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
    expect(document.activeElement).toBe(commentsButton)
    expect(document.activeElement).not.toBe(entryButton())
  })

  it('does not steal focus when opening history force-closes the panel', async () => {
    await renderShell()
    await click(entryButton())
    const historyButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="widget-open-history"]',
    )
    expect(historyButton).not.toBeNull()
    await React.act(async () => {
      historyButton!.focus()
      historyButton!.click()
    })
    expect(historyPanel().dataset.open).toBe('true')
    expect(viewerListSheet().dataset.open).toBe('false')
    expect(document.activeElement).toBe(historyButton)
    expect(document.activeElement).not.toBe(entryButton())
  })

  it('hides the version widget while the chrome is collapsed', async () => {
    await renderShell()
    const versionWidget = container.querySelector<HTMLElement>(
      '[data-testid="version-widget"]',
    )
    expect(versionWidget?.hidden).toBe(false)
    const collapseToggle = container.querySelector<HTMLButtonElement>(
      'button[aria-controls="viewer-topbar"]',
    )
    expect(collapseToggle).not.toBeNull()
    await click(collapseToggle!)
    expect(versionWidget?.hidden).toBe(true)
    await click(collapseToggle!)
    expect(versionWidget?.hidden).toBe(false)
  })

  it.each([
    ['history', 'widget-open-history', 'history-panel-close'],
    ['comments', 'widget-open-comments', 'comment-panel-close'],
  ])(
    'returns focus to the chrome toggle after collapsing an open %s panel',
    async (_panel, openTestId, closeTestId) => {
      await renderShell()
      const openButton = container.querySelector<HTMLButtonElement>(
        `[data-testid="${openTestId}"]`,
      )
      const collapseToggle = container.querySelector<HTMLButtonElement>(
        'button[aria-controls="viewer-topbar"]',
      )
      expect(openButton).not.toBeNull()
      expect(collapseToggle).not.toBeNull()
      await click(openButton!)
      await click(collapseToggle!)
      const closeButton = container.querySelector<HTMLButtonElement>(
        `[data-testid="${closeTestId}"]`,
      )
      expect(closeButton).not.toBeNull()
      await click(closeButton!)
      expect(document.activeElement).toBe(collapseToggle)
    },
  )

  it('skips focus return while the chrome is collapsed', async () => {
    await renderShell()
    await click(entryButton())
    const collapseToggle = container.querySelector<HTMLButtonElement>(
      'button[aria-controls="viewer-topbar"]',
    )
    expect(collapseToggle).not.toBeNull()
    await click(collapseToggle!)
    await click(entryButton())
    expect(viewerListSheet().dataset.open).toBe('false')
    expect(document.activeElement).not.toBe(entryButton())
  })
})

describe('ViewerListPanel focus return', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    root.unmount()
    container.remove()
  })

  let setOpen: (open: boolean) => void

  function mountPanel(
    returnFocusRef: RefObject<HTMLElement | null>,
    closeReason?: 'user' | 'forced' | null,
  ) {
    function Harness() {
      const [open, set] = React.useState(true)
      setOpen = set
      return (
        <ViewerListPanel
          open={open}
          onOpenChange={set}
          rows={[]}
          totalViewers={0}
          status="loaded"
          loadingMore={false}
          nextCursor={null}
          onLoadMore={() => {}}
          onRetry={() => {}}
          returnFocusRef={returnFocusRef}
          closeReason={open ? null : closeReason}
        />
      )
    }
    const Stub = createRoutesStub([
      {
        id: 'root',
        path: '/',
        loader: () => ({ locale: 'en' }),
        Component: Harness,
      },
    ])
    return React.act(async () => {
      root.render(<Stub initialEntries={['/']} />)
    })
  }

  function closePanel() {
    return React.act(async () => {
      setOpen(false)
    })
  }

  it('returns focus to a connected trigger element', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const ref = { current: trigger as HTMLElement | null }
    await mountPanel(ref)
    await closePanel()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('skips focus return on a forced close (exclusivity / artifact switch)', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const ref = { current: trigger as HTMLElement | null }
    await mountPanel(ref, 'forced')
    await closePanel()
    expect(document.activeElement).not.toBe(trigger)
    trigger.remove()
  })

  it('skips focus return when the trigger is no longer connected', async () => {
    const trigger = document.createElement('button')
    // Never attached to the document: simulates the artifact-switch case
    // where the recorded trigger has been unmounted.
    const ref = { current: trigger as HTMLElement | null }
    await mountPanel(ref)
    await closePanel()
    expect(document.activeElement).not.toBe(trigger)
  })
})
