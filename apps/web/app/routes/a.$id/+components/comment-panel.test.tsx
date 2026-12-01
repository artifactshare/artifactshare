// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { act, useState, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { CommentThreadView } from '~/lib/comments'
import { messageCursor } from '~/lib/comment-cursor'
import en from '~/i18n/en.json'
import ja from '~/i18n/ja.json'
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useRevalidator: () => ({ revalidate: vi.fn() }),
}))
const locale = vi.hoisted(() => ({ value: 'en' as 'en' | 'ja' }))
afterEach(() => {
  locale.value = 'en'
})
vi.mock('~/hooks/use-t', () => ({
  useT: () => ({
    locale: locale.value,
    t: (key: keyof typeof en, params: Record<string, string> = {}) =>
      (locale.value === 'en' ? en : ja)[key].replace(
        /\{(\w+)\}/g,
        (match, name: string) => params[name] ?? match,
      ),
    tPlural: (key: string, count: number) =>
      (locale.value === 'en' ? en : ja)[
        `${key}${count === 1 ? 'One' : 'Other'}` as keyof typeof en
      ].replace('{n}', String(count)),
  }),
}))
vi.mock('~/components/app/analytics-consent-provider', () => ({
  useAnalyticsConsent: () => ({ setCommentPanelOpen: vi.fn() }),
}))
vi.mock('~/components/app/app-side-panel', async () => {
  const { Dialog } = await import('~/components/ui/dialog')
  return {
    AppSidePanel: ({ children }: { children: ReactNode }) => (
      <Dialog open>
        <div>{children}</div>
      </Dialog>
    ),
  }
})
import { CommentLocationsContext } from './comment-locations-context'
import { PdfPageContext, type PdfPageBridge } from './pdf-page-context'
import { CommentPanel as CommentPanelView } from './comment-panel'
import { CommentPageSessionContext } from './use-comment-page'
import { useViewerComments } from '../+hooks/use-viewer-comments'
import { waitForRealTaskCondition } from '~/test/wait-for-real-task-condition'

/** Standalone panel fixtures still use the production data owner. Explicit row
 * prop edits model external accepted replacements; page results stay in Session. */
function PanelFixture(
  props: Omit<
    Parameters<typeof CommentPanelView>[0],
    'onThreadsChange' | 'isCurrentShareableId'
  >,
) {
  const comments = useViewerComments({
    artifactId: props.shareableId,
    currentUserId: props.viewerUserId,
    currentVersionId: null,
    framePresent: true,
    initialThreads: props.threads,
    targetCommentId: props.targetThreadId,
    liveEnabled: false,
  })
  const inputRows = JSON.stringify(props.threads)
  const previousInput = useRef(inputRows)
  useLayoutEffect(() => {
    if (previousInput.current === inputRows) return
    previousInput.current = inputRows
    comments.replaceThreads(props.threads)
  }, [inputRows, props.threads, comments.replaceThreads])
  return (
    <CommentPageSessionContext value={comments.pageSession}>
      <CommentPanelView
        {...props}
        threads={comments.state.threads}
        onThreadsChange={comments.replaceThreads}
        isCurrentShareableId={comments.isCurrentArtifactId}
      />
    </CommentPageSessionContext>
  )
}

type PositionState = 'attached' | 'needs-check' | 'unchecked'

function textThread(
  positionState: PositionState,
  id = 'thread-1',
  quotedText = 'Original words',
): CommentThreadView {
  return {
    id,
    status: 'open',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    resolvedAt: null,
    canResolve: false,
    messageCount: 0,
    replyCount: 0,
    olderCursor: null,
    messages: [],
    subject: {
      kind: 'text',
      state: positionState === 'attached' ? 'attached' : 'orphaned',
      positionState,
      quotedText,
      prefixText: '',
      suffixText: '',
      targetPath: '/index.html',
      versionId: 'v1',
      textStart: null,
      textEnd: null,
      cssPath: null,
    },
  }
}

function render(positionState: PositionState) {
  return renderThreads([textThread(positionState)])
}

/**
 * A quote the panel could not find is announced with the orphaned label, and
 * the warning colors come with it. Read the label the person sees instead of
 * the color token that paints it.
 */
function orphanedLabel(html: string): 'visible' | 'hidden' | 'absent' {
  const host = document.createElement('div')
  host.innerHTML = html
  const label = Array.from(host.querySelectorAll('strong')).find(
    (element) =>
      element.textContent ===
      (locale.value === 'en' ? en : ja)['comments.subjectOrphaned'],
  )
  if (!label) return 'absent'
  return label.classList.contains('hidden') ? 'hidden' : 'visible'
}

function renderThreadsElement(threads: CommentThreadView[]) {
  return (
    <PanelFixture
      shareableId="artifact"
      viewerUserId="viewer"
      threads={threads}
      newCommentMessages={[]}
      open
      onOpenChange={() => {}}
      targetThreadId={null}
      targetThreadScroll="center"
      onThreadNavigate={() => {}}
    />
  )
}

