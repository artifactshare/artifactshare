import { findElement } from '../../../../packages/viewer-kit/src/reporter/element-identity'
import { textHash } from '../../../../packages/viewer-kit/src/reporter/text-hash'
import type { ReporterState } from '../../../../packages/viewer-kit/src/reporter/state'
import { afterEach, expect, test, vi } from 'vitest'
import { commands } from 'vitest/browser'
import {
  VIOLATION_REPORTER_SCRIPT_BODY,
  type AnchorResolutionMessage,
  type TextSelectionMessage,
} from './csp-reporter'

type Message = TextSelectionMessage | AnchorResolutionMessage
let frame: HTMLIFrameElement
let messages: Message[] = []
let messageReceipts: {
  message: Message
  receivedAt: number
  index: number
}[] = []
function receive(event: MessageEvent<Message>) {
  if (event.source === frame?.contentWindow) {
    messageReceipts.push({
      message: event.data,
      receivedAt: Date.now(),
      index: messages.length,
    })
    if (messageReceipts.length > 50) messageReceipts.shift()
    messages.push(event.data)
  }
}
function send(kind: string, fields: object = {}) {
  frame.contentWindow!.postMessage(
    {
      source: 'artifactshare-parent',
      kind,
      textAnchorsEnabled: true,
      versionId: 'synthetic-v1',
      targetPath: '/index.html',
      ...fields,
    },
    '*',
  )
}
async function fixture(html: string) {
  messages = []
  messageReceipts = []
  window.addEventListener('message', receive)
  frame = document.createElement('iframe')
  frame.id = 'anchor-reporter'
  frame.style.cssText = 'width:800px;height:600px;border:0'
  frame.srcdoc = `<!doctype html><body><main data-comment-content>${html}</main><script>${VIOLATION_REPORTER_SCRIPT_BODY}</script></body>`
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener('load', () => resolve(), { once: true }),
  )
  document.body.appendChild(frame)
  await loaded
  send('ready-check', { challenge: 'anchor-test' })
  await vi.waitFor(
    () =>
      expect(
        messages.some((m) => (m as { kind: string }).kind === 'ready'),
      ).toBe(true),
    { interval: 10 },
  )
  return frame.contentDocument!
}
async function selection() {
  await vi.waitFor(() =>
    expect(messages.some((m) => m.kind === 'text-selection')).toBe(true),
  )
  return messages.find(
    (m) => m.kind === 'text-selection',
  ) as TextSelectionMessage
}
function results() {
  return messages.filter((m) => m.kind === 'anchor-resolutions').at(-1) as
    | AnchorResolutionMessage
    | undefined
}
function registry(doc: Document) {
  return (
    doc.defaultView as unknown as {
      CSS: { highlights: Map<string, Set<Range>> }
    }
  ).CSS.highlights
}
afterEach(() => {
  window.removeEventListener('message', receive)
  frame?.remove()
})

const html = `<p id="ws">Spaced     text   with\n   line breaks inside it.</p><p id="tt" style="text-transform:uppercase">lowercase words shown upper</p><p id="hid">Visible start <span style="display:none">HIDDEN</span> visible end.</p><ul><li id="l1">List item one</li><li id="l2">List item two</li></ul>`
test.each([
  ['#ws', 0, '#ws', 36, 'Spaced text with line breaks'],
  ['#tt', 0, '#tt', 15, 'lowercase words'],
  ['#hid', 8, '#hid', 8, 'start HIDDEN visible'],
  ['#l1', 5, '#l2', 4, 'item one List'],
] as const)(
  'real mouse capture and paint: %s',
  async (start, startOffset, end, endOffset, quote) => {
    const doc = await fixture(html)
    // Raw whitespace offsets are read from the fixture, not rendered selection text.
    if (start === '#ws')
      endOffset = (doc.querySelector('#ws')!.textContent!.indexOf('breaks') +
        6) as typeof endOffset
    await commands.selectAnchorText(start, startOffset, end, endOffset)
    const selector = await selection()
    expect(selector.quotedText).toBe(quote)
    expect(selector.textEnd - selector.textStart).toBe(quote.length)
    const root = doc.querySelector('main')!
    const before = root.outerHTML
    const mutations: MutationRecord[] = []
    const observer = new MutationObserver((records) =>
      mutations.push(...records),
    )
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
    send('comment-highlights', {
      highlights: [{ ...selector, threadId: 'thread-1', count: 1 }],
    })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const ranges = [...registry(doc).values()].flatMap((h) => [...h])
    expect(ranges.length).toBeGreaterThan(0)
    if (start === '#hid') {
      const hidden = ranges.find(
        (r) => r.startContainer === doc.querySelector('#hid span')!.firstChild,
      )!
      expect(hidden.startOffset).toBe(0)
      expect(hidden.endOffset).toBe(6)
      expect([...hidden.getClientRects()].some((rect) => rect.width > 0)).toBe(
        false,
      )
    }
    expect(
      ranges.flatMap((r) => [...r.getClientRects()]).some((r) => r.width > 0),
    ).toBe(true)
    expect(ranges[0]!.startOffset).toBe(startOffset)
    expect(ranges.at(-1)!.endOffset).toBe(endOffset)
    expect(root.outerHTML).toBe(before)
    expect(mutations).toEqual([])
    expect(doc.querySelector('mark')).toBeNull()
    observer.disconnect()
  },
)

test('backward mouse selection uses ordered Range endpoints', async () => {
  await fixture(html)
  await commands.selectAnchorText('#l1', 5, '#l2', 4, true)
  expect((await selection()).quotedText).toBe('item one List')
})

test('touch selection reports without a mouseup', async () => {
  const doc = await fixture(html)
  const win = doc.defaultView! as Window & typeof globalThis
  const select = () => {
    const range = doc.createRange()
    range.selectNodeContents(doc.querySelector('#tt')!)
    doc.getSelection()!.removeAllRanges()
    doc.getSelection()!.addRange(range)
  }
  select()
  // test-wait: elapsed-time — a mouse-only selection must stay silent past the 250ms touch debounce
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(messages.some((m) => m.kind === 'text-selection')).toBe(false)
  doc.getSelection()!.removeAllRanges()
  doc.querySelector('#tt')!.dispatchEvent(
    new win.PointerEvent('pointerdown', {
      bubbles: true,
      pointerType: 'touch',
    }),
  )
  select()
  expect((await selection()).quotedText).toBe('lowercase words shown upper')
})

test('mouse selection stays exact inside a scaled frame', async () => {
  const doc = await fixture(html)
  frame.style.transformOrigin = 'top left'
  frame.style.transform = 'scale(0.75)'
  await commands.selectAnchorText('#tt', 0, '#tt', 15)
  const range = doc.getSelection()!.getRangeAt(0)
  expect(range.startContainer).toBe(doc.querySelector('#tt')!.firstChild)
  expect(range.startOffset).toBe(0)
  expect(range.endContainer).toBe(range.startContainer)
  expect(range.endOffset).toBe(15)
  expect((await selection()).quotedText).toBe('lowercase words')
})

test('late rendering, same-text replacement, immediate invalidation and bounded checking', async () => {
  const doc = await fixture('<div id="late"></div>')
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'late',
        quotedText: 'delayed words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('checking'))
  setTimeout(() => {
    doc.querySelector('#late')!.textContent = 'delayed words'
  }, 500)
  await vi.waitFor(
    () => expect(results()?.results[0]?.state).toBe('attached'),
    { timeout: 2500 },
  )
  doc.querySelector('#late')!.textContent = 'delayed words'
  await vi.waitFor(() => {
    const ranges = [...registry(doc).values()].flatMap((h) => [...h])
    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.startContainer).toBe(
      doc.querySelector('#late')!.firstChild,
    )
    expect(ranges[0]!.endOffset).toBe(13)
  })
  doc.querySelector('#late')!.textContent = 'rewritten'
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(registry(doc).size).toBe(0)
  expect(doc.querySelector('.ash-comment-highlight-badge')).toBeNull()
  await vi.waitFor(
    () => expect(results()?.results[0]?.state).toBe('needs-check'),
    { timeout: 3500 },
  )
  doc.querySelector('#late')!.textContent = 'delayed words'
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const count = messages.length
  // test-wait: elapsed-time — bounds the late reports that may still arrive after the anchor attaches.
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(messages.length - count).toBeLessThan(5)
  send('comment-highlights', { highlights: [] })
  await vi.waitFor(() => expect(registry(doc).size).toBe(0))
})

test.each(['#selected', '#section', 'main'])(
  'eligibility attributes on %s wait for explicit resolution or content changes',
  async (target) => {
    const doc = await fixture(
      '<section id="section"><p id="selected">selected words</p></section>',
    )
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'eligibility',
          quotedText: 'selected words',
          prefixText: '',
          suffixText: '',
        },
      ],
    })
    await vi.waitFor(() => {
      expect(results()?.results[0]?.state).toBe('attached')
      expect(registry(doc).size).toBeGreaterThan(0)
      expect(doc.querySelector('.ash-comment-highlight-badge')).not.toBeNull()
    })

    const element = doc.querySelector(target)!
    const initialGeneration = results()!.generation
    const walk = vi.spyOn(doc, 'createTreeWalker')
    element.setAttribute('data-anchor-ignore', '')
    // test-wait: elapsed-time — an ignored element must not trigger a later resolver pass.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(walk).not.toHaveBeenCalled()
    expect(results()!.generation).toBe(initialGeneration)
    expect(registry(doc).size).toBe(1)

    // Structural exclusions still apply when a resolver is explicitly invoked.
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'eligibility',
          quotedText: 'selected words',
          prefixText: '',
          suffixText: '',
        },
      ],
    })
    await vi.waitFor(() => {
      expect(results()?.results[0]?.state).toBe('checking')
      expect(registry(doc).size).toBe(0)
    })
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBeNull()
    walk.mockClear()
    const ignoredGeneration = results()!.generation
    element.removeAttribute('data-anchor-ignore')
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(walk).not.toHaveBeenCalled()
    expect(results()!.generation).toBe(ignoredGeneration)
    expect(registry(doc).size).toBe(0)
    walk.mockRestore()

    // A subsequent content mutation picks up the current structural exclusions.
    doc.querySelector('#selected')!.textContent = 'selected words'
    await vi.waitFor(() => {
      expect(registry(doc).size).toBeGreaterThan(0)
      expect(results()?.results[0]?.state).toBe('attached')
      const ranges = [...registry(doc).values()].flatMap((h) => [...h])
      expect(ranges).toHaveLength(1)
      expect(ranges[0]!.startContainer).toBe(
        doc.querySelector('#selected')!.firstChild,
      )
      expect(ranges[0]!.startOffset).toBe(0)
      expect(ranges[0]!.endOffset).toBe('selected words'.length)
    })
  },
)

