// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableJavaScriptEvaluation":true,"enableIframePageLoading":true}}
import { afterEach, expect, test, vi } from 'vitest'
import { renderPreviewShell } from './shell.js'
import { PREVIEW_MESSAGES } from './messages.generated.js'
import type {
  PreviewAnnotation,
  PreviewAnnotationStatus,
  PreviewThreadMessage,
} from './contract.js'

const AT = '2026-01-01T00:00:00.000Z'
const closers: (() => void)[] = []

afterEach(() => {
  while (closers.length > 0) closers.pop()!()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function note(
  thread: string,
  index: number,
  body: string,
  author: PreviewThreadMessage['author'] = 'human',
): PreviewThreadMessage {
  return { id: thread + '-m' + index, author, body, created_at: AT }
}

function comment(
  thread: string,
  status: PreviewAnnotationStatus,
  label: string,
  messages: PreviewThreadMessage[],
): PreviewAnnotation {
  return {
    thread,
    generation: 1,
    status,
    anchor: {
      kind: 'element',
      state: 'attached',
      selector: '#' + thread,
      label,
      contextText: label,
    },
    comment: messages[0]?.body ?? '',
    messages,
    batch_id: null,
    created_at: AT,
    updated_at: AT,
    summary: null,
  }
}

async function mountPanel(annotations: PreviewAnnotation[]) {
  const listeners = vi.spyOn(window, 'addEventListener')
  const events = Object.assign(new EventTarget(), { close() {} })
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', function () {
    return events
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ annotations, revision: 'r1' })),
  )
  const source = new DOMParser().parseFromString(
    renderPreviewShell({
      fileName: 'sample.html',
      resumeCommand: 'artifactshare preview sample.html',
      shareOrigin: 'https://example.com',
      messages: PREVIEW_MESSAGES,
    }).replace('src="/artifact"', ''),
    'text/html',
  )
  const script = source.querySelector('script')!.textContent!
  source.querySelector('script')!.remove()
  document.body.innerHTML = source.body.innerHTML
  const frame = document.querySelector('iframe')!
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  const executable = document.createElement('script')
  executable.textContent = script
  document.body.appendChild(executable)
  await vi.advanceTimersByTimeAsync(0)
  closers.push(() => {
    for (const [type, listener] of listeners.mock.calls)
      window.removeEventListener(type, listener as EventListener)
    listeners.mockRestore()
  })
  return {
    panel: () => document.querySelector('#threads')!,
    async arrive(next: PreviewAnnotation[]) {
      events.dispatchEvent(
        new MessageEvent('annotations', {
          data: JSON.stringify({ annotations: next }),
        }),
      )
      await vi.advanceTimersByTimeAsync(0)
    },
  }
}

const heading = comment('alpha', 'requested', 'Heading', [
  note('alpha', 0, 'Make this heading shorter'),
])
const paragraph = comment('beta', 'draft', 'Paragraph', [
  note('beta', 0, 'This paragraph repeats itself'),
])
const footer = comment('gamma', 'requested', 'Footer', [
  note('gamma', 0, 'The footer year is wrong'),
])
const answered = {
  ...heading,
  messages: [...heading.messages, note('alpha', 1, 'Shortened it', 'agent')],
}
const settled: PreviewAnnotation[] = [
  { ...answered, status: 'resolved' },
  paragraph,
  footer,
]

function parts(thread: string) {
  const root = document.querySelector<HTMLElement>(
    '.thread[data-thread="' + thread + '"]',
  )!
  return {
    root,
    head: root.querySelector('.head'),
    message: root.querySelector('.msg'),
  }
}

test.each([
  ['a comment arrives from elsewhere', [heading, paragraph, footer]],
  ['an answer is added to another thread', [answered, paragraph]],
  [
    'another thread is resolved',
    [{ ...heading, status: 'resolved' }, paragraph],
  ],
  ['another thread is removed', [paragraph]],
  ['all three land at once', settled],
])('a thread keeps its own elements when %s', async (_change, next) => {
  const shell = await mountPanel([heading, paragraph])
  const before = parts('beta')
  document
    .querySelector<HTMLButtonElement>('.thread[data-thread="beta"] .draft-del')!
    .focus()

  await shell.arrive(next as PreviewAnnotation[])

  const after = parts('beta')
  expect(after.root).toBe(before.root)
  expect(after.head).toBe(before.head)
  expect(after.message).toBe(before.message)
  const active = document.activeElement
  expect(active?.className).toBe('draft-del')
  expect(active?.closest('.thread')?.getAttribute('data-thread')).toBe('beta')
})