function renderThreads(
  threads: CommentThreadView[],
  newCommentMessages: Array<{ messageId: string; threadId: string }> = [],
  targetThreadId: string | null = null,
  requestedFilter?: 'all',
) {
  return renderToStaticMarkup(
    <PanelFixture
      shareableId="artifact"
      viewerUserId="viewer"
      threads={threads}
      newCommentMessages={newCommentMessages}
      open
      onOpenChange={() => {}}
      targetThreadId={targetThreadId}
      requestedFilter={requestedFilter}
      targetThreadScroll="center"
      onThreadNavigate={() => {}}
    />,
  )
}
test.each(['en', 'ja'] as const)(
  'needs-check retains the quote, shows localized guidance and disables jump (%s)',
  (language) => {
    locale.value = language
    const html = render('needs-check')
    expect(html).toContain('Original words')
    expect(html).toContain(
      renderToStaticMarkup(
        <strong className="">
          {(language === 'en' ? en : ja)['comments.subjectOrphaned']}
        </strong>,
      ),
    )
    expect(html).not.toContain(' data-comment-thread-hitarea=""')
    // Negative control: attached threads still provide navigation.
    expect(render('attached')).toContain(' data-comment-thread-hitarea=""')
    expect(render('unchecked')).toContain(
      (language === 'en' ? en : ja)['comments.positionChecking'],
    )
  },
)

test('a text comment keeps its list position while its check finishes', () => {
  const artifactThread: CommentThreadView = {
    ...textThread('attached', 'thread-artifact'),
    subject: { kind: 'artifact' },
  } as CommentThreadView
  locale.value = 'en'
  const order = (state: PositionState) => {
    const html = renderThreads([
      artifactThread,
      textThread(state, 'thread-text', 'Checked words'),
    ])
    const artifactAt = html.indexOf(en['comments.subjectArtifact'])
    expect(artifactAt).toBeGreaterThan(-1)
    return html.indexOf('Checked words') < artifactAt
  }
  expect(order('unchecked')).toBe(order('attached'))
  expect(order('attached')).toBe(true)
  expect(order('needs-check')).toBe(false)
})

test('checking is neutral; only a missing quote is announced as orphaned', () => {
  locale.value = 'en'
  expect(orphanedLabel(render('unchecked'))).not.toBe('visible')
  expect(render('unchecked')).toContain(en['comments.positionChecking'])
  expect(orphanedLabel(render('needs-check'))).toBe('visible')
  const thread = textThread('unchecked')
  if (thread.subject.kind === 'text') thread.subject.checking = false
  const html = renderThreads([thread])
  expect(html).toContain('Original words')
  expect(orphanedLabel(html)).toBe('hidden')
  expect(html).not.toContain(en['comments.positionChecking'])
  expect(html).not.toContain(' data-comment-thread-hitarea=""')
})

test('the first panel render checks an unchecked thread only when a frame is present', () => {
  locale.value = 'en'
  const initialThreads = [textThread('unchecked')]
  function FirstRenderPanel({ framePresent }: { framePresent: boolean }) {
    const comments = useViewerComments({
      framePresent,
      artifactId: 'abc123def4',
      currentUserId: 'viewer',
      currentVersionId: 'v1',
      initialThreads,
      targetCommentId: null,
      liveEnabled: false,
    })
    expect(comments.state.threads[0]!.subject).toEqual(
      initialThreads[0]!.subject,
    )
    return (
      <CommentPageSessionContext value={comments.pageSession}>
        <CommentPanelView
          shareableId="abc123def4"
          viewerUserId="viewer"
          threads={comments.panelThreads}
          onThreadsChange={comments.replaceThreads}
          isCurrentShareableId={comments.isCurrentArtifactId}
          open
          onOpenChange={comments.changePanelOpen}
          targetThreadId={null}
          targetThreadScroll="center"
          onThreadNavigate={() => {}}
        />
      </CommentPageSessionContext>
    )
  }
  // No passive effects or availability setter run during server rendering.
  const withFrame = renderToStaticMarkup(<FirstRenderPanel framePresent />)
  expect(withFrame).toContain('Original words')
  expect(withFrame).toContain(en['comments.positionChecking'])
  expect(orphanedLabel(withFrame)).not.toBe('visible')
  const withoutFrame = renderToStaticMarkup(
    <FirstRenderPanel framePresent={false} />,
  )
  expect(withoutFrame).toContain('Original words')
  expect(withoutFrame).not.toContain(en['comments.positionChecking'])
  expect(orphanedLabel(withoutFrame)).toBe('hidden')
})

