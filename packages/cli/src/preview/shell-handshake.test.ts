// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableJavaScriptEvaluation":true,"enableIframePageLoading":true}}
import { afterEach, expect, test, vi } from 'vitest'
import { renderPreviewShell } from './shell.js'
import { PREVIEW_MESSAGES } from './messages.generated.js'

type Posted = Record<string, unknown>

let cleanup: (() => void) | undefined

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function mountShell({ announceFirst = false } = {}) {
  const listeners = vi.spyOn(window, 'addEventListener')
  const events = Object.assign(new EventTarget(), { close() {} })
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', function () {
    return events
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ annotations: [], revision: 'r1' })),
  )
  const shell = new DOMParser().parseFromString(
    renderPreviewShell({
      fileName: 'sample.html',
      resumeCommand: 'artifactshare preview sample.html',
      shareOrigin: 'https://example.com',
      messages: PREVIEW_MESSAGES,
    }).replace('src="/artifact"', ''),
    'text/html',
  )
  const script = shell.querySelector('script')!.textContent!
  shell.querySelector('script')!.remove()
  document.body.innerHTML = shell.body.innerHTML
  const frame = document.querySelector('iframe')!
  let frameSource = ''
  vi.spyOn(frame, 'src', 'get').mockImplementation(() => frameSource)
  vi.spyOn(frame, 'src', 'set').mockImplementation((value) => {
    frameSource = value
  })
  const post = vi
    .spyOn(frame.contentWindow!, 'postMessage')
    .mockImplementation(() => {})
  const fromFrame = (data: Posted, origin = 'null', source = frame) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: source.contentWindow,
        origin,
        data,
      }),
    )
  const announce = (origin?: string) =>
    fromFrame({ source: 'artifactshare', kind: 'ready' }, origin)
  if (announceFirst) announce()
  const executable = document.createElement('script')
  executable.textContent = script
  document.body.appendChild(executable)
  cleanup = () => {
    for (const [type, listener] of listeners.mock.calls)
      window.removeEventListener(type, listener)
    listeners.mockRestore()
  }
  const sent = (kind: string) =>
    post.mock.calls
      .map(([message]) => message as Posted)
      .filter((message) => message.kind === kind)
  const answer = (ack: Posted, sequence = 1) =>
    fromFrame({
      source: 'artifactshare',
      kind: 'ready',
      previewCapability: ack.previewCapability,
      documentGeneration: ack.documentGeneration,
      sequence,
      challenge: ack.challenge,
      token: 'c'.repeat(64),
    })
  return { events, frame, announce, answer, fromFrame, sent }
}

test.each([
  ['the shell starts first', false],
  ['the frame announced before the shell listened', true],
])(
  'acknowledges the frame once when %s, and sends nothing again on a timer',
  async (_order, announceFirst) => {
    const { announce, answer, sent } = mountShell({ announceFirst })
    expect(sent('hello')).toHaveLength(1)
    expect(sent('ready-check')).toHaveLength(0)
    announce()
    const [ack] = sent('ready-check')
    expect(sent('ready-check')).toHaveLength(1)
    expect(ack).toMatchObject({
      source: 'artifactshare-parent',
      documentGeneration: 1,
      challenge: ack!.previewCapability,
    })
    expect(ack!.previewCapability).toMatch(/^[a-f0-9]{64}$/)
    await vi.advanceTimersByTimeAsync(0)
    answer(ack!)
    expect(sent('verify-anchors').at(-1)).toMatchObject({
      previewCapability: ack!.previewCapability,
      documentGeneration: 1,
    })
    const verifications = sent('verify-anchors').length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sent('hello')).toHaveLength(1)
    expect(sent('ready-check')).toHaveLength(1)
    expect(sent('verify-anchors')).toHaveLength(verifications)
  },
)

test('ignores a ready from another origin or another window', () => {
  const { announce, fromFrame, sent } = mountShell()
  announce('https://example.com')
  const impostor = document.createElement('iframe')
  document.body.appendChild(impostor)
  fromFrame({ source: 'artifactshare', kind: 'ready' }, 'null', impostor)
  expect(sent('ready-check')).toHaveLength(0)
  announce()
  expect(sent('ready-check')).toHaveLength(1)
})

test('a reloaded document gets a new acknowledgement, and the old one stops counting', async () => {
  const { events, announce, answer, fromFrame, sent, frame } = mountShell()
  announce()
  const [first] = sent('ready-check')
  answer(first!)
  await vi.advanceTimersByTimeAsync(0)
  events.dispatchEvent(
    new MessageEvent('reload', {
      data: JSON.stringify({ revision: 'r2' }),
    }),
  )
  expect(frame.src).toContain('r2')
  announce()
  const second = sent('ready-check')[1]!
  expect(second.documentGeneration).toBe(2)
  expect(second.previewCapability).not.toBe(first!.previewCapability)
  const toggle = document.querySelector<HTMLButtonElement>('#modeToggle')!
  if (toggle.getAttribute('aria-checked') === 'false') toggle.click()
  const pick = {
    source: 'artifactshare',
    kind: 'element-annotate',
    sequence: 5,
    selector: 'p',
    label: 'Text',
    contextText: 'Text',
    ownText: 'Text',
    tagName: 'P',
    rect: { top: 0, left: 0, width: 10, height: 10 },
  }
  fromFrame({
    ...pick,
    previewCapability: first!.previewCapability,
    documentGeneration: first!.documentGeneration,
  })
  expect(document.querySelector('#popTarget')!.textContent).toBe('')
  fromFrame({
    ...pick,
    previewCapability: second.previewCapability,
    documentGeneration: second.documentGeneration,
  })
  expect(document.querySelector('#popTarget')!.textContent).toBe('Text')
})