test('a thread keeps the message it still has when another is removed', async () => {
  const shell = await mountPanel([answered, paragraph])
  const before = parts('alpha')
  expect(
    document.querySelectorAll('.thread[data-thread="alpha"] .msg'),
  ).toHaveLength(2)

  await shell.arrive([heading, paragraph])

  const after = parts('alpha')
  expect(after.root).toBe(before.root)
  expect(after.message).toBe(before.message)
  expect(
    Array.from(
      document.querySelectorAll('.thread[data-thread="alpha"] .msg'),
    ).map((message) => message.textContent),
  ).toEqual(['YouMake this heading shorter'])
})

test('the head action swaps in place when a draft is resolved and drafted again', async () => {
  const shell = await mountPanel([paragraph])
  const before = parts('beta')
  const draft = before.head!.querySelector('.draft-del')

  await shell.arrive([{ ...paragraph, status: 'resolved' }])
  expect(parts('beta').root).toBe(before.root)
  expect(before.head!.querySelector('.draft-del')).toBe(null)
  expect(before.head!.querySelector('.reopen-btn')).not.toBe(null)

  await shell.arrive([paragraph])
  const after = parts('beta')
  expect(after.root).toBe(before.root)
  expect(after.head).toBe(before.head)
  expect(after.message).toBe(before.message)
  expect(before.head!.querySelector('.reopen-btn')).toBe(null)
  expect(before.head!.querySelector('.draft-del')).not.toBe(draft)
  expect(
    Array.from(before.head!.children).map((part) => part.className),
  ).toEqual(['num', 'anchor-label', 'state', 'draft-del'])
})

test('two messages sharing an id show once, as the first of them', async () => {
  const twinned = {
    ...paragraph,
    messages: [
      note('beta', 0, 'The body it was saved with'),
      note('beta', 0, 'The body edited in behind it'),
    ],
  }
  const shell = await mountPanel([twinned])
  const shown = () =>
    Array.from(
      document.querySelectorAll('.thread[data-thread="beta"] .msg'),
    ).map((message) => message.textContent)
  expect(shown()).toEqual(['YouThe body it was saved with'])
  const before = parts('beta')

  await shell.arrive([twinned])

  expect(parts('beta').message).toBe(before.message)
  expect(shown()).toEqual(['YouThe body it was saved with'])
})

test('two comments sharing a thread id show once, as the first of them', async () => {
  const twin = {
    ...paragraph,
    comment: 'A second row for one thread',
    messages: [note('beta', 1, 'A second row for one thread')],
  }
  const shell = await mountPanel([paragraph, twin])
  expect(document.querySelectorAll('.thread[data-thread="beta"]')).toHaveLength(
    1,
  )
  expect(
    document.querySelector('.thread[data-thread="beta"] .msg')?.textContent,
  ).toBe('YouA second row for one thread')
  document
    .querySelector<HTMLButtonElement>('.thread[data-thread="beta"] .draft-del')!
    .focus()

  await shell.arrive([paragraph, twin])

  expect(document.activeElement?.className).toBe('draft-del')
  expect(document.querySelectorAll('.thread[data-thread="beta"]')).toHaveLength(
    1,
  )
})

test('an update shows the resolve and the added answer', async () => {
  const shell = await mountPanel([heading, paragraph])
  await shell.arrive(settled)
  expect(
    document.querySelector('.thread[data-thread="alpha"] .state')?.textContent,
  ).toBe('Resolved')
  expect(
    Array.from(
      document.querySelectorAll('.thread[data-thread="alpha"] .msg'),
    ).map((message) => message.textContent),
  ).toEqual(['YouMake this heading shorter', 'AgentShortened it'])
})

test('an updated panel shows what the same comments show from a fresh load', async () => {
  const shell = await mountPanel([heading, paragraph])
  await shell.arrive(settled)
  const updated = shell.panel().innerHTML
  while (closers.length > 0) closers.pop()!()
  document.body.replaceChildren()

  const reloaded = await mountPanel(settled)
  expect(reloaded.panel().innerHTML).toBe(updated)
  expect(updated).toContain('The footer year is wrong')
})