test.each(['en', 'ja'] as const)(
  'marks selected roots and replies with one card marker per thread (%s)',
  (language) => {
    locale.value = language
    const makeMessage = (id: string) => ({
      id,
      body: id,
      agent: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      author: {
        id: 'u2',
        name: 'Reviewer',
        email: 'reviewer@example.com',
        image: null,
      },
      canEdit: false,
      canDelete: false,
    })
    const root = {
      ...textThread('attached', 'root'),
      messages: [makeMessage('new-root')],
    }
    const replies = {
      ...textThread('attached', 'replies'),
      messages: [
        'old-root',
        'hidden-new',
        'old-reply-1',
        'old-reply-2',
        'visible-new',
      ].map(makeMessage),
    }
    const old = {
      ...textThread('attached', 'old'),
      messages: [makeMessage('old-message')],
    }
    const pairs = [
      { threadId: 'root', messageId: 'new-root' },
      { threadId: 'replies', messageId: 'hidden-new' },
      { threadId: 'replies', messageId: 'visible-new' },
      { threadId: 'old', messageId: 'deleted-message' },
    ]
    const html = renderThreads([root, replies, old], pairs)
    const label = language === 'en' ? 'New' : '新着'
    expect(html.match(new RegExp(`>${label}<`, 'g'))).toHaveLength(4)
    expect(html.match(/data-new-comment-thread="true"/g)).toHaveLength(2)
    expect(html.match(/data-new-comment-message="true"/g)).toHaveLength(2)
    expect(html).not.toContain('hidden-new')
    // A collapsed selected reply still marks its card without marking other messages.
    const collapsed = renderThreads(
      [replies],
      [{ threadId: 'replies', messageId: 'hidden-new' }],
    )
    expect(collapsed).toContain('data-new-comment-thread="true"')
    expect(collapsed).not.toContain('data-new-comment-message')
    const unmarked = renderThreads([root, replies, old])
    expect(unmarked).not.toContain(`>${label}<`)
    expect(unmarked).not.toContain('data-new-comment-thread')
  },
)

test('a resolved revisit target expands thread pagination while the requested all filter stays authoritative', () => {
  const target: CommentThreadView = {
    ...textThread('attached', 'thread-target'),
    status: 'resolved',
    subject: { kind: 'artifact' },
    messages: [
      {
        id: 'new-message',
        body: 'New reaction in a resolved thread',
        agent: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        author: {
          id: 'u2',
          name: 'Reviewer',
          email: 'reviewer@example.com',
          image: null,
        },
        canEdit: false,
        canDelete: false,
      },
    ],
  }
  const threads = [
    ...Array.from({ length: 50 }, (_, index) =>
      textThread('attached', `old-${index}`),
    ),
    target,
  ]
  const pairs = [{ messageId: 'new-message', threadId: target.id }]
  expect(renderThreads(threads, pairs, null, 'all')).not.toContain(
    'New reaction in a resolved thread',
  )
  const html = renderThreads(threads, pairs, target.id, 'all')
  expect(html).toContain('aria-labelledby="comment-card-header-thread-target"')
  expect(html).toContain('id="comment-card-header-thread-target"')
  expect(html).not.toContain('aria-label="New reaction in a resolved thread"')
  expect(html).toContain('tabindex="-1"')
  expect(html).toContain('data-new-comment-thread="true"')
  expect(html.match(/<article/g)).toHaveLength(51)
})

test('a target reveals selected replies older than its reply page while ordinary cards keep pagination', () => {
  const thread: CommentThreadView = {
    ...textThread('attached'),
    messages: Array.from({ length: 56 }, (_, index) => ({
      id: `message-${index}`,
      body: `Reply body ${index}.`,
      agent: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      author: {
        id: 'u2',
        name: 'Reviewer',
        email: 'reviewer@example.com',
        image: null,
      },
      canEdit: false,
      canDelete: false,
    })),
  }
  const pairs = [2, 54].map((index) => ({
    threadId: thread.id,
    messageId: `message-${index}`,
  }))
  const target = renderThreads([thread], pairs, thread.id, 'all')
  expect(target).toContain('Reply body 2.')
  expect(target).toContain('Reply body 54.')
  expect(target).toContain('Reply body 1.')
  expect(target.match(/data-new-comment-message="true"/g)).toHaveLength(2)
  const ordinary = renderThreads([thread], pairs)
  expect(ordinary).not.toContain('Reply body 2.')
  expect(ordinary.match(/data-new-comment-message="true"/g)).toHaveLength(1)
  expect(ordinary).toContain('data-new-comment-thread="true"')
  const unmarkedTarget = renderThreads([thread], [], thread.id, 'all')
  expect(unmarkedTarget).toContain('Reply body 2.')
  expect(unmarkedTarget).not.toContain('data-new-comment-message')
})