test('omits paint safely without Custom Highlight support and retains badge navigation', async () => {
  const doc = await fixture('<p>unique words</p>')
  const css = (doc.defaultView as unknown as { CSS: object }).CSS
  Object.defineProperty(css, 'highlights', {
    configurable: true,
    value: undefined,
  })
  const before = doc.querySelector('main')!.outerHTML
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'fallback',
        quotedText: 'unique words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() =>
    expect(doc.querySelector('.ash-comment-highlight-badge')).not.toBeNull(),
  )
  expect(doc.querySelector('main')!.outerHTML).toBe(before)
  expect(doc.querySelector('mark')).toBeNull()
  const badge = doc.querySelector<HTMLButtonElement>(
    '.ash-comment-highlight-badge',
  )!
  expect(badge.hasAttribute('data-anchor-ignore')).toBe(true)
  expect(
    doc
      .getElementById('ash-comment-highlight-style')!
      .hasAttribute('data-anchor-ignore'),
  ).toBe(true)
  badge.click()
  await vi.waitFor(() =>
    expect(
      messages.some(
        (message) =>
          (message as { kind: string }).kind === 'comment-thread-selected',
      ),
    ).toBe(true),
  )
})

test('SVG text retains glyph overlays and ignored badges on all three engines', async () => {
  const doc = await fixture(
    '<svg width="400" height="100"><text x="20" y="50">SVG words</text></svg>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'svg',
        quotedText: 'SVG words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  await vi.waitFor(() =>
    expect(doc.querySelector('.ash-comment-highlight-svg')).not.toBeNull(),
  )
  expect(
    doc
      .querySelector('.ash-comment-highlight-svg')!
      .hasAttribute('data-anchor-ignore'),
  ).toBe(true)
  expect(
    doc
      .querySelector('.ash-comment-highlight-badge')!
      .hasAttribute('data-anchor-ignore'),
  ).toBe(true)
  expect(doc.querySelector('svg text')!.textContent).toBe('SVG words')
  expect(doc.querySelector('mark')).toBeNull()
})

test.each([
  { selectorFormat: undefined, exact: true, duplicate: false, attached: true },
  { selectorFormat: undefined, exact: false, duplicate: false, attached: true },
  { selectorFormat: undefined, exact: false, duplicate: true, attached: false },
  { selectorFormat: 'quote-v1', exact: true, duplicate: false, attached: true },
  {
    selectorFormat: 'quote-v1',
    exact: false,
    duplicate: false,
    attached: true,
  },
  {
    selectorFormat: 'quote-v1',
    exact: false,
    duplicate: true,
    attached: false,
  },
  {
    selectorFormat: 'quote-v1',
    exact: true,
    duplicate: true,
    attached: false,
  },
])(
  'preview join tolerance applies to legacy and agent quotes and requires a unique position: %j',
  async ({ selectorFormat, exact, duplicate, attached }) => {
    await fixture(
      '<p>Hello the</p><p>selected words</p><p>here</p>' +
        (duplicate
          ? exact
            ? '<p>Hello the</p><p>selected words</p><p>here</p>'
            : '<p>Hello theselected wordshere</p>'
          : ''),
    )
    send('verify-anchors', {
      verificationId: 1,
      anchors: [
        {
          kind: 'text',
          thread: 'old-preview',
          selectorFormat,
          quotedText: 'selected words',
          prefixText: exact ? 'Hello the ' : 'Hello the',
          suffixText: exact ? ' here' : 'here',
          textStart: 999,
          textEnd: 1013,
        },
      ],
    })
    await vi.waitFor(
      () => {
        const verdict = (
          messages as unknown as { kind: string; verdicts?: unknown[] }[]
        ).findLast((m) => m.kind === 'anchor-verdicts')
        expect(verdict?.verdicts).toEqual([
          {
            thread: 'old-preview',
            attached,
            position_state: attached ? 'attached' : 'needs-check',
          },
        ])
      },
      { timeout: 6000 },
    )
  },
)

test('live counter preserves unrelated paint without hash-only messages', async () => {
  const doc = await fixture(
    '<p id="words">Stable selected words</p><p id="counter">0</p>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'stable',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(registry(doc).size).toBe(1))
  const initial = results()!.generation
  let count = 0
  const timer = setInterval(() => {
    doc.querySelector('#counter')!.textContent = String(++count)
  }, 100)
  try {
    for (let index = 0; index < 15; index++) {
      // test-wait: elapsed-time — a counter mutating outside the root must not rebuild the registry.
      await new Promise((resolve) => setTimeout(resolve, 110))
      expect(registry(doc).size).toBe(1)
    }
    expect(results()!.generation).toBe(initial)
  } finally {
    clearInterval(timer)
  }
})

test('style animations and pages without comments do not rebuild text snapshots', async () => {
  const doc = await fixture('<p id="words">Stable selected words</p>')
  const walk = vi.spyOn(doc, 'createTreeWalker')
  doc.querySelector('#words')!.textContent = 'Stable selected words'
  // test-wait: elapsed-time — rewriting identical text must not trigger a later snapshot rebuild.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(walk).not.toHaveBeenCalled()
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'stable',
        quotedText: 'selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(registry(doc).size).toBe(1))
  walk.mockClear()
  for (let index = 0; index < 5; index++) {
    doc.querySelector<HTMLElement>('#words')!.style.transform =
      `translateX(${index}px)`
    // test-wait: elapsed-time — style-only mutations must not trigger a later snapshot rebuild.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(walk).not.toHaveBeenCalled()
  walk.mockRestore()
})

test('nested scrolling repositions the comment badge', async () => {
  const doc = await fixture(
    '<div id="scroll" style="height:150px;overflow:auto"><p id="words" style="margin-top:80px">Selected words</p><div style="height:800px"></div></div>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'scroll',
        quotedText: 'Selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() =>
    expect(doc.querySelector('.ash-comment-highlight-badge')).not.toBeNull(),
  )
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  const top = badge.getBoundingClientRect().top
  doc.querySelector('#scroll')!.scrollTop = 50
  await vi.waitFor(() =>
    expect(badge.getBoundingClientRect().top).toBeCloseTo(top - 50, 0),
  )
})

test.each(['First', 'Second'])(
  'SVG indentation keeps %s overlays on the selected tspan',
  async (quote) => {
    const doc = await fixture(
      '<svg width="400" height="150"><text>\n  <tspan id="First" x="20" y="40">First</tspan>\n  <tspan id="Second" x="20" y="100">Second</tspan>\n</text></svg>',
    )
    const original = doc.querySelector('svg text')!.outerHTML
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'svg-indent',
          quotedText: quote,
          prefixText: '',
          suffixText: '',
        },
      ],
    })
    await vi.waitFor(() =>
      expect(doc.querySelector('.ash-comment-highlight-svg')).not.toBeNull(),
    )
    const glyphs = doc.getElementById(quote)!.getBoundingClientRect()
    const overlays = doc.querySelectorAll('.ash-comment-highlight-svg')
    expect(overlays).toHaveLength(1)
    const overlay = overlays[0]!.getBoundingClientRect()
    // Glyph metrics differ by sub-pixel amounts across platforms; the tspans
    // are 60px apart, so 1.5px still proves the overlay is on the right one.
    const near = (actual: number, expected: number) =>
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1.5)
    near(overlay.top, glyphs.top - 2)
    near(overlay.bottom, glyphs.bottom + 2)
    near(overlay.left, glyphs.left - 2)
    near(overlay.right, glyphs.right + 2)
    expect(doc.querySelector('svg text')!.outerHTML).toBe(original)
  },
)

test('resolution messages are chunked for more than 100 comments', async () => {
  const doc = await fixture('<p>Unique words</p>')
  // All 205 comments resolve; the first open thread covers the 204 resolved
  // threads, so wrapRange retains their real ranges but skips visible paint.
  // Dedicated overlap and large-document/SVG tests retain rendering coverage.
  send('comment-highlights', {
    highlights: Array.from({ length: 205 }, (_, index) => ({
      threadId: `thread-${index}`,
      status: index === 0 ? 'open' : 'resolved',
      quotedText: 'Unique words',
      prefixText: '',
      suffixText: '',
    })),
  })
  await vi.waitFor(
    () => {
      const batches = messages.filter(
        (m) => m.kind === 'anchor-resolutions',
      ) as AnchorResolutionMessage[]
      expect(batches.map((m) => m.results.length)).toEqual([100, 100, 5])
      expect(new Set(batches.map((m) => m.generation)).size).toBe(3)
      const resolved = batches.flatMap((m) => m.results)
      expect(resolved.map((r) => r.threadId)).toEqual(
        Array.from({ length: 205 }, (_, index) => `thread-${index}`),
      )
      expect(resolved.every((r) => r.state === 'attached')).toBe(true)
    },
    { timeout: 25000 },
  )
  expect(doc.querySelectorAll('.ash-comment-highlight-badge')).toHaveLength(1)
  expect(
    doc
      .querySelector('.ash-comment-highlight-badge')
      ?.getAttribute('data-thread-id'),
  ).toBe('thread-0')
  expect(registry(doc).size).toBe(1)
}, 30000)