test.each(['en', 'ja'] as const)(
  'cached but collapsed replies are counted as more, not unloaded (%s)',
  (language) => {
    locale.value = language
    const at = '2026-05-01T00:00:00.000Z'
    const row = (i: number) => ({
      id: `message-${i}`,
      body: `Cached reply ${i}`,
      createdAt: at,
      updatedAt: at,
      agent: null,
      author: {
        id: 'reviewer',
        name: 'Reviewer',
        email: 'reviewer@example.com',
        image: null,
      },
      canEdit: false,
      canDelete: false,
    })
    const cursor = (i: number) =>
      btoa(JSON.stringify([1, 'thread', at, row(i).id]))
    const cached: CommentThreadView = {
      ...textThread('attached', 'thread'),
      messageCount: 21,
      replyCount: 20,
      olderCursor: null,
      messages: [0, 1, 2, 7, 8, 9].map(row),
      latestReplyIds: [7, 8, 9].map((i) => row(i).id),
      loadedPages: [{ through: cursor(2), limit: 2, coverageStart: cursor(1) }],
    }
    const html = renderThreads([cached])
    expect(html).toContain(
      language === 'en' ? 'Show 17 more replies' : '返信をあと 17 件表示',
    )
    expect(html).not.toContain('Cached reply 1')
    expect(html).toContain('Cached reply 9')
    const expanded = renderThreads(
      [cached],
      [{ threadId: 'thread', messageId: row(1).id }],
      'thread',
    )
    expect(expanded).toContain('Cached reply 1')
    expect(expanded).toContain(
      (language === 'en' ? en : ja)['comments.loadReplyGap'],
    )
    expect(expanded).not.toContain(
      language === 'en' ? 'Show 15 more replies' : '返信をあと15件表示',
    )
  },
)

function pagedThread(start: number, end: number): CommentThreadView {
  const at = '2026-05-01T00:00:00.000Z'
  const row = (i: number) => ({
    id: `message-${String(i).padStart(3, '0')}`,
    body: `Paged reply ${i}.`,
    createdAt: at,
    updatedAt: at,
    agent: null,
    author: {
      id: 'reviewer',
      name: 'Reviewer',
      email: 'reviewer@example.com',
      image: null,
    },
    canEdit: false,
    canDelete: false,
  })
  const cursor = (i: number) => messageCursor('thread', row(i))
  return {
    ...textThread('attached', 'thread'),
    messageCount: 301,
    replyCount: 300,
    olderCursor: cursor(start),
    messages: [
      0,
      ...Array.from({ length: end - start + 1 }, (_, i) => start + i),
      298,
      299,
      300,
    ].map(row),
    latestReplyIds: [298, 299, 300].map((i) => row(i).id),
    loadedPages: [
      { before: cursor(end + 1), limit: 50, coverageStart: cursor(start) },
    ],
  }
}

test('an around target displays all cached replies with the gap in chronological position', () => {
  const thread = pagedThread(100, 149)
  const html = renderThreads([thread], [], thread.id, 'all')
  expect(html.match(/Paged reply \d+\./g)).toHaveLength(54)
  expect(html).toContain('Paged reply 100.')
  expect(html).toContain('Show 247 more replies')
  const gap = html.indexOf(en['comments.loadReplyGap'])
  expect(gap).toBeGreaterThan(html.indexOf('Paged reply 149.'))
  expect(gap).toBeLessThan(html.indexOf('Paged reply 298.'))
})

test('expansion reveals cached replies without fetching and retains all 53 when the resolved target clears', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const thread = pagedThread(248, 297)
  const fetchPage = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ threads: [] }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const panel = (target: boolean, resolved = false) => (
    <PanelFixture
      shareableId="artifact"
      viewerUserId="viewer"
      threads={[{ ...thread, status: resolved ? 'resolved' : 'open' }]}
      open
      onOpenChange={() => {}}
      targetThreadId={target ? thread.id : null}
      requestedFilter="all"
      targetThreadScroll="center"
      onThreadNavigate={() => {}}
    />
  )
  const earlier = (label: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(
      (item) => item.textContent === label,
    )
    expect(button, host.textContent ?? label).toBeDefined()
    return button!
  }
  try {
    await act(async () => root.render(panel(false)))
    expect(host.textContent).not.toContain('Paged reply 248.')
    await act(async () => earlier('Show 297 earlier replies').click())
    expect(fetchPage).not.toHaveBeenCalled()
    expect(host.textContent?.match(/Paged reply \d+\./g)).toHaveLength(54)
    await act(async () => root.render(panel(true)))
    await act(async () => root.render(panel(false, true)))
    expect(host.textContent?.match(/Paged reply \d+\./g)).toHaveLength(54)
    expect(host.textContent).toContain('Paged reply 248.')
    await act(async () => earlier('Show 247 earlier replies').click())
    expect(fetchPage).toHaveBeenCalledTimes(1)
    const url = new URL(
      String(fetchPage.mock.calls[0]![0]),
      'https://example.com',
    )
    expect(url.searchParams.get('before')).toBe(thread.olderCursor)
    expect(url.searchParams.get('limit')).toBe('50')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    fetchPage.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('a deleted unread target advances to the next surviving unloaded reply without retry guidance', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const history = pagedThread(70, 70)
  const initial = {
    ...history,
    messages: history.messages.filter((row) => row.id !== 'message-070'),
    loadedPages: undefined,
  }
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://example.com')
      if (url.searchParams.get('around_message_id') === 'message-010')
        return Response.json({}, { status: 404 })
      if (url.searchParams.get('around_message_id') === 'message-070')
        return Response.json({
          threads: [history],
          page: { through: messageCursor('thread', history.messages[1]!) },
        })
      return Response.json({ threads: [initial] })
    })
  function Harness() {
    const thread = initial
    return (
      <PanelFixture
        shareableId="artifact"
        viewerUserId="viewer"
        threads={[thread]}
        newCommentMessages={[10, 70].map((id) => ({
          threadId: 'thread',
          messageId: `message-${String(id).padStart(3, '0')}`,
        }))}
        open
        onOpenChange={() => {}}
        targetThreadId="thread"
        requestedFilter="all"
        targetThreadScroll="center"
        onThreadNavigate={() => {}}
      />
    )
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<Harness />))
    await waitForRealTaskCondition(async () => {
      await act(async () => {})
      return host.textContent?.includes('Paged reply 70.') === true
    }, 'next unread reply displayed')
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(host.textContent).not.toContain(en['comments.errorReplies'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    fetch.mockRestore()
    vi.unstubAllGlobals()
  }
})