test.each([false, true])(
  'inserting text between painted pieces clears before debounce (queued: %s)',
  async (queued) => {
    const doc = await fixture('<p id="words">selected <b>bold</b> words</p>')
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'pieces',
          quotedText: 'selected bold words',
          prefixText: '',
          suffixText: '',
        },
      ],
    })
    await vi.waitFor(() => expect(registry(doc).size).toBe(1))
    if (queued) {
      const first = doc.querySelector('#words')!.firstChild!
      first.nodeValue = 'selected '
      await new Promise<void>((resolve) => queueMicrotask(resolve))
    }
    const bold = doc.querySelector('b')!
    bold.parentNode!.insertBefore(doc.createTextNode('inserted '), bold)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(registry(doc).size).toBe(0)
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBeNull()
  },
)

test('class toggles cause no text rebuild or resolution message', async () => {
  const doc = await fixture('<p id="words">selected words</p>')
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'stable',
        quotedText: 'selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(registry(doc).size).toBe(1))
  const initial = messages.filter(
    (message) => message.kind === 'anchor-resolutions',
  ).length
  const walk = vi.spyOn(doc, 'createTreeWalker')
  for (let index = 0; index < 10; index++) {
    doc.querySelector('#words')!.className = `class-${index}`
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
  // test-wait: elapsed-time — class-only mutations must not trigger a later rebuild or message.
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(walk).not.toHaveBeenCalled()
  expect(
    messages.filter((message) => message.kind === 'anchor-resolutions'),
  ).toHaveLength(initial)
  walk.mockRestore()
})

test('animation-frame counters never clear unrelated highlight paint or badges', async () => {
  const doc = await fixture(
    '<p id="words">Stable selected words</p><p id="counter">0</p>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'animated',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(registry(doc).size).toBe(1))
  const win = doc.defaultView!
  let frameId = 0
  try {
    await new Promise<void>((resolve, reject) => {
      let count = 0
      function tick() {
        // Queue the page's next callback before the reporter queues its flush,
        // reproducing an animation that runs first in every frame.
        if (++count < 30) frameId = win.requestAnimationFrame(tick)
        doc.querySelector('#counter')!.textContent = String(count)
        queueMicrotask(() => {
          try {
            expect(registry(doc).size).toBe(1)
            expect(
              doc.querySelector('.ash-comment-highlight-badge'),
            ).not.toBeNull()
            if (count === 30) resolve()
          } catch (error) {
            reject(error)
          }
        })
      }
      frameId = win.requestAnimationFrame(tick)
    })
  } finally {
    win.cancelAnimationFrame(frameId)
  }
})

test('identical tab panels retain ranges in A through every visibility switch', async () => {
  const doc = await fixture(
    '<section id="a"><p id="words">The identical sentence.</p></section><section id="b" hidden><p>The identical sentence.</p></section>',
  )
  await commands.selectAnchorText('#words', 4, '#words', 13)
  const selector = await selection()
  send('comment-highlights', {
    highlights: [{ ...selector, threadId: 'tabs', count: 1 }],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const initial = results()!.generation
  const walk = vi.spyOn(doc, 'createTreeWalker')
  for (const hidden of [true, false, true, false]) {
    doc.querySelector<HTMLElement>('#a')!.hidden = hidden
    doc.querySelector<HTMLElement>('#b')!.hidden = !hidden
    // test-wait: elapsed-time — the badge must follow a visibility change without a rebuild.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(
      doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!.style
        .display,
    ).toBe(hidden ? 'none' : 'inline-flex')
    expect(results()!.generation).toBe(initial)
    expect(results()!.results[0]!.state).toBe('attached')
    const ranges = [...registry(doc).values()].flatMap((highlight) => [
      ...highlight,
    ])
    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.startContainer).toBe(
      doc.querySelector('#words')!.firstChild,
    )
    expect(ranges[0]!.endContainer).toBe(
      doc.querySelector('#words')!.firstChild,
    )
    expect(ranges[0]!.startOffset).toBe(4)
    expect(ranges[0]!.endOffset).toBe(13)
    expect(
      [...ranges[0]!.getClientRects()].some((rect) => rect.width > 0),
    ).toBe(!hidden)
  }
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  const top = badge.getBoundingClientRect().top
  const [range] = [...registry(doc).values()].flatMap((highlight) => [
    ...highlight,
  ])
  const rangeTop = range!.getClientRects()[0]!.top
  doc.querySelector<HTMLElement>('#a')!.style.paddingTop = '80px'
  // Padding also changes paragraph margin collapsing. Follow the actual text
  // displacement instead of assuming it equals the padding value.
  const displacement = range!.getClientRects()[0]!.top - rangeTop
  expect(displacement).toBeGreaterThan(0)
  await vi.waitFor(() =>
    expect(badge.getBoundingClientRect().top).toBeCloseTo(top + displacement),
  )
  expect(walk).not.toHaveBeenCalled()
  walk.mockRestore()
})

test('ancestor tab classes reposition and hide badges without rebuilding text', async () => {
  const doc = await fixture(
    '<style>.tab-hidden{display:none}.tab-offset{padding-top:80px}</style><p id="words">selected words</p>',
  )
  const root = doc.querySelector('main')!
  const tab = doc.createElement('section')
  root.parentNode!.insertBefore(tab, root)
  tab.appendChild(root)
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'ancestor-tab',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  const top = badge.getBoundingClientRect().top
  const generation = results()!.generation
  const [range] = [...registry(doc).values()].flatMap((highlight) => [
    ...highlight,
  ])
  const rangeTop = range!.getClientRects()[0]!.top
  const walk = vi.spyOn(doc, 'createTreeWalker')
  try {
    tab.className = 'tab-offset'
    const displacement = range!.getClientRects()[0]!.top - rangeTop
    expect(displacement).toBeGreaterThan(0)
    await vi.waitFor(() =>
      expect(badge.getBoundingClientRect().top).toBeCloseTo(top + displacement),
    )
    tab.className = 'tab-hidden'
    await vi.waitFor(() => expect(badge.style.display).toBe('none'))
    tab.className = ''
    await vi.waitFor(() => {
      expect(badge.style.display).toBe('inline-flex')
      expect(badge.getBoundingClientRect().top).toBeCloseTo(top)
    })
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBe(badge)
    expect(results()!.generation).toBe(generation)
    expect(walk).not.toHaveBeenCalled()
  } finally {
    walk.mockRestore()
  }
})

test('hash-only changes do not post another resolution, but shifted hints do', async () => {
  const doc = await fixture(
    '<p id="words">selected words</p><p id="counter">0</p>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'stable',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const initial = results()!.generation
  doc.querySelector('#counter')!.textContent = '1'
  // test-wait: elapsed-time — text outside the selected root must not raise the generation.
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(results()!.generation).toBe(initial)
  expect(registry(doc).size).toBe(1)
  doc.querySelector('#words')!.prepend('intro ')
  await vi.waitFor(() => expect(results()!.generation).toBeGreaterThan(initial))
  expect(results()!.results[0]).toMatchObject({
    state: 'attached',
    textStart: 6,
    textEnd: 20,
  })
})

test.each(['normalized-v1', undefined])(
  'unrelated mutations retain paint across hidden inline text (%s)',
  async (selectorFormat) => {
    const doc = await fixture(
      '<p id="words">before selected<span style="display:none">HIDDEN</span>words after</p><p id="counter">0</p>',
    )
    await commands.selectAnchorText('#words', 7, '#words', 5)
    const selector = await selection()
    expect(selector.quotedText).toBe('selectedHIDDENwords')
    send('comment-highlights', {
      highlights: [
        {
          ...selector,
          selectorFormat,
          quotedText: selectorFormat
            ? selector.quotedText
            : '  selectedHIDDENwords\n',
          threadId: 'stable',
        },
      ],
    })
    await vi.waitFor(() => expect(registry(doc).size).toBe(1))
    const paint = [...registry(doc).values()][0]
    const badge = doc.querySelector('.ash-comment-highlight-badge')
    doc.querySelector<HTMLElement>('#words span')!.style.display = 'inline'
    doc.querySelector('#counter')!.textContent = '1'
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect([...registry(doc).values()][0]).toBe(paint)
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBe(badge)
  },
)

test('root replacement clears detached paint and resolves the new root', async () => {
  const doc = await fixture('<p>selected words</p>')
  send('comment-highlights', {
    highlights: [
      {
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        threadId: 'root',
      },
    ],
  })
  await vi.waitFor(() => expect(registry(doc).size).toBe(1))
  const replacement = doc.createElement('main')
  replacement.setAttribute('data-comment-content', '')
  replacement.textContent = 'intro selected words'
  doc.querySelector('main')!.replaceWith(replacement)
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  expect(registry(doc).size).toBe(0)
  await vi.waitFor(() => {
    const range = [...registry(doc).values()].flatMap((paint) => [...paint])[0]
    expect(range?.startContainer).toBe(replacement.firstChild)
    expect(range?.startOffset).toBe(6)
  })
})

test('outside-root mutations do not scan content or rebuild paint', async () => {
  const doc = await fixture('<p>selected words</p>')
  const outside = doc.createElement('aside')
  outside.textContent = 'counter 0'
  doc.body.appendChild(outside)
  send('comment-highlights', {
    highlights: [
      {
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
        threadId: 'inside',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  expect(registry(doc).size).toBe(1)
  const paint = [...registry(doc).values()][0]
  const badge = doc.querySelector('.ash-comment-highlight-badge')
  const generation = results()!.generation
  const walk = vi.spyOn(doc, 'createTreeWalker')
  try {
    for (let index = 1; index <= 3; index++) {
      outside.firstChild!.nodeValue = `counter ${index}`
      outside.className = `state-${index}`
      outside.appendChild(doc.createElement('span'))
      await new Promise<void>((resolve) => queueMicrotask(resolve))
    }
    // A child-list mutation on the root's parent is also unrelated unless the
    // selected root itself changes.
    doc.body.appendChild(doc.createElement('aside'))
    // test-wait: elapsed-time — a child-list change outside the selected root must change nothing.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(walk).not.toHaveBeenCalled()
    expect([...registry(doc).values()][0]).toBe(paint)
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBe(badge)
    expect(results()!.generation).toBe(generation)

    // Positive control: the same kind of mutation inside the root is observed.
    doc.querySelector('main')!.appendChild(doc.createTextNode(' inside edit'))
    await vi.waitFor(() => expect(walk).toHaveBeenCalled())
  } finally {
    walk.mockRestore()
  }
})

test('jump reveals a quote in plain-text code inside a horizontal scroller', async () => {
  const doc = await fixture(
    '<pre id="scroller" style="width:200px;overflow:auto"><code>' +
      'padding '.repeat(100) +
      'far right quote</code></pre>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'right',
        quotedText: 'far right quote',
        prefixText: '',
        suffixText: '',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const scroller = doc.querySelector('#scroller')!
  expect(scroller.scrollLeft).toBe(0)
  send('scroll-to-comment', { threadId: 'right' })
  await vi.waitFor(() => expect(scroller.scrollLeft).toBeGreaterThan(0))
  const source = doc.querySelector('code')!
  expect(source.childNodes).toHaveLength(1)
  const painted = [...registry(doc).values()][0]!
  const range = [...painted][0]!
  expect(range.startContainer).toBe(source.firstChild)
  const rect = range.getBoundingClientRect()
  const container = scroller.getBoundingClientRect()
  expect(rect.left).toBeGreaterThanOrEqual(container.left)
  expect(rect.right).toBeLessThanOrEqual(container.right + 1)
})

test('resolved overlap retains its verdict but hides paint and badge until the open thread is gone', async () => {
  const doc = await fixture('<p>prefix selected words suffix</p>')
  const resolved = {
    threadId: 'done',
    status: 'resolved',
    quotedText: 'selected words',
    prefixText: '',
    suffixText: '',
  }
  send('comment-highlights', {
    highlights: [
      resolved,
      { ...resolved, threadId: 'open', status: 'open', quotedText: 'words' },
    ],
  })
  await vi.waitFor(() => expect(results()?.results).toHaveLength(2))
  expect(results()?.results.every((r) => r.state === 'attached')).toBe(true)
  expect(doc.querySelectorAll('.ash-comment-highlight-badge')).toHaveLength(1)
  expect(
    doc
      .querySelector('.ash-comment-highlight-badge')
      ?.getAttribute('data-thread-id'),
  ).toBe('open')
  expect(registry(doc).size).toBe(1)
  send('comment-highlights', { highlights: [resolved] })
  await vi.waitFor(() =>
    expect(
      doc
        .querySelector('.ash-comment-highlight-badge')
        ?.getAttribute('data-thread-id'),
    ).toBe('done'),
  )
})

test.each(['pre', 'p', 'div', 'td'])(
  'jump reveals a quote near the end of a tall plain-text %s without changing content',
  async (tag) => {
    const block = `<${tag} id="target" style="white-space:pre;margin:0;line-height:20px">${'padding line\n'.repeat(150)}quote near the end</${tag}>`
    const doc = await fixture(
      `<div id="scroller" style="height:140px;overflow:auto;margin-top:900px">${tag === 'td' ? `<table><tbody><tr>${block}</tr></tbody></table>` : block}</div>`,
    )
    const content = doc.querySelector('main')!
    const original = content.outerHTML
    const source = doc.querySelector('#target')!
    expect(source.childNodes).toHaveLength(1)
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'bottom',
          quotedText: 'quote near the end',
          prefixText: '',
          suffixText: '',
        },
      ],
    })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const range = [...[...registry(doc).values()][0]!][0]!
    expect(range.startContainer).toBe(source.firstChild)
    const scroller = doc.querySelector('#scroller')!
    expect(range.getBoundingClientRect().top).toBeGreaterThan(
      scroller.getBoundingClientRect().bottom,
    )
    send('scroll-to-comment', { threadId: 'bottom' })
    await vi.waitFor(() => {
      const rect = range.getBoundingClientRect()
      const viewport = scroller.getBoundingClientRect()
      expect(scroller.scrollTop).toBeGreaterThan(0)
      expect(rect.top).toBeGreaterThanOrEqual(viewport.top)
      expect(rect.bottom).toBeLessThanOrEqual(viewport.bottom + 1)
      expect(rect.top).toBeGreaterThanOrEqual(0)
      expect(rect.bottom).toBeLessThanOrEqual(doc.documentElement.clientHeight)
    })
    expect(content.outerHTML).toBe(original)
  },
)

test.each([0, 1200])(
  '50 comments on a large document build one engine, including the SVG path (delivery delay: %i ms)',
  async (deliveryDelay) => {
    const doc = await fixture(
      `<p>${'large document padding '.repeat(15000)}</p>` +
        Array.from(
          { length: 49 },
          (_, i) => `<p>unique quote ${i} end</p>`,
        ).join('') +
        '<svg width="300" height="80"><text x="10" y="40">SVG quote</text></svg>',
    )
    const walk = vi.spyOn(doc, 'createTreeWalker')
    // Start both waits before delivery: the default budget must reject while
    // the large-fixture budget must still observe all real reporter results.
    const delivery = setTimeout(() => {
      send('comment-highlights', {
        highlights: Array.from({ length: 50 }, (_, i) => ({
          threadId: `large-${i}`,
          selectorFormat: 'quote-v1',
          quotedText: i === 49 ? 'SVG quote' : `unique quote ${i} end`,
        })),
      })
    }, deliveryDelay)
    try {
      const defaultTimeout = deliveryDelay
        ? expect(
            vi.waitFor(() => expect(results()?.results).toHaveLength(50)),
          ).rejects.toThrow()
        : Promise.resolve()
      await Promise.all([
        defaultTimeout,
        vi.waitFor(() => expect(results()?.results).toHaveLength(50), {
          timeout: 10000,
        }),
      ])
      expect(
        results()!.results.every((result) => result.state === 'attached'),
      ).toBe(true)
      // Every engine construction creates exactly one walker over the anchor root;
      // SVG glyph walkers are local to <text> and must not be counted as engines.
      expect(
        walk.mock.calls.filter(([root]) => root === doc.querySelector('main')),
      ).toHaveLength(1)
      expect(doc.querySelectorAll('.ash-comment-highlight-badge')).toHaveLength(
        50,
      )
    } finally {
      clearTimeout(delivery)
      walk.mockRestore()
    }
  },
  15000,
)

test('mutation debounce reuses the last observer snapshot for paint and verification', async () => {
  const doc = await fixture(
    '<p id="words">selected words</p><p id="counter">0</p>',
  )
  const anchor = {
    kind: 'text',
    thread: 'mutation',
    threadId: 'mutation',
    selectorFormat: 'quote-v1',
    quotedText: 'selected words',
  }
  send('comment-highlights', { highlights: [anchor] })
  send('verify-anchors', { anchors: [anchor], verificationId: 1 })
  await vi.waitFor(() =>
    expect(
      messages.some(
        (message) => (message as { kind: string }).kind === 'anchor-verdicts',
      ),
    ).toBe(true),
  )
  const walk = vi.spyOn(doc, 'createTreeWalker')
  try {
    doc.querySelector('#counter')!.textContent = 'latest text'
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(
      walk.mock.calls.filter(([root]) => root === doc.querySelector('main')),
    ).toHaveLength(1)
    // test-wait: elapsed-time — one resolver pass per root must not be followed by another.
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(
      walk.mock.calls.filter(([root]) => root === doc.querySelector('main')),
    ).toHaveLength(1)
    expect(registry(doc).size).toBe(1)
  } finally {
    walk.mockRestore()
  }
})

test('count and metadata echoes retain highlights and unchanged SVG geometry writes nothing', async () => {
  const doc = await fixture(
    '<svg width="300" height="80"><text x="10" y="40">SVG quote</text></svg>',
  )
  const anchor = {
    threadId: 'svg-stable',
    selectorFormat: 'quote-v1',
    quotedText: 'SVG quote',
    count: 1,
  }
  send('comment-highlights', { highlights: [anchor] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const shape = doc.querySelector('.ash-comment-highlight-svg')!
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  const paint = [...registry(doc).values()][0]
  const writes: MutationRecord[] = []
  const observer = new MutationObserver((records) => writes.push(...records))
  observer.observe(shape, { attributes: true })
  observer.observe(doc.querySelector('#ash-comment-highlight-style')!, {
    childList: true,
    characterData: true,
    subtree: true,
  })
  try {
    send('comment-highlights', {
      highlights: [
        { ...anchor, count: 2, positionState: 'attached', checking: false },
      ],
    })
    await vi.waitFor(() => expect(badge.dataset.count).toBe('2'))
    expect(badge.getAttribute('aria-label')).toContain('2')
    expect(doc.querySelector('.ash-comment-highlight-svg')).toBe(shape)
    expect([...registry(doc).values()][0]).toBe(paint)
    for (let i = 0; i < 3; i++) {
      doc.defaultView!.dispatchEvent(new Event('scroll'))
      badge.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 1, clientX: 0 }),
      )
      badge.dispatchEvent(
        new PointerEvent('pointermove', { pointerId: 1, clientX: 10 }),
      )
      badge.dispatchEvent(
        new PointerEvent('pointerup', { pointerId: 1, clientX: 10 }),
      )
      // test-wait: elapsed-time — pointer events without a geometry change must not write to the overlay.
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    expect(writes).toEqual([])
    // Positive control: a real geometry change must update the overlay.
    doc.querySelector('text')!.setAttribute('x', '30')
    await vi.waitFor(() => expect(writes.length).toBeGreaterThan(0))
  } finally {
    observer.disconnect()
  }
})

test.each([
  ['data-anchor-ignore', ''],
  ['data-comment-ui', ''],
  ['class', 'ash-comment-highlight-badge'],
  ['class', 'mermaid-diagram'],
])(
  'debounced snapshots cannot reattach text excluded by %s=%s',
  async (name, value) => {
    const doc = await fixture(
      '<p id="words">selected words</p><p id="counter">0</p>',
    )
    const anchor = {
      threadId: 'excluded',
      selectorFormat: 'quote-v1',
      quotedText: 'selected words',
    }
    send('comment-highlights', { highlights: [anchor] })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    doc.querySelector('#counter')!.textContent = 'changed'
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    doc.querySelector('#words')!.setAttribute(name, value)
    send('comment-highlights', { highlights: [anchor] })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('checking'),
    )
    const rejectedAt = messages.length
    // test-wait: elapsed-time — a rejected anchor must stay in checking and send nothing further.
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(registry(doc).size).toBe(0)
    expect(doc.querySelector('button.ash-comment-highlight-badge')).toBeNull()
    expect(results()?.results[0]?.state).toBe('checking')
    expect(
      messages
        .slice(rejectedAt)
        .some(
          (message) =>
            message.kind === 'anchor-resolutions' &&
            message.results.some((result) => result.state === 'attached'),
        ),
    ).toBe(false)
  },
)

test.each([
  ['data-anchor-ignore', ''],
  ['data-comment-ui', ''],
  ['class', 'mermaid-diagram'],
])(
  'exclusion %s invalidates without a parent echo or replaceable array membership',
  async (attribute, value) => {
    const doc = await fixture(
      '<p id="words">selected words</p><p id="counter">0</p>',
    )
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'excluded',
          selectorFormat: 'quote-v1',
          quotedText: 'selected words',
        },
      ],
    })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    doc.querySelector('#counter')!.textContent = 'changed'
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const walk = vi.spyOn(doc, 'createTreeWalker')
    const realm = doc.defaultView as Window & typeof globalThis
    const concat = vi.spyOn(realm.Array.prototype, 'concat')
    const includes = vi.spyOn(realm.Array.prototype, 'includes')
    const map = vi.spyOn(realm.Array.prototype, 'map')
    const join = vi.spyOn(realm.Array.prototype, 'join')
    const some = vi.spyOn(realm.Array.prototype, 'some').mockReturnValue(false)
    const filter = vi.spyOn(realm.Array.prototype, 'filter').mockReturnValue([])
    try {
      // Exercise both child-list branches of the ignored-node filter while a
      // snapshot is pending. The old Array.from(...).concat(...) filter invokes
      // the authored realm's concat even for these ignored additions/removals.
      const ignored = doc.createElement('div')
      ignored.setAttribute('data-anchor-ignore', '')
      doc.querySelector('main')!.appendChild(ignored)
      ignored.remove()
      doc.querySelector('#words')!.setAttribute(attribute, value)
      // Exclusion membership and mutation relevance run before the pending timer.
      await new Promise<void>((resolve) => queueMicrotask(resolve))
      expect(some).not.toHaveBeenCalled()
      expect(filter).not.toHaveBeenCalled()
      some.mockRestore()
      filter.mockRestore()
      expect(concat).not.toHaveBeenCalled()
      expect(includes).not.toHaveBeenCalled()
      expect(map).not.toHaveBeenCalled()
      expect(join).not.toHaveBeenCalled()
      // test-wait: elapsed-time — the oversized fixture must stay in checking without another pass.
      await new Promise((resolve) => setTimeout(resolve, 450))
      expect(results()?.results[0]?.state).toBe('checking')
      expect(registry(doc).size).toBe(0)
      expect(
        walk.mock.calls.filter(([root]) => root === doc.querySelector('main')),
      ).toHaveLength(1)
    } finally {
      some.mockRestore()
      filter.mockRestore()
      concat.mockRestore()
      includes.mockRestore()
      map.mockRestore()
      join.mockRestore()
      walk.mockRestore()
    }
  },
)