test.each([100, 201])(
  'an unread entry starting at %i loads only the first unread page even when the tail is unread',
  async (firstUnread) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const history = pagedThread(firstUnread, firstUnread + 49)
    const initial = {
      ...history,
      messages: history.messages.filter((row) =>
        ['message-000', 'message-298', 'message-299', 'message-300'].includes(
          row.id,
        ),
      ),
      loadedPages: undefined,
    }
    const fetchPage = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = new URL(String(input), 'https://example.com')
        const start = Number(
          url.searchParams.get('around_message_id')?.split('-')[1],
        )
        const page = pagedThread(start, start + 49)
        return Response.json({
          threads: [page],
          page: { through: messageCursor('thread', page.messages[50]!) },
        })
      })
    function Harness() {
      const thread = initial
      return (
        <PanelFixture
          shareableId="synthetic-artifact"
          viewerUserId="viewer"
          threads={[thread]}
          newCommentMessages={Array.from({ length: 100 }, (_, i) => ({
            threadId: 'thread',
            messageId: `message-${firstUnread + i}`,
          }))}
          open
          onOpenChange={() => {}}
          targetThreadId="thread"
          requestedFilter="all"
          targetThreadScroll="center"
          onThreadNavigate={() => {}}
        />
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(<Harness />))
      await waitForRealTaskCondition(async () => {
        await act(async () => {})
        return (
          host.textContent?.includes(`Paged reply ${firstUnread + 49}.`) ===
          true
        )
      }, 'first unread page displayed')
      expect(fetchPage).toHaveBeenCalledTimes(1)
      const url = new URL(
        String(fetchPage.mock.calls[0]![0]),
        'https://example.com',
      )
      expect(url.searchParams.get('around_message_id')).toBe(
        `message-${firstUnread}`,
      )
      expect(url.searchParams.get('limit')).toBe('50')
      expect(host.textContent).toContain(`Paged reply ${firstUnread}.`)
      expect(host.textContent).not.toContain(`Paged reply ${firstUnread + 50}.`)
      const gaps = Array.from(host.querySelectorAll('button')).filter(
        (button) => button.textContent === en['comments.loadReplyGap'],
      )
      expect(gaps).toHaveLength(1)
      expect(
        host.textContent!.indexOf(en['comments.loadReplyGap']),
      ).toBeGreaterThan(
        host.textContent!.indexOf(`Paged reply ${firstUnread + 49}.`),
      )
      expect(
        host.textContent!.indexOf(en['comments.loadReplyGap']),
      ).toBeLessThan(host.textContent!.indexOf('Paged reply 298.'))
    } finally {
      await act(async () => root.unmount())
      host.remove()
      fetchPage.mockRestore()
      vi.unstubAllGlobals()
    }
  },
)

test('a failed interior gap keeps the older control normal and retries the same gap', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = pagedThread(100, 149)
  const fetchPage = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ threads: [pagedThread(248, 297)] }))
  function Harness() {
    const thread = initial
    return (
      <PanelFixture
        shareableId="synthetic-artifact"
        viewerUserId="viewer"
        threads={[thread]}
        open
        onOpenChange={() => {}}
        targetThreadId="thread"
        requestedFilter="all"
        targetThreadScroll="center"
        onThreadNavigate={() => {}}
      />
    )
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const button = (label: string) => {
    const found = Array.from(host.querySelectorAll('button')).find(
      (item) => item.textContent === label,
    )
    expect(found, host.textContent ?? label).toBeDefined()
    return found!
  }
  const settled = (key: 'comments.errorReplies' | 'comments.errorGapReplies') =>
    waitForRealTaskCondition(async () => {
      await act(async () => {})
      return host.textContent?.includes(en[key]) === true
    }, 'failed reply request displayed')
  try {
    await act(async () => root.render(<Harness />))
    await act(async () => button(en['comments.loadReplyGap']).click())
    await settled('comments.errorGapReplies')
    expect(host.textContent).not.toContain(en['comments.errorReplies'])
    const status = host.querySelector('[role="status"]')!
    expect(status.textContent).toBe(en['comments.errorGapReplies'])
    expect(status.nextElementSibling).toBe(button(en['comments.loadReplyGap']))
    expect(
      host.textContent!.indexOf(en['comments.errorGapReplies']),
    ).toBeGreaterThan(host.textContent!.indexOf('Paged reply 149.'))
    expect(host.textContent).not.toContain(en['comments.retryReplies'])
    const failedGap = String(fetchPage.mock.calls[0]![0])
    expect(
      new URL(failedGap, 'https://example.com').searchParams.get('before'),
    ).not.toBe(initial.olderCursor)
    await act(async () => button('Show 247 more replies').click())
    await settled('comments.errorReplies')
    const older = new URL(
      String(fetchPage.mock.calls[1]![0]),
      'https://example.com',
    )
    expect(older.searchParams.get('before')).toBe(initial.olderCursor)
    expect(older.searchParams.get('limit')).toBe('50')
    await act(async () => button(en['comments.loadReplyGap']).click())
    await waitForRealTaskCondition(async () => {
      await act(async () => {})
      return host.textContent?.includes('Paged reply 248.') === true
    }, 'gap replies recovered')
    expect(String(fetchPage.mock.calls[2]![0])).toBe(failedGap)
    expect(host.textContent!.indexOf('Paged reply 149.')).toBeLessThan(
      host.textContent!.indexOf('Paged reply 248.'),
    )
    expect(host.textContent!.indexOf('Paged reply 297.')).toBeLessThan(
      host.textContent!.indexOf('Paged reply 298.'),
    )
    expect(host.textContent).not.toContain(en['comments.errorReplies'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    fetchPage.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('a failed older page retains its normal expand label and offers an exact request retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = pagedThread(248, 297)
  let finish!: (response: Response) => void
  const fetchPage = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValueOnce(Response.json({ threads: [pagedThread(198, 247)] }))
  function Harness() {
    const thread = initial
    return (
      <PanelFixture
        shareableId="synthetic-artifact"
        viewerUserId="viewer"
        threads={[thread]}
        open
        onOpenChange={() => {}}
        targetThreadId="thread"
        requestedFilter="all"
        targetThreadScroll="center"
        onThreadNavigate={() => {}}
      />
    )
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const button = (label: string) => {
    const found = Array.from(host.querySelectorAll('button')).find(
      (item) => item.textContent === label,
    )
    expect(found, host.textContent ?? label).toBeDefined()
    return found!
  }
  try {
    await act(async () => root.render(<Harness />))
    await act(async () => button('Show 247 earlier replies').click())
    expect(button(en['comments.loadingReplies']).disabled).toBe(true)
    expect(host.textContent).toContain('Paged reply 248.')
    finish(Response.json({}, { status: 503 }))
    await waitForRealTaskCondition(async () => {
      await act(async () => {})
      return host.textContent?.includes(en['comments.retryReplies']) === true
    }, 'older page retry displayed')
    const retry = button(en['comments.retryReplies'])
    expect(retry.getAttribute('data-variant')).toBe('outline')
    expect(retry.parentElement?.classList.contains('grid')).toBe(true)
    expect(retry.parentElement?.classList.contains('justify-items-start')).toBe(
      true,
    )
    expect(button('Show 247 earlier replies').disabled).toBe(false)
    expect(host.textContent).toContain('Paged reply 248.')
    await act(async () => button(en['comments.retryReplies']).click())
    await waitForRealTaskCondition(async () => {
      await act(async () => {})
      return host.textContent?.includes('Paged reply 198.') === true
    }, 'older page recovered')
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(String(fetchPage.mock.calls[1]![0])).toBe(
      String(fetchPage.mock.calls[0]![0]),
    )
    const requested = new URL(
      String(fetchPage.mock.calls[1]![0]),
      'https://example.com',
    )
    expect(requested.searchParams.get('before')).toBe(initial.olderCursor)
    expect(requested.searchParams.get('limit')).toBe('50')
    expect(host.textContent).toContain('Paged reply 248.')
    expect(host.textContent).not.toContain(en['comments.retryReplies'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    fetchPage.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('static-site threads name their page and the general composer names the site', () => {
  locale.value = 'en'
  const site = renderToStaticMarkup(
    <CommentLocationsContext value>
      <PanelFixture
        shareableId="artifact"
        viewerUserId="viewer"
        threads={[textThread('attached')]}
        newCommentMessages={[]}
        open
        onOpenChange={() => {}}
        targetThreadId={null}
        targetThreadScroll="center"
        onThreadNavigate={() => {}}
        showNewThreadComposer
      />
    </CommentLocationsContext>,
  )
  expect(site).toContain('Page: /index.html')
  expect(site).toContain('Write a comment on the whole site')
  // An SPA's root route reads as the top page, not a bare slash.
  const root = textThread('attached')
  if (root.subject.kind === 'text') root.subject.targetPath = '/'
  const rootSite = renderToStaticMarkup(
    <CommentLocationsContext value>
      {renderThreadsElement([root])}
    </CommentLocationsContext>,
  )
  expect(rootSite).toContain('Page: Top (/)')
  // Single-document artifacts keep their wording and show no page.
  const single = render('attached')
  expect(single).not.toContain('Page: /index.html')
})

function pdfBridge(override: Partial<PdfPageBridge>): PdfPageBridge {
  return {
    page: null,
    onPageChange: () => {},
    openRequest: null,
    displayedVersionId: 'v1',
    openPage: () => {},
    ...override,
  }
}

function pdfPageThread(
  subject: Partial<
    Extract<CommentThreadView['subject'], { kind: 'pdf-page' }>
  > = {},
): CommentThreadView {
  return {
    ...textThread('attached', 'page-thread'),
    subject: {
      kind: 'pdf-page',
      pageNumber: 12,
      versionId: 'v1',
      versionNumber: 3,
      canNavigate: true,
      navigableVersionId: 'v1',
      ...subject,
    },
  }
}

test.each(['en', 'ja'] as const)(
  'the PDF composer places the shown page until removed, keeping the choice through failure (%s)',
  async (language) => {
    locale.value = language
    const text = language === 'en' ? en : ja
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const posted: unknown[] = []
    const fetchComment = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, init) => {
        if (init?.method !== 'POST') return Response.json({ threads: [] })
        posted.push(JSON.parse(String(init?.body)))
        return posted.length === 2
          ? Response.json({}, { status: 503 })
          : Response.json({ threads: [] })
      })
    let showPage!: (page: number | null) => void
    function Harness() {
      const [page, setPage] = useState<number | null>(12)
      showPage = setPage
      return (
        <PdfPageContext
          value={pdfBridge({
            page: page === null ? null : { versionId: 'v1', pageNumber: page },
          })}
        >
          <PanelFixture
            shareableId="synthetic-artifact"
            viewerUserId="viewer"
            threads={[]}
            open
            onOpenChange={() => {}}
            targetThreadId={null}
            targetThreadScroll="center"
            onThreadNavigate={() => {}}
            showNewThreadComposer
          />
        </PdfPageContext>
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const label = () =>
      host.querySelector('[data-comment-pdf-page]')?.textContent ?? null
    const type = (value: string) =>
      act(async () => {
        const textarea = host.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value',
        )!.set!.call(textarea, value)
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
    // A successful post clears the draft; a failed one ends its pending state
    // with the draft kept.
    const submit = async (count: number, succeeds: boolean) => {
      await act(async () => {
        ;[...host.querySelectorAll('button')]
          .find((button) => button.textContent === text['comments.post'])!
          .click()
      })
      await waitForRealTaskCondition(async () => {
        await act(async () => {})
        const textarea = host.querySelector('textarea')!
        return (
          posted.length === count &&
          (succeeds
            ? textarea.value === ''
            : !host.querySelector<HTMLButtonElement>('button[type="submit"]')!
                .disabled)
        )
      }, 'comment post settled')
    }
    try {
      await act(async () => root.render(<Harness />))
      const pageLabel = (page: number) =>
        text['comments.pdfPageLabel'].replace('{page}', String(page))
      expect(label()).toBe(pageLabel(12))
      // No report, no label: nothing is attached before a page is shown.
      await act(async () => showPage(null))
      expect(label()).toBeNull()
      await act(async () => showPage(12))
      await type('Legend is reversed')
      await submit(1, true)
      expect(posted[0]).toMatchObject({
        intent: 'create-thread',
        body: 'Legend is reversed',
        anchor: { kind: 'pdf-page', pageNumber: 12, versionId: 'v1' },
      })
      expect(host.querySelector('textarea')!.value).toBe('')

      await type('Whole deck')
      const remove = text['comments.pdfPageRemove'].replace('{page}', '12')
      await act(async () => {
        host
          .querySelector<HTMLButtonElement>(`button[aria-label="${remove}"]`)!
          .click()
      })
      expect(label()).toBeNull()
      await act(async () => showPage(4))
      expect(label()).toBeNull()
      await submit(2, false)
      expect(posted[1]).not.toHaveProperty('anchor')
      // The failed post keeps its body and its whole-file choice.
      expect(host.querySelector('textarea')!.value).toBe('Whole deck')
      expect(label()).toBeNull()
      await submit(3, true)
      expect(posted[2]).not.toHaveProperty('anchor')
      // After a successful post the next draft is on the shown page again.
      expect(label()).toBe(pageLabel(4))
    } finally {
      await act(async () => root.unmount())
      host.remove()
      fetchComment.mockRestore()
      vi.unstubAllGlobals()
    }
  },
)

test.each(['en', 'ja'] as const)(
  'a PDF page card opens its page only where it is the same page (%s)',
  async (language) => {
    locale.value = language
    const text = language === 'en' ? en : ja
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const opened: number[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const bridge = pdfBridge({ openPage: (page) => opened.push(page) })
    const renderCard = (thread: CommentThreadView) =>
      act(async () =>
        root.render(
          <PdfPageContext value={bridge}>
            <PanelFixture
              shareableId="synthetic-artifact"
              viewerUserId="viewer"
              threads={[thread]}
              open
              onOpenChange={() => {}}
              targetThreadId={null}
              targetThreadScroll="center"
              onThreadNavigate={() => {}}
            />
          </PdfPageContext>,
        ),
      )
    try {
      await renderCard(pdfPageThread())
      const name = text['comments.openPdfPage'].replace('{page}', '12')
      const link = host.querySelector<HTMLButtonElement>(
        `button[aria-label="${name}"]`,
      )!
      expect(link.textContent).toBe('p.12')
      await act(async () => link.click())
      expect(opened).toEqual([12])

      // Navigation decided for a version this view does not show: a label,
      // and no request for the shown version.
      await renderCard(pdfPageThread({ navigableVersionId: 'v2' }))
      expect(host.textContent).not.toContain('p.12')
      expect(host.textContent).toContain(
        text['comments.pdfPageOfVersion']
          .replace('{page}', '12')
          .replace('{version}', 'v3'),
      )

      await renderCard(pdfPageThread({ canNavigate: false }))
      expect(host.textContent).toContain(
        text['comments.pdfPageOfVersion']
          .replace('{page}', '12')
          .replace('{version}', 'v3'),
      )
      expect(host.textContent).not.toContain('p.12')
      await renderCard(
        pdfPageThread({
          canNavigate: false,
          versionId: null,
          versionNumber: null,
        }),
      )
      expect(host.textContent).toContain(
        text['comments.pdfPageVersionUnavailable'].replace('{page}', '12'),
      )
      expect(opened).toEqual([12])
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  },
)

test('an empty PDF panel with a page shown says new comments go on that page', () => {
  locale.value = 'en'
  const html = renderToStaticMarkup(
    <PdfPageContext
      value={pdfBridge({ page: { versionId: 'v1', pageNumber: 5 } })}
    >
      <PanelFixture
        shareableId="artifact"
        viewerUserId="viewer"
        threads={[]}
        newCommentMessages={[]}
        open
        onOpenChange={() => {}}
        targetThreadId={null}
        targetThreadScroll="center"
        onThreadNavigate={() => {}}
        showNewThreadComposer
      />
    </PdfPageContext>,
  )
  expect(html).toContain(en['comments.emptyBodyPdfPage'])
  expect(html).not.toContain(en['comments.emptyBodyArtifact'])
})

test.each(['en', 'ja'] as const)(
  'inline resolve disables Reply without sending feedback; only a reply announces sending (%s)',
  async (language) => {
    locale.value = language
    const text = language === 'en' ? en : ja
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { InlineCommentPopover } = await import('./inline-comment-popover')
    let finish!: (response: Response) => void
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const onThreadsChange = vi.fn()
    try {
      await act(async () =>
        root.render(
          <InlineCommentPopover
            shareableId="inline-feedback-artifact"
            thread={{ ...textThread('attached'), canResolve: true }}
            rect={{ top: 0, left: 0, width: 20, height: 10 }}
            isCurrentShareableId={() => true}
            onThreadsChange={onThreadsChange}
            onClose={() => {}}
            onOpenConversation={() => {}}
          />,
        ),
      )
      const form = host.querySelector('form')!
      const button = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      )!
      const status = form.querySelector('[role="status"]')!
      expect(status.textContent).toBe('')
      expect(status.classList.contains('sr-only')).toBe(true)
      expect(button.contains(status)).toBe(false)
      await act(async () => {
        const textarea = form.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value',
        )!.set!.call(textarea, 'Review')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        ;[...host.querySelectorAll('button')]
          .find((item) => item.textContent === text['comments.resolve'])!
          .click()
      })
      expect(button.disabled).toBe(true)
      expect(button.textContent).toBe(text['comments.reply'])
      expect(button.hasAttribute('aria-busy')).toBe(false)
      expect(status.textContent).toBe('')
      // Exercise the submit handler directly, as a keyboard submission would.
      await act(async () =>
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
      )
      expect(fetch).toHaveBeenCalledTimes(1)
      finish(Response.json({ threads: [] }))
      await waitForRealTaskCondition(async () => {
        await act(async () => {})
        return !button.disabled
      }, 'resolve settled')
      await act(async () => button.click())
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(button.disabled).toBe(true)
      expect(button.textContent).toBe(text['comments.sending'])
      expect(button.getAttribute('aria-busy')).toBe('true')
      expect(form.querySelector('[role="status"]')).toBe(status)
      expect(status.textContent).toBe(text['comments.sending'])
      await act(async () =>
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
      )
      expect(fetch).toHaveBeenCalledTimes(2)
      finish(Response.json({ threads: [] }))
      await waitForRealTaskCondition(async () => {
        await act(async () => {})
        return !button.hasAttribute('aria-busy')
      }, 'reply settled')
      expect(form.querySelector('[role="status"]')).toBe(status)
      expect(status.textContent).toBe('')
      expect(button.textContent).toBe(text['comments.reply'])
      expect(form.querySelector('textarea')!.value).toBe('')
      expect(onThreadsChange).toHaveBeenCalledTimes(2)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      fetch.mockRestore()
      vi.unstubAllGlobals()
    }
  },
)