test('content mutations remain relevant when page array methods reject mutation records', async () => {
  const doc = await fixture('<p id="words">selected words</p>')
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'relevance',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const realm = doc.defaultView as Window & typeof globalThis
  const originalSome = realm.Array.prototype.some
  const originalFilter = realm.Array.prototype.filter
  const some = vi
    .spyOn(realm.Array.prototype, 'some')
    .mockImplementation(function (this: unknown[], ...args) {
      if (this[0] instanceof realm.MutationRecord) return false
      return originalSome.apply(this, args)
    })
  const filter = vi
    .spyOn(realm.Array.prototype, 'filter')
    .mockImplementation(function (this: unknown[], ...args) {
      if (this[0] instanceof realm.MutationRecord) return []
      return originalFilter.apply(this, args)
    })
  try {
    doc.querySelector('#words')!.firstChild!.textContent = 'removed words'
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('checking'),
    )
    expect(registry(doc).size).toBe(0)
    expect(doc.querySelector('button.ash-comment-highlight-badge')).toBeNull()
  } finally {
    some.mockRestore()
    filter.mockRestore()
  }
})

test('a parent echo restores invalidated paint immediately during the debounce', async () => {
  const doc = await fixture(
    '<p id="words">selected words</p><p id="counter">0</p>',
  )
  const anchor = {
    threadId: 'replacement',
    selectorFormat: 'quote-v1',
    quotedText: 'selected words',
  }
  send('comment-highlights', { highlights: [anchor] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  doc.querySelector('#words')!.textContent = 'selected words'
  doc.querySelector('#counter')!.textContent = 'changed'
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  expect(registry(doc).size).toBe(0)
  send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
  await vi.waitFor(
    () => {
      expect(
        doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')?.dataset
          .count,
      ).toBe('2')
      expect(registry(doc).size).toBe(1)
    },
    { timeout: 200, interval: 10 },
  )
})

test.each(['html', 'svg'])(
  'count updates repaint %s anchors when their palette changes',
  async (kind) => {
    const doc = await fixture(
      kind === 'html'
        ? '<p id="words" style="background:white">selected words</p>'
        : '<svg width="300" height="80"><text id="words" x="10" y="40" fill="black">selected words</text></svg>',
    )
    const anchor = {
      threadId: 'palette',
      selectorFormat: 'quote-v1',
      quotedText: 'selected words',
    }
    send('comment-highlights', { highlights: [anchor] })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const badge = doc.querySelector<HTMLElement>(
      '.ash-comment-highlight-badge',
    )!
    const color = badge.style.backgroundColor
    const paint = [...registry(doc).values()][0]
    const overlayFill = () => {
      const overlay = doc.querySelector('.ash-comment-highlight-svg')
      expect(overlay).not.toBeNull()
      return doc.defaultView!.getComputedStyle(overlay!).fill
    }
    const shapeFill = kind === 'svg' ? overlayFill() : null
    if (kind === 'html')
      doc.querySelector<HTMLElement>('#words')!.style.backgroundColor = 'black'
    else doc.querySelector('#words')!.setAttribute('fill', 'white')
    send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
    await vi.waitFor(() => expect(badge.dataset.count).toBe('2'))
    expect(badge.style.backgroundColor).not.toBe(color)
    expect([...registry(doc).values()][0]).not.toBe(paint)
    if (kind === 'svg') expect(overlayFill()).not.toBe(shapeFill)
  },
)

test.each([
  'style removal',
  'style edit',
  'registry clear',
  'registry delete',
  'highlight clear',
  'highlight ranges',
  'highlight replacement',
])('metadata echo repairs %s', async (damage) => {
  const doc = await fixture('<p>selected words</p>')
  const anchor = {
    threadId: 'repair',
    selectorFormat: 'quote-v1',
    quotedText: 'selected words',
  }
  send('comment-highlights', { highlights: [anchor] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const style = doc.querySelector('#ash-comment-highlight-style')!
  const css = style.textContent
  const paint = [...registry(doc).values()][0]
  if (damage === 'style removal') style.remove()
  if (damage === 'style edit') style.textContent = ''
  if (damage === 'highlight clear') paint!.clear()
  if (damage === 'highlight ranges') {
    paint!.clear()
    paint!.add(doc.createRange())
  }
  if (damage === 'highlight replacement') {
    const replacement = new (paint!.constructor as new (
      ...ranges: Range[]
    ) => Set<Range>)(...paint!)
    registry(doc).set('ash-comment-0', replacement)
  }
  if (damage === 'registry clear') registry(doc).clear()
  if (damage === 'registry delete') registry(doc).delete('ash-comment-0')
  send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
  await vi.waitFor(() =>
    expect(
      doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')?.dataset
        .count,
    ).toBe('2'),
  )
  expect(doc.querySelector('#ash-comment-highlight-style')?.textContent).toBe(
    css,
  )
  expect(registry(doc).size).toBe(1)
  const restored = [...registry(doc).values()][0]!
  expect(restored).not.toBe(paint)
  expect(restored.size).toBe(1)
  expect([...restored][0]!.toString()).toBe('selected words')
})

test.each(['echo', 'scroll'])(
  'SVG fill is repaired after %s',
  async (trigger) => {
    const doc = await fixture(
      '<svg width="300" height="80"><text x="10" y="40">SVG quote</text></svg>',
    )
    const anchor = {
      threadId: 'fill',
      selectorFormat: 'quote-v1',
      quotedText: 'SVG quote',
    }
    send('comment-highlights', { highlights: [anchor] })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const shape = doc.querySelector<SVGElement>('.ash-comment-highlight-svg')!
    const fill = shape.style.fill
    expect(fill).not.toBe('none')
    expect(fill).not.toBe('')
    shape.style.fill = 'none'
    if (trigger === 'echo')
      send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
    else doc.defaultView!.dispatchEvent(new Event('scroll'))
    await vi.waitFor(() => expect(shape.style.fill).toBe(fill))
    expect(doc.querySelector('.ash-comment-highlight-svg')).toBe(shape)
  },
)

test('metadata echo repairs a changed badge thread id', async () => {
  const doc = await fixture('<p>selected words</p>')
  const anchor = {
    threadId: 'badge',
    selectorFormat: 'quote-v1',
    quotedText: 'selected words',
  }
  send('comment-highlights', { highlights: [anchor] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  badge.dataset.threadId = 'changed-by-page'
  send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
  await vi.waitFor(() => expect(badge.dataset.count).toBe('2'))
  expect(badge.dataset.threadId).toBe('badge')
})

test('metadata echo refreshes SVG glyph indexes when whitespace rendering changes', async () => {
  const doc = await fixture(
    '<svg width="400" height="80"><text x="10" y="40">first   selected words</text></svg>',
  )
  const anchor = {
    threadId: 'spacing',
    selectorFormat: 'quote-v1',
    quotedText: 'selected words',
  }
  send('comment-highlights', { highlights: [anchor] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const shape = doc.querySelector('.ash-comment-highlight-svg')!
  const text = doc.querySelector('text')!
  const count = text.getNumberOfChars()
  // A head stylesheet is outside the anchor observer, and changes glyph
  // indexes without changing the normalized text or DOM range endpoints.
  const style = doc.createElement('style')
  style.textContent = 'svg text { white-space: pre; }'
  doc.head.appendChild(style)
  expect(text.getNumberOfChars()).toBeGreaterThan(count)
  send('comment-highlights', { highlights: [{ ...anchor, count: 2 }] })
  await vi.waitFor(() =>
    expect(
      doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')?.dataset
        .count,
    ).toBe('2'),
  )
  expect(shape.isConnected).toBe(false)
  const replacement = doc.querySelector('.ash-comment-highlight-svg')!
  expect(Number(replacement.getAttribute('x'))).toBeCloseTo(
    text.getExtentOfChar(8).x - 2,
    0,
  )
})

test('a forged SVG state label cannot suppress hover styling', async () => {
  const doc = await fixture(
    '<svg width="300" height="80"><text x="10" y="40">SVG quote</text></svg>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'state',
        selectorFormat: 'quote-v1',
        quotedText: 'SVG quote',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const shape = doc.querySelector<SVGElement>('.ash-comment-highlight-svg')!
  const badge = doc.querySelector<HTMLElement>('.ash-comment-highlight-badge')!
  expect(shape.style.stroke).toBe('none')
  shape.dataset.state = 'active'
  badge.dispatchEvent(new PointerEvent('pointerenter'))
  expect(shape.style.stroke).not.toBe('none')
  expect(parseFloat(shape.style.strokeWidth)).toBe(2)
  shape.dataset.state = 'normal'
  badge.dispatchEvent(new PointerEvent('pointerleave'))
  expect(shape.style.stroke).toBe('none')
  expect(parseFloat(shape.style.strokeWidth)).toBe(0)
})

test('annotation excludes comment UI but retains the narrower scope than text anchors', async () => {
  const doc = await fixture(
    '<div data-comment-ui><span id="ui">Comment UI</span></div><div data-anchor-ignore><span id="content">Authored content</span></div>',
  )
  send('annotate-mode', { enabled: true })
  await vi.waitFor(() =>
    expect(doc.getElementById('as-preview-annotate-style')).not.toBeNull(),
  )
  expect(
    doc
      .getElementById('as-preview-annotate-style')!
      .hasAttribute('data-anchor-ignore'),
  ).toBe(true)
  const content = doc.querySelector('#content')!
  const ui = doc.querySelector('#ui')!
  const realm = doc.defaultView as unknown as typeof window
  const closest = vi
    .spyOn(realm.Element.prototype, 'closest')
    .mockReturnValue(null)
  try {
    content.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(content.classList.contains('as-preview-annotate-hover')).toBe(true)
    ui.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    expect(doc.querySelector('.as-preview-annotate-hover')).toBeNull()
    expect(closest).not.toHaveBeenCalled()
  } finally {
    closest.mockRestore()
  }
})

test('mutation relevance ignores added and removed ignored nodes but not comment UI content', async () => {
  const doc = await fixture(
    '<p>selected words</p><aside data-comment-ui id="ui"></aside>',
  )
  send('comment-highlights', {
    highlights: [
      {
        threadId: 'relevance',
        selectorFormat: 'quote-v1',
        quotedText: 'selected words',
      },
    ],
  })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const walk = vi.spyOn(doc, 'createTreeWalker')
  const realm = doc.defaultView as unknown as typeof window
  const originalClosest = realm.Element.prototype.closest
  const closest = vi
    .spyOn(realm.Element.prototype, 'closest')
    .mockImplementation(function (this: Element, selector: string) {
      if (selector === '[data-anchor-ignore],#ash-comment-highlight-style')
        return null
      return originalClosest.call(this, selector)
    })
  const hasAttribute = vi
    .spyOn(realm.Element.prototype, 'hasAttribute')
    .mockReturnValue(false)
  try {
    const ignored = doc.createElement('div')
    ignored.setAttribute('data-anchor-ignore', '')
    doc.querySelector('main')!.appendChild(ignored)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    ignored.appendChild(doc.createTextNode('ignored words'))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    ignored.remove()
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(walk).not.toHaveBeenCalled()
    expect(closest).not.toHaveBeenCalled()
    expect(hasAttribute).not.toHaveBeenCalled()
    doc.querySelector('#ui')!.textContent = 'UI words'
    await vi.waitFor(() => expect(walk).toHaveBeenCalled())
    expect(results()?.results[0]?.state).toBe('attached')
  } finally {
    closest.mockRestore()
    hasAttribute.mockRestore()
    walk.mockRestore()
  }
})

test('SVG highlights keep text verification updating after page Array.some throws', async () => {
  const doc = await fixture(
    '<svg width="400" height="100"><text x="20" y="50">SVG words</text></svg><p>painted words</p><p id="words">selected words</p>',
  )
  const realm = doc.defaultView as Window & typeof globalThis
  const errors: string[] = []
  const onError = (event: ErrorEvent) => errors.push(event.message)
  realm.addEventListener('error', onError)
  const verdict = () =>
    (
      messages as unknown as {
        kind: string
        generation: number
        verdicts?: {
          thread: string
          attached: boolean
          position_state: string
        }[]
      }[]
    ).findLast((message) => message.kind === 'anchor-verdicts')
  let some: ReturnType<typeof vi.spyOn> | undefined
  try {
    send('comment-highlights', {
      highlights: [
        {
          threadId: 'svg',
          quotedText: 'SVG words',
          selectorFormat: 'quote-v1',
          status: 'resolved',
        },
        {
          threadId: 'painted',
          quotedText: 'painted words',
          selectorFormat: 'quote-v1',
        },
      ],
    })
    await vi.waitFor(() =>
      expect(doc.querySelector('.ash-comment-highlight-svg')).not.toBeNull(),
    )
    expect(registry(doc).size).toBeGreaterThan(0)
    send('verify-anchors', {
      verificationId: 1,
      anchors: [
        {
          kind: 'text',
          thread: 'text',
          quotedText: 'selected words',
          selectorFormat: 'quote-v1',
        },
      ],
    })
    await vi.waitFor(() =>
      expect(verdict()?.verdicts).toEqual([
        { thread: 'text', attached: true, position_state: 'attached' },
      ]),
    )
    const generation = verdict()!.generation
    some = vi.spyOn(realm.Array.prototype, 'some').mockImplementation(() => {
      throw new Error('page some called')
    })
    doc.querySelector('#words')!.textContent = 'changed words'
    await vi.waitFor(() => {
      expect(verdict()?.generation).toBeGreaterThan(generation)
      expect(verdict()?.verdicts).toEqual([
        { thread: 'text', attached: false, position_state: 'checking' },
      ])
    })
    await vi.waitFor(
      () =>
        expect(verdict()?.verdicts).toEqual([
          { thread: 'text', attached: false, position_state: 'needs-check' },
        ]),
      { timeout: 6000 },
    )
    doc.querySelector('#words')!.textContent = 'selected words'
    await vi.waitFor(() =>
      expect(verdict()?.verdicts).toEqual([
        { thread: 'text', attached: true, position_state: 'attached' },
      ]),
    )
    expect(doc.querySelector('.ash-comment-highlight-svg')).not.toBeNull()
    expect(some).not.toHaveBeenCalled()
    expect(errors).toEqual([])
  } finally {
    some?.mockRestore()
    realm.removeEventListener('error', onError)
    frame.remove()
  }
}, 15000)

test('unchanged paint still sends resolutions after page Array.some throws', async () => {
  const doc = await fixture('<p>painted words</p>')
  const realm = doc.defaultView as Window & typeof globalThis
  const highlights = [
    {
      threadId: 'painted',
      quotedText: 'painted words',
      selectorFormat: 'quote-v1',
      status: 'resolved',
    },
  ]
  const errors: string[] = []
  const onError = (event: ErrorEvent) => errors.push(event.message)
  realm.addEventListener('error', onError)
  let some: ReturnType<typeof vi.spyOn> | undefined
  try {
    send('comment-highlights', { highlights })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const paint = [...registry(doc).values()][0]
    expect(paint).toBeDefined()
    const badge = doc.querySelector('.ash-comment-highlight-badge')
    const generation = results()!.generation
    some = vi.spyOn(realm.Array.prototype, 'some').mockImplementation(() => {
      throw new Error('page some called')
    })
    // A new displayed version needs a resolution echo without changing the paint key.
    send('comment-highlights', { highlights, versionId: 'synthetic-v2' })
    await vi.waitFor(() => {
      expect(results()?.generation).toBeGreaterThan(generation)
      expect(results()?.versionId).toBe('synthetic-v2')
      expect(results()?.results[0]?.state).toBe('attached')
    })
    expect([...registry(doc).values()][0]).toBe(paint)
    expect(doc.querySelector('.ash-comment-highlight-badge')).toBe(badge)
    expect(some).not.toHaveBeenCalled()
    expect(errors).toEqual([])
  } finally {
    some?.mockRestore()
    realm.removeEventListener('error', onError)
    frame.remove()
  }
})

test.each(['false', 'throw'])(
  'text-only verification survives a %s page Array.some and later mutations',
  async (replacement) => {
    const doc = await fixture('<p id="words">selected words</p>')
    const realm = doc.defaultView as Window & typeof globalThis
    const errors: string[] = []
    const onError = (event: ErrorEvent) => errors.push(event.message)
    realm.addEventListener('error', onError)
    const some = vi
      .spyOn(realm.Array.prototype, 'some')
      .mockImplementation(() => {
        if (replacement === 'throw') throw new Error('page some called')
        return false
      })
    const verdict = () =>
      (
        messages as unknown as {
          kind: string
          generation: number
          verdicts?: {
            thread: string
            attached: boolean
            position_state: string
          }[]
        }[]
      ).findLast((message) => message.kind === 'anchor-verdicts')
    let mutationAt: number | null = null
    let requestedAt: number
    let requestBoundary: number
    const withVerdictHistory = async (wait: Promise<unknown>) => {
      try {
        await wait
      } catch (error) {
        const failedAt = Date.now()
        const history = messageReceipts
          .filter(
            ({ message, index }) =>
              index >= requestBoundary &&
              (message as { kind: string }).kind === 'anchor-verdicts',
          )
          .map(({ message, receivedAt }) => {
            const payload = message as unknown as {
              generation: number
              verificationId: number
              verdicts: {
                thread: string
                attached: boolean
                position_state: string
              }[]
            }
            return {
              sinceRequestMs: receivedAt - requestedAt,
              sinceMutationMs:
                mutationAt === null ? null : receivedAt - mutationAt,
              generation: payload.generation,
              verificationId: payload.verificationId,
              verdicts: Array.from(payload.verdicts, (entry) => ({
                thread: entry.thread,
                attached: entry.attached,
                position_state: entry.position_state,
              })),
            }
          })
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}\n` +
            'anchor-verdicts history since verify-anchors (latest 50 frame message records retained; null = not yet mutated):\n' +
            (history.length
              ? JSON.stringify(history, null, 2)
              : '(empty retained verdict history)') +
            `\nframe context: ${JSON.stringify({
              readyState: doc.readyState,
              visibilityState: doc.visibilityState,
              mutationAgeMs: mutationAt === null ? null : failedAt - mutationAt,
            })}`,
          { cause: error },
        )
      }
    }
    try {
      requestBoundary = messages.length
      requestedAt = Date.now()
      send('verify-anchors', {
        verificationId: 1,
        anchors: [
          {
            kind: 'text',
            thread: 'attached',
            quotedText: 'selected words',
            selectorFormat: 'quote-v1',
          },
          {
            kind: 'text',
            thread: 'missing',
            quotedText: 'absent words',
            selectorFormat: 'quote-v1',
          },
        ],
      })
      await withVerdictHistory(
        vi.waitFor(() =>
          expect(verdict()?.verdicts).toEqual([
            { thread: 'attached', attached: true, position_state: 'attached' },
            { thread: 'missing', attached: false, position_state: 'checking' },
          ]),
        ),
      )
      await withVerdictHistory(
        vi.waitFor(
          () =>
            expect(verdict()?.verdicts).toEqual([
              {
                thread: 'attached',
                attached: true,
                position_state: 'attached',
              },
              {
                thread: 'missing',
                attached: false,
                position_state: 'needs-check',
              },
            ]),
          { timeout: 6000 },
        ),
      )
      const generation = verdict()!.generation
      mutationAt = Date.now()
      doc.querySelector('#words')!.textContent = 'absent words'
      await withVerdictHistory(
        vi.waitFor(() => {
          expect(verdict()?.generation).toBeGreaterThan(generation)
          expect(verdict()?.verdicts).toEqual([
            { thread: 'attached', attached: false, position_state: 'checking' },
            { thread: 'missing', attached: true, position_state: 'attached' },
          ])
        }),
      )
      await withVerdictHistory(
        vi.waitFor(
          () =>
            expect(verdict()?.verdicts).toEqual([
              {
                thread: 'attached',
                attached: false,
                position_state: 'needs-check',
              },
              { thread: 'missing', attached: true, position_state: 'attached' },
            ]),
          { timeout: 6000 },
        ),
      )
      expect(some).not.toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      some.mockRestore()
      realm.removeEventListener('error', onError)
      frame.remove()
    }
  },
  15000,
)

test.each([
  ['body', 'body'],
  [
    '#nested',
    'body > main:nth-of-type(1) > section:nth-of-type(1) > p:nth-of-type(1)',
  ],
  ['#sibling', 'body > main:nth-of-type(1) > p:nth-of-type(2)'],
])('selection emits the legacy CSS path for %s', async (target, expected) => {
  const doc = await fixture(
    '<section><p id="nested">nested words</p></section><p>first</p><p id="sibling">second words</p>',
  )
  const element = doc.querySelector(target)!
  const range = doc.createRange()
  if (target === 'body') {
    // Body endpoints are valid only when the body is the anchor root.
    // The fixture's usual main root deliberately rejects endpoints outside it.
    doc.querySelector('main')!.removeAttribute('data-comment-content')
    range.setStart(doc.body, 0)
    range.setEnd(doc.body, 1)
  } else range.selectNodeContents(element)
  expect(range.commonAncestorContainer).toBe(element)
  doc.defaultView!.getSelection()!.removeAllRanges()
  doc.defaultView!.getSelection()!.addRange(range)
  doc.dispatchEvent(new MouseEvent('mouseup'))
  const message = await selection()
  expect(message.cssPath).toBe(expected)
  expect(doc.querySelector(message.cssPath!)).toBe(element)
})

function lifecycle(doc: Document, persisted: boolean) {
  const realm = doc.defaultView as Window & typeof globalThis
  realm.dispatchEvent(new realm.PageTransitionEvent('pagehide', { persisted }))
  realm.dispatchEvent(new realm.PageTransitionEvent('pageshow', { persisted }))
}

const lifecycleHighlight = {
  threadId: 'thread-1',
  quotedText: 'selected words',
  prefixText: '',
  suffixText: '',
  count: 1,
}

test('persisted lifecycle retains paint and observes later text mutations', async () => {
  const doc = await fixture('<p id="selected">selected words</p>')
  send('comment-highlights', { highlights: [lifecycleHighlight] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('attached'))
  const paints = [...registry(doc).entries()]
  const badge = doc.querySelector('.ash-comment-highlight-badge')!
  const generation = results()!.generation
  lifecycle(doc, true)
  expect(paints.length).toBeGreaterThan(0)
  for (const [name, highlight] of paints) {
    expect(registry(doc).get(name)).toBe(highlight)
    for (const range of highlight) {
      expect(range.toString()).toBe('selected words')
      expect(range.getBoundingClientRect().width).toBeGreaterThan(0)
    }
  }
  expect(badge.isConnected).toBe(true)
  expect(badge.getBoundingClientRect().width).toBeGreaterThan(0)
  doc.querySelector('#selected')!.textContent = 'changed words'
  await vi.waitFor(() => {
    expect(results()!.generation).toBeGreaterThan(generation)
    expect(results()?.results[0]?.state).toBe('checking')
  })
  const changedGeneration = results()!.generation
  doc.querySelector('#selected')!.textContent = 'selected words'
  await vi.waitFor(() => {
    expect(results()!.generation).toBeGreaterThan(changedGeneration)
    expect(results()?.results[0]?.state).toBe('attached')
  })
})

// Resolve the barrier inside the observer's setTimeout call, before its 300 ms
// debounce can fire. No reporter hook or timing race is needed.
async function pendingLifecycleMutation(doc: Document) {
  const realm: Window = doc.defaultView!
  const original = realm.setTimeout
  let scheduled!: () => void
  const barrier = new Promise<void>((resolve) => {
    scheduled = resolve
  })
  realm.setTimeout = ((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    const id = original.call(realm, handler, delay, ...args)
    if (delay === 300) scheduled()
    return id
  }) as typeof realm.setTimeout
  try {
    doc.querySelector('#selected')!.textContent = 'selected words'
    await barrier
  } finally {
    realm.setTimeout = original
  }
}

test('persisted lifecycle retains an already scheduled resolve debounce', async () => {
  const doc = await fixture('<p id="selected">other words</p>')
  send('comment-highlights', { highlights: [lifecycleHighlight] })
  await vi.waitFor(() => expect(results()?.results[0]?.state).toBe('checking'))
  const generation = results()!.generation
  await pendingLifecycleMutation(doc)
  lifecycle(doc, true)
  await vi.waitFor(() => {
    expect(results()!.generation).toBeGreaterThan(generation)
    expect(results()?.results[0]?.state).toBe('attached')
  })
})

test('persisted lifecycle retains the original checking deadline', async () => {
  const result = await commands.anchorLifecycleScenario(
    'persisted-deadline',
    VIOLATION_REPORTER_SCRIPT_BODY,
  )
  if (result.scenario !== 'persisted-deadline')
    throw new Error('Wrong lifecycle scenario')
  expect(result.initial.states).toEqual(['checking'])
  expect(result.beforeDeadline.states).toEqual(['checking'])
  expect(result.after.states).toEqual(['needs-check'])
  expect(result.after.generation).toBeGreaterThan(result.initial.generation)
}, 15000)

test('non-persisted lifecycle removes paint and cancels pending reports', async () => {
  const result = await commands.anchorLifecycleScenario(
    'unload',
    VIOLATION_REPORTER_SCRIPT_BODY,
  )
  if (result.scenario !== 'unload') throw new Error('Wrong lifecycle scenario')
  expect(result.initial.states).toEqual(['attached', 'checking'])
  expect(result.initial.paintCount).toBeGreaterThan(0)
  expect(result.initial.badgeConnected).toBe(true)
  expect(result.initial.verdictCount).toBeGreaterThan(0)
  expect(result.immediate.paintCount).toBe(0)
  expect(result.immediate.badgeConnected).toBe(false)
  expect(result.after.generation).toBe(result.initial.generation)
  expect(result.after.verdictCount).toBe(result.initial.verdictCount)
  expect(result.after.paintCount).toBe(0)
}, 15000)

test.each([
  [true, false],
  [true, true],
  [false, false],
  [false, true],
])(
  'lifecycle uses captured native persistence despite authored properties: persisted=%s, throwing=%s',
  async (persisted, throwing) => {
    const doc = await fixture('<p>selected words</p>')
    send('comment-highlights', { highlights: [lifecycleHighlight] })
    await vi.waitFor(() =>
      expect(results()?.results[0]?.state).toBe('attached'),
    )
    const realm = doc.defaultView as Window & typeof globalThis
    const prototype = realm.PageTransitionEvent.prototype
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'persisted')!
    try {
      Object.defineProperty(prototype, 'persisted', {
        configurable: true,
        get() {
          if (throwing) throw new Error('authored getter')
          return !persisted
        },
      })
      const event = new realm.PageTransitionEvent('pagehide', { persisted })
      Object.defineProperty(event, 'persisted', {
        get() {
          if (throwing) throw new Error('authored property')
          return !persisted
        },
      })
      realm.dispatchEvent(event)
      expect(registry(doc).size > 0).toBe(persisted)
      if (persisted) {
        const invalid = new realm.Event('pagehide')
        Object.defineProperty(invalid, 'persisted', { value: true })
        realm.dispatchEvent(invalid)
        expect(registry(doc).size).toBe(0)
      }
    } finally {
      Object.defineProperty(prototype, 'persisted', descriptor)
    }
  },
)

// Real iframe selection exercises the shipped bundle, including creation context.
test.each([
  '<h1>Teams</h1><h2>Hiring</h2><ul><li>Alice Bob</li></ul><h3>Details</h3><h2>Training</h2><ul><li id="target">Alice Bob</li></ul>',
  '<section><h1>Teams</h1><section><h4>Skipped</h4><h3>Details</h3></section><h2>Training</h2><div data-anchor-ignore><h1>Ignored</h1></div><p id="target">Alice Bob</p></section>',
])(
  'captures heading hierarchy and smallest block in a real selection: %s',
  async (pageHtml) => {
    await fixture(pageHtml)
    await commands.selectAnchorText('#target', 0, '#target', 9)
    const message = await selection()
    expect(message.quotedText).toBe('Alice Bob')
    expect(message.locus).toEqual({
      headings: ['Teams', 'Training'],
      block_text: 'Alice Bob',
    })
  },
)

test('centers real selection context on a later duplicate in a long block', async () => {
  const text =
    'a'.repeat(100) + 'quote' + 'b'.repeat(1095) + 'quote' + 'c'.repeat(595)
  await fixture(
    `<p id="target" style="display:block;width:360px;font:10px/12px monospace;word-break:break-all">${text}</p>`,
  )
  await commands.selectAnchorText('#target', 1200, '#target', 1205)
  expect((await selection()).locus).toEqual({
    headings: [],
    block_text: text.slice(902, 1502),
  })
})

test.each([24, 25, 26, 16000, 16001, 1_100_001])(
  'element captures preserve raw boundaries and reattach full-text fingerprints: %i',
  async (length) => {
    const text =
      length < 30
        ? 'x'.repeat(length)
        : '😀'.repeat(Math.floor(length / 2)) + (length % 2 ? 'z' : '')
    const doc = await fixture(`<p id="picked">${text}</p>`)
    send('annotate-mode', { enabled: true })
    // test-wait: elapsed-time — annotate mode must reach the frame before the click.
    await new Promise((resolve) => setTimeout(resolve, 30))
    const encoder = vi.spyOn(
      (frame.contentWindow as unknown as { TextEncoder: typeof TextEncoder })
        .TextEncoder.prototype,
      'encode',
    )
    doc.querySelector<HTMLElement>('#picked')!.click()
    // Hashing 1.1M characters can outlast waitFor's 1s default on CI WebKit.
    const hashing = { timeout: 15000 }
    await vi.waitFor(
      () =>
        expect(
          messages.some(
            (m) => (m as { kind: string }).kind === 'element-annotate',
          ),
        ).toBe(true),
      hashing,
    )
    const observation = messages.find(
      (m) => (m as { kind: string }).kind === 'element-annotate',
    ) as unknown as {
      label: string
      ownText?: string
      ownTextHash?: string
      ownTextExcerpt?: string
      selector: string
      tagName: string
      contextText: string
    }
    expect(observation.label).toBe(
      `p "${text.slice(0, 25)}${length > 25 ? '…' : ''}"`,
    )
    if (length <= 16000) {
      expect(observation.ownText).toBe(text)
      expect(observation).not.toHaveProperty('ownTextHash')
      expect(observation).not.toHaveProperty('ownTextExcerpt')
      expect(encoder).not.toHaveBeenCalled()
    } else {
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(text),
      )
      const hex = Array.from(new Uint8Array(digest), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('')
      expect(observation).not.toHaveProperty('ownText')
      expect(observation.ownTextHash).toBe(hex)
      expect(observation.ownTextExcerpt).toBe(text.slice(0, 16000))
    }
    encoder.mockRestore()
    const verify = async (id: number, attached: boolean) => {
      send('verify-anchors', {
        verificationId: id,
        anchors: [{ ...observation, kind: 'element', thread: 'picked' }],
      })
      await vi.waitFor(
        () =>
          expect(
            messages.some((m) => {
              const v = m as unknown as {
                kind: string
                verificationId: number
                verdicts: { attached: boolean }[]
              }
              return (
                v.kind === 'anchor-verdicts' &&
                v.verificationId === id &&
                v.verdicts[0]!.attached === attached
              )
            }),
          ).toBe(true),
        hashing,
      )
    }
    await verify(1, true)
    doc.querySelector('#picked')!.textContent =
      text.slice(0, Math.floor(length / 2)) +
      'changed' +
      text.slice(Math.floor(length / 2))
    await verify(2, false)
  },
  30000,
)

test('legacy element text preserves identity while textless peers remain selector-only', async () => {
  const digestLooking = 'a'.repeat(64)
  const doc = await fixture(
    `<p id="raw">${digestLooking}</p><p id="empty"></p><p></p><p id="normalized"> spaced   words </p><div>before</div><p id="duplicate">same</p><div>after</div><p>same</p>`,
  )
  send('annotate-mode', { enabled: true })
  // test-wait: elapsed-time — annotate mode must reach the frame before the click.
  await new Promise((resolve) => setTimeout(resolve, 30))
  doc.querySelector<HTMLElement>('#empty')!.click()
  await vi.waitFor(() =>
    expect(
      messages.some((m) => (m as { kind: string }).kind === 'element-annotate'),
    ).toBe(true),
  )
  const captured = messages.find(
    (m) => (m as { kind: string }).kind === 'element-annotate',
  ) as unknown as Record<string, unknown>
  expect(captured).toMatchObject({
    ownText: '',
    label: 'p',
    tagName: 'P',
    kind: 'element-annotate',
  })
  expect(captured).not.toHaveProperty('ownTextHash')
  expect(captured).not.toHaveProperty('ownTextExcerpt')
  doc.querySelector('#empty')!.textContent = 'replacement'
  const anchors = [
    { thread: 'raw', selector: '#raw', ownText: digestLooking },
    { thread: 'normalized', selector: '#normalized', ownText: 'spaced words' },
    {
      thread: 'duplicate',
      selector: '#duplicate',
      ownText: 'same',
      contextText: 'same [before: before] [after: after]',
    },
    { thread: 'empty', selector: '#empty', ownText: '' },
    { thread: 'absent', selector: '#empty' },
    { thread: 'missing', selector: '#missing' },
    { thread: 'mismatch', selector: '#raw', ownText: 'changed' },
  ].map((a) => ({ ...a, kind: 'element', tagName: 'P' }))
  send('verify-anchors', { verificationId: 50, anchors })
  await vi.waitFor(() =>
    expect(
      messages.some(
        (m) =>
          (m as unknown as { verificationId: number }).verificationId === 50,
      ),
    ).toBe(true),
  )
  const result = messages.find(
    (m) => (m as unknown as { verificationId: number }).verificationId === 50,
  ) as unknown as { verdicts: { thread: string; attached: boolean }[] }
  expect(result.verdicts.map((v) => [v.thread, v.attached])).toEqual([
    ['raw', true],
    ['normalized', true],
    ['duplicate', true],
    ['empty', true],
    ['absent', true],
    ['missing', false],
    ['mismatch', false],
  ])
})

test('oversized duplicate elements use context and never the reader excerpt to match', async () => {
  const text = 'x'.repeat(16001)
  const doc = await fixture(
    `<div>before</div><p id="picked">${text}</p><div>after</div><p>${text}</p>`,
  )
  send('annotate-mode', { enabled: true })
  // test-wait: elapsed-time — annotate mode must reach the frame before the click.
  await new Promise((resolve) => setTimeout(resolve, 30))
  doc.querySelector<HTMLElement>('#picked')!.click()
  await vi.waitFor(() =>
    expect(
      messages.some((m) => (m as { kind: string }).kind === 'element-annotate'),
    ).toBe(true),
  )
  const captured = messages.find(
    (m) => (m as { kind: string }).kind === 'element-annotate',
  ) as unknown as Record<string, unknown>
  const anchor = {
    ...captured,
    ownTextExcerpt: 'unrelated reader context',
    kind: 'element',
    thread: 'duplicate',
  }
  send('verify-anchors', { verificationId: 61, anchors: [anchor] })
  await vi.waitFor(() =>
    expect(
      messages.some(
        (m) =>
          (m as unknown as { verificationId: number }).verificationId === 61,
      ),
    ).toBe(true),
  )
  const first = messages.find(
    (m) => (m as unknown as { verificationId: number }).verificationId === 61,
  ) as unknown as { verdicts: { attached: boolean }[] }
  expect(first.verdicts[0]!.attached).toBe(true)
  doc.querySelector('div')!.textContent = 'different surroundings'
  send('verify-anchors', { verificationId: 62, anchors: [anchor] })
  await vi.waitFor(() =>
    expect(
      messages.some(
        (m) =>
          (m as unknown as { verificationId: number }).verificationId === 62,
      ),
    ).toBe(true),
  )
  const second = messages.find(
    (m) => (m as unknown as { verificationId: number }).verificationId === 62,
  ) as unknown as { verdicts: { attached: boolean }[] }
  expect(second.verdicts[0]!.attached).toBe(false)
})

test('oversized anchors hash only peers above the normalized UTF-16 boundary', () => {
  const doc = new DOMParser().parseFromString(
    '<p id="short"></p><p id="long"></p>',
    'text/html',
  )
  doc.querySelector('#short')!.textContent = '  ' + '😀'.repeat(8000) + '  '
  const long = doc.querySelector('#long')!
  long.textContent = '😀'.repeat(8000) + 'x'
  const digest = textHash(long.textContent)
  const hash = vi.spyOn(TextEncoder.prototype, 'encode')
  try {
    expect(
      findElement({ doc } as ReporterState, {
        kind: 'element',
        thread: '1',
        selector: '#long',
        tagName: 'P',
        ownTextHash: digest,
        ownTextExcerpt: long.textContent.slice(0, 16000),
        contextText: '',
      }),
    ).toBe(long)
    expect(hash).toHaveBeenCalledTimes(1)
    expect(hash).toHaveBeenCalledWith(long.textContent)
  } finally {
    hash.mockRestore()
  }
})
