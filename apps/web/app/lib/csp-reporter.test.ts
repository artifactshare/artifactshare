// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  READY_CHECK_MESSAGE_KIND,
  PARENT_MESSAGE_SOURCE,
  SANDBOX_EXTERNAL_LINK_POLICY_MESSAGE,
  SANDBOX_HELLO_MESSAGE,
  SANDBOX_READY_CHECK_MESSAGE,
  acceptSandboxToken,
  canUseOsHandler,
  ensureSandboxChallenge,
  parseSandboxMessage,
  parseTextLocus,
} from './csp-reporter'
import { createReporterState } from '../../../../packages/viewer-kit/src/reporter/state.js'
import {
  announce,
  onReadyCheck,
} from '../../../../packages/viewer-kit/src/reporter/messaging.js'
import {
  createMessagePayload,
  send,
  readEventValue,
} from '../../../../packages/viewer-kit/src/reporter/send.js'
import { hitComment } from '../../../../packages/viewer-kit/src/reporter/badges.js'
import {
  handleMutations,
  installAnchorObserver,
} from '../../../../packages/viewer-kit/src/reporter/mutations.js'
import { svgTextRange } from '../../../../packages/viewer-kit/src/reporter/svg-overlay.js'
import { setSvgHighlightState } from '../../../../packages/viewer-kit/src/reporter/comment-style.js'
import { installMermaidResults } from '../../../../packages/viewer-kit/src/reporter/mermaid.js'

import { VIOLATION_REPORTER_SCRIPT_BODY } from '../../../../packages/viewer-kit/src/reporter.generated.js'

import { installCspViolations } from '../../../../packages/viewer-kit/src/reporter/csp-violations.js'
import { installMediaPermissionRequests } from '../../../../packages/viewer-kit/src/reporter/media-permissions.js'

const isSandboxMessage = (value: unknown) => parseSandboxMessage(value) !== null

test('generated reporter body is ASCII so CSP hashes do not depend on document encoding', () => {
  expect(VIOLATION_REPORTER_SCRIPT_BODY).not.toMatch(/[\u0080-\uffff]/)
})

function state() {
  return createReporterState(window)
}
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test.each(['error', 'unhandledrejection'])(
  'CSP reporter does not infer violations from %s error messages',
  (kind) => {
    vi.useFakeTimers()
    const ctx = state()
    const post = vi.spyOn(ctx.primordials, 'savedPostMessage')
    const events = new EventTarget()
    const documentEvents = new EventTarget()
    vi.spyOn(ctx.win as EventTarget, 'addEventListener').mockImplementation(
      events.addEventListener.bind(events),
    )
    vi.spyOn(ctx.doc as EventTarget, 'addEventListener').mockImplementation(
      documentEvents.addEventListener.bind(documentEvents),
    )
    ctx.readyChallenge = 'synthetic-challenge'
    installCspViolations(ctx)
    const error = new EvalError(
      'Refused to evaluate because unsafe-eval is blocked by Content Security Policy',
    )
    events.dispatchEvent(
      Object.assign(new Event(kind), { error, reason: error }),
    )
    vi.runAllTimers()
    expect(post).not.toHaveBeenCalled()

    documentEvents.dispatchEvent(
      Object.assign(new Event('securitypolicyviolation'), {
        effectiveDirective: 'script-src',
        blockedURI: 'eval',
      }),
    )
    expect(post).toHaveBeenCalledExactlyOnceWith(
      ctx.primordials.savedParent,
      {
        source: 'artifactshare',
        kind: 'csp-violation',
        directive: 'script-src',
        blockedURI: 'eval',
        sourceFile: null,
        lineNumber: null,
      },
      '*',
    )
  },
)

describe('isSandboxMessage', () => {
  test('rejects untrusted frame control messages', () => {
    expect(
      isSandboxMessage({ source: 'artifactshare', kind: 'unauthorized' }),
    ).toBe(false)
    expect(
      isSandboxMessage({ source: 'artifactshare', kind: 'not-found' }),
    ).toBe(false)
  })

  test('accepts reporter messages', () => {
    expect(isSandboxMessage({ source: 'artifactshare', kind: 'ready' })).toBe(
      true,
    )
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'link-clicked',
        href: 'https://artifactshare.com/a/abc123def4',
      }),
    ).toBe(true)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'mermaid-render-request',
        renderToken: 'current-document',
        diagrams: [
          { id: 'artifactshare-mermaid-0', source: 'flowchart LR\nA --> B' },
        ],
      }),
    ).toBe(true)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'ready',
        challenge: 'c',
        token: 'a'.repeat(64),
      }),
    ).toBe(true)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'link-clicked',
        href: '/x',
        token: 't',
      }),
    ).toBe(true)
  })

  test('rejects malformed security fields', () => {
    expect(
      isSandboxMessage({ source: 'artifactshare', kind: 'ready', token: 1 }),
    ).toBe(false)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'mermaid-render-request',
        renderToken: 'current-document',
        diagrams: [{ id: '../other', source: 'flowchart LR' }],
      }),
    ).toBe(false)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'mermaid-render-request',
        renderToken: '',
        diagrams: [{ id: 'artifactshare-mermaid-0', source: 'flowchart LR' }],
      }),
    ).toBe(false)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'link-clicked',
        href: '/x',
        token: 1,
      }),
    ).toBe(false)
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'media-permission-request',
        feature: 'camera',
      }),
    ).toBe(false)
  })

  test('accepts a bare media permission request', () => {
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'media-permission-request',
      }),
    ).toBe(true)
  })
})

describe('media permission requests', () => {
  const mediaRequest = [
    window,
    { source: 'artifactshare', kind: 'media-permission-request' },
    '*',
  ]
  const acknowledge = (ctx: ReturnType<typeof state>) =>
    onReadyCheck(
      ctx,
      new MessageEvent('message', {
        source: window,
        data: { ...SANDBOX_READY_CHECK_MESSAGE, challenge: 'c' },
      }),
    )

  test('asks the parent once it is ready when an inline script uses getUserMedia', () => {
    const ctx = state()
    const post = vi.fn()
    ctx.primordials.savedPostMessage = post
    installMediaPermissionRequests(ctx)
    document.body.innerHTML =
      '<script>navigator.mediaDevices.getUserMedia({ audio: true })</script>'
    document.dispatchEvent(new Event('DOMContentLoaded'))
    expect(post).not.toHaveBeenCalledWith(...mediaRequest)
    acknowledge(ctx)
    expect(post).toHaveBeenCalledWith(...mediaRequest)
  })

  test('stays quiet when the only script naming the media APIs is the reporter', () => {
    const ctx = state()
    const post = vi.fn()
    ctx.primordials.savedPostMessage = post
    const reporter = document.createElement('script')
    reporter.type = 'text/plain'
    reporter.textContent = VIOLATION_REPORTER_SCRIPT_BODY
    document.body.replaceChildren(reporter)
    const currentScript = vi
      .spyOn(document, 'currentScript', 'get')
      .mockReturnValue(reporter)
    installMediaPermissionRequests(ctx)
    currentScript.mockRestore()
    document.dispatchEvent(new Event('DOMContentLoaded'))
    acknowledge(ctx)
    expect(post).not.toHaveBeenCalledWith(...mediaRequest)
  })

  test('asks the parent when the browser refuses getDisplayMedia', async () => {
    const refusal = Object.assign(new Error('blocked'), {
      name: 'NotAllowedError',
    })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia: () => Promise.reject(refusal) },
    })
    const ctx = state()
    const post = vi.fn()
    ctx.primordials.savedPostMessage = post
    installMediaPermissionRequests(ctx)
    acknowledge(ctx)
    await expect(navigator.mediaDevices.getDisplayMedia()).rejects.toBe(refusal)
    expect(post).toHaveBeenCalledWith(...mediaRequest)
  })
})

describe('security acceptance helpers', () => {
  test('reuses a challenge for probes and creates a fresh one when absent', () => {
    const first = ensureSandboxChallenge(null)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(ensureSandboxChallenge(first)).toBe(first)
    expect(ensureSandboxChallenge(null)).not.toBe(first)
  })

  test('registers only the first non-empty token for the current challenge', () => {
    expect(acceptSandboxToken(null, 'current', 'current', '')).toBeNull()
    expect(acceptSandboxToken(null, null, 'current', 'first')).toBeNull()
    expect(acceptSandboxToken(null, 'current', 'old', 'first')).toBeNull()
    expect(acceptSandboxToken(null, 'current', 'other', 'first')).toBeNull()
    expect(acceptSandboxToken(null, 'current', 'current', 'first')).toBe(
      'first',
    )
    expect(acceptSandboxToken('first', 'current', 'current', 'second')).toBe(
      'first',
    )
  })

  test('allows OS handlers only for an active exact token', () => {
    expect(canUseOsHandler('token', 'token', true)).toBe(true)
    expect(canUseOsHandler(null, 'token', true)).toBe(false)
    expect(canUseOsHandler('token', undefined, true)).toBe(false)
    expect(canUseOsHandler('token', 'other', true)).toBe(false)
    expect(canUseOsHandler('token', 'token', false)).toBe(false)
    expect(canUseOsHandler(null, null, true)).toBe(false)
  })
})

describe('injected security primitives', () => {
  test('does not expose security fields through Object.prototype setters', () => {
    const ctx = state()
    let observed: unknown
    Object.defineProperty(Object.prototype, 'token', {
      configurable: true,
      set(value) {
        observed = value
      },
    })
    try {
      const payload = createMessagePayload(ctx.primordials, {
        kind: 'ready',
        token: 'synthetic-token',
      })
      expect(observed).toBeUndefined()
      expect(Object.getPrototypeOf(payload)).toBeNull()
      expect(payload.token).toBe('synthetic-token')
    } finally {
      delete (Object.prototype as Record<string, unknown>).token
    }
  })
  test('uses the saved parent postMessage after authored code replaces the method', () => {
    const original = window.postMessage
    const delivered = vi.fn()
    const redirected = vi.fn()
    try {
      window.postMessage = delivered
      const ctx = state()
      window.postMessage = redirected
      send(ctx, { kind: 'ready', token: 'synthetic-token' })
      expect(delivered).toHaveBeenCalledWith(
        { source: 'artifactshare', kind: 'ready', token: 'synthetic-token' },
        '*',
      )
      expect(redirected).not.toHaveBeenCalled()
    } finally {
      window.postMessage = original
    }
  })

  test('fails closed when a captured event getter is absent or throws', () => {
    const ctx = state(),
      event = new Event('click')
    expect(readEventValue(ctx, null, event)).toBeNull()
    expect(
      readEventValue(
        ctx,
        () => {
          throw new Error('unavailable')
        },
        event,
      ),
    ).toBeNull()
    expect(readEventValue(ctx, () => 0, event)).toBe(0)
  })
})

describe('text highlight hit testing', () => {
  test.each([
    { type: 'click', isTrusted: true, detail: 1, hit: true },
    { type: 'click', isTrusted: true, detail: 0, hit: false },
    { type: 'click', isTrusted: true, detail: 1, pointerType: '', hit: false },
    {
      type: 'click',
      isTrusted: true,
      detail: 1,
      mozInputSource: 6,
      hit: false,
    },
    {
      type: 'click',
      isTrusted: true,
      detail: 1,
      pointerType: 'mouse',
      mozInputSource: 1,
      hit: true,
    },
    { type: 'click', isTrusted: false, detail: 1, hit: false },
    { type: 'click', isTrusted: false, detail: 0, hit: false },
    { type: 'pointerdown', isTrusted: true, detail: 0, hit: true },
  ])(
    '$type trusted=$isTrusted detail=$detail hit=$hit',
    ({ hit, ...event }) => {
      const ctx = state()
      // Geometry and trust are browser inputs; the production hit test owns the policy.
      ctx.primordials.trustedGetter = undefined
      const badge = document.createElement('button')
      const measure = vi.fn(() => [new DOMRect(0, 0, 100, 20)])
      ctx.badges.push({
        badge,
        highlight: { threadId: 'quote', quotedText: 'quote' },
        measure,
      })
      expect(
        hitComment(ctx, { ...event, clientX: 0, clientY: 0 } as MouseEvent),
      ).toBe(hit ? badge : null)
      expect(measure).toHaveBeenCalledTimes(hit ? 1 : 0)
    },
  )
})

describe('readiness handshake', () => {
  test('announces a bare ready until the parent acknowledges it', () => {
    const ctx = state()
    ctx.documentToken = 'synthetic-token'
    const post = vi.fn()
    ctx.primordials.savedPostMessage = post
    announce(ctx)
    expect(post).toHaveBeenLastCalledWith(
      window,
      { source: 'artifactshare', kind: 'ready' },
      '*',
    )
    onReadyCheck(
      ctx,
      new MessageEvent('message', {
        source: window,
        data: {
          ...SANDBOX_READY_CHECK_MESSAGE,
          challenge: 'synthetic-challenge',
        },
      }),
    )
    post.mockClear()
    announce(ctx)
    expect(post).toHaveBeenCalledWith(
      window,
      {
        source: 'artifactshare',
        kind: 'ready',
        token: 'synthetic-token',
        challenge: 'synthetic-challenge',
      },
      '*',
    )
  })
  test('names the parent messages of the handshake', () => {
    expect(SANDBOX_HELLO_MESSAGE).toEqual({
      source: PARENT_MESSAGE_SOURCE,
      kind: 'hello',
    })
    expect(SANDBOX_READY_CHECK_MESSAGE).toEqual({
      source: PARENT_MESSAGE_SOURCE,
      kind: READY_CHECK_MESSAGE_KIND,
    })
    expect(SANDBOX_EXTERNAL_LINK_POLICY_MESSAGE).toEqual({
      source: PARENT_MESSAGE_SOURCE,
      kind: 'external-link-policy',
      mode: 'parent',
    })
  })
  test('answers only parent ready checks with a nonempty challenge', () => {
    const ctx = state()
    ctx.documentToken = 'synthetic-token'
    const post = vi.fn()
    ctx.primordials.savedPostMessage = post
    const data = {
      ...SANDBOX_READY_CHECK_MESSAGE,
      challenge: 'synthetic-challenge',
    }
    onReadyCheck(ctx, new MessageEvent('message', { source: null, data }))
    onReadyCheck(
      ctx,
      new MessageEvent('message', {
        source: window,
        data: { ...data, challenge: '' },
      }),
    )
    expect(post).not.toHaveBeenCalled()
    onReadyCheck(ctx, new MessageEvent('message', { source: window, data }))
    expect(post).toHaveBeenCalledWith(
      window,
      {
        source: 'artifactshare',
        kind: 'ready',
        token: 'synthetic-token',
        challenge: 'synthetic-challenge',
      },
      '*',
    )
    expect(Object.getPrototypeOf(post.mock.calls[0]![1])).toBeNull()
  })
})

test('observer watches ancestors but ignores reporter-owned attributes and unrelated text', () => {
  document.body.innerHTML =
    '<main data-comment-content>quote</main><aside data-anchor-ignore></aside>'
  const ctx = state()
  ctx.pendingHighlights = [{ threadId: 'quote', quotedText: 'quote' }]
  const schedule = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  const observe = vi.spyOn(window.MutationObserver.prototype, 'observe')
  const observer = installAnchorObserver(ctx)
  expect(observe).toHaveBeenCalledWith(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  const record = (target: Node, type: MutationRecordType) =>
    ({ target, type, attributeName: 'style' }) as MutationRecord
  handleMutations(ctx, [record(document.body, 'attributes')])
  expect(schedule).toHaveBeenCalledOnce()
  expect(ctx.resolveTimer).toBeUndefined()
  ctx.badgePositionFrame = 0
  handleMutations(ctx, [record(document.querySelector('aside')!, 'attributes')])
  handleMutations(ctx, [record(document.body, 'characterData')])
  expect(schedule).toHaveBeenCalledOnce()
  expect(observe).toHaveBeenCalledOnce()
  observer.disconnect()
})

describe('SVG source-to-glyph mapping', () => {
  function mapSvgRange(
    value: string,
    quote: string,
    count: number,
    inTspan = true,
  ) {
    document.body.innerHTML =
      '<svg><text>\n  <tspan>First</tspan>\n  <tspan id="selected"></tspan>\n</text></svg>'
    const text = document.querySelector('text')!
    let container = inTspan ? document.querySelector('#selected')! : text
    if (!inTspan) text.textContent = ''
    container.textContent = value
    Object.defineProperty(text, 'getNumberOfChars', {
      value: () => (inTspan ? 12 : count),
      configurable: true,
    })
    if (inTspan)
      Object.defineProperty(container, 'getNumberOfChars', {
        value: () => count,
      })
    const range = document.createRange()
    range.setStart(container.firstChild!, value.indexOf(quote))
    range.setEnd(container.firstChild!, value.indexOf(quote) + quote.length)
    return { groups: svgTextRange(state(), [range]), container }
  }
  test('uses tspan-local glyph indexes despite indentation and sibling text', () => {
    const { groups, container } = mapSvgRange('Second', 'Second', 6)
    expect(groups).toEqual([{ text: container, start: 0, end: 6 }])
  })
  test('maps collapsed whitespace within a text content element', () => {
    const { groups, container } = mapSvgRange(
      'First    Second',
      'Second',
      12,
      false,
    )
    expect(groups).toEqual([{ text: container, start: 6, end: 12 }])
  })
  test('keeps preserved whitespace indexes when SVG reports every character', () => {
    const { groups, container } = mapSvgRange('First    Second', 'Second', 15)
    expect(groups).toEqual([{ text: container, start: 9, end: 15 }])
  })
  test('does not invent indexes when neither source map agrees with the browser', () => {
    expect(mapSvgRange('Second', 'Second', 99).groups).toEqual([])
  })
})

test('SVG state changes ignore a forged state label and retain unchanged styles', () => {
  document.body.innerHTML =
    '<svg><rect class="ash-comment-highlight-svg" data-thread-id="svg" data-palette="rgba(255, 200, 0, 0.2)|orange" /></svg>'
  const overlay = document.querySelector('rect')!
  const ctx = state()
  setSvgHighlightState(ctx, 'svg', false)
  expect(overlay.style.stroke).toBe('none')
  overlay.dataset.state = 'active'
  setSvgHighlightState(ctx, 'svg', true)
  expect(overlay.style.stroke).toBe('orange')
  expect(overlay.style.strokeWidth).toBe('2')
  overlay.dataset.state = 'normal'
  setSvgHighlightState(ctx, 'svg', false)
  expect(overlay.style.stroke).toBe('none')
  expect(overlay.style.strokeWidth).toBe('0')
  const styleWrite = vi.fn((target, key, value) =>
    Reflect.set(target, key, value),
  )
  Object.defineProperty(overlay, 'style', {
    value: new Proxy(overlay.style, { set: styleWrite }),
  })
  const write = vi.spyOn(ctx.svgOverlayStyles, 'set')
  setSvgHighlightState(ctx, 'svg', false)
  expect(write).not.toHaveBeenCalled()
  expect(styleWrite).not.toHaveBeenCalled()
  setSvgHighlightState(ctx, 'svg', true)
  expect(styleWrite).toHaveBeenCalled()
  expect(overlay.style.stroke).toBe('orange')
})

test('payload copying never invokes replaceable key-array iterators', () => {
  const ctx = state()
  const message = {
    kind: 'ready' as const,
    challenge: 'synthetic-challenge',
    token: 'synthetic-token',
  }
  let messageReads = 0
  let iteratorCalls = 0
  Object.setPrototypeOf(message, {
    get injected() {
      messageReads++
      return message.token
    },
  })
  const objectKeys = ctx.primordials.objectKeys
  const payload = createMessagePayload(
    {
      objectCreate: ctx.primordials.objectCreate,
      objectKeys(value) {
        const keys = objectKeys(value)
        // Models an authored iterator yielding an inherited key. Do not poison
        // the runner's realm: the generated-output browser test does that in a frame.
        keys[Symbol.iterator] = function* () {
          iteratorCalls++
          yield 'injected'
          for (let index = 0; index < keys.length; index++) yield keys[index]!
          return undefined
        }
        return keys
      },
    },
    message,
  )
  expect(iteratorCalls).toBe(0)
  expect(messageReads).toBe(0)
  expect(Object.getPrototypeOf(payload)).toBeNull()
  expect(payload).toEqual({
    source: 'artifactshare',
    kind: 'ready',
    challenge: 'synthetic-challenge',
    token: 'synthetic-token',
  })
})

test('Mermaid results tolerate a detached block and render subsequent diagrams', () => {
  const ctx = state()
  ctx.readyChallenge = 'synthetic-challenge'
  const detached = document.createElement('pre')
  const attached = document.createElement('pre')
  document.body.appendChild(detached)
  document.body.appendChild(attached)
  ctx.mermaidBlocks = { detached, attached }
  detached.remove()
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><text>Diagram</text></svg>'
  installMermaidResults(ctx, ctx.readyChallenge, [
    { id: 'detached', svg },
    { id: 'attached', svg },
  ])
  expect(document.querySelectorAll('.mermaid-diagram')).toHaveLength(1)
  const diagram = attached.previousElementSibling as HTMLElement
  expect(diagram.tabIndex).toBe(0)
  expect(diagram.getAttribute('role')).toBe('region')
  expect(diagram.getAttribute('aria-label')).toBe('Mermaid diagram')
  expect(diagram.textContent).toBe('Diagram')
  expect(attached.hidden).toBe(true)
  expect(ctx.mermaidBlocks).toEqual({})
})

const validCspReport = {
  source: 'artifactshare',
  kind: 'csp-violation',
  directive: 'script-src',
  blockedURI: 'eval',
  sourceFile: null,
  lineNumber: null,
}
test.each([
  {},
  { sample: '', disposition: 'enforce' },
  { sample: 'a'.repeat(80), disposition: 'report' },
])('accepts legacy and optional CSP metadata %j', (metadata) => {
  expect(isSandboxMessage({ ...validCspReport, ...metadata })).toBe(true)
})
test.each([
  { directive: null },
  { blockedURI: 1 },
  { sourceFile: 3 },
  { sourceFile: undefined },
  { lineNumber: undefined },
  { lineNumber: -1 },
  { lineNumber: Infinity },
  { lineNumber: NaN },
  { lineNumber: '1' },
  { sample: null },
  { sample: 2 },
  { sample: 'a'.repeat(81) },
  { disposition: 'other' },
  { disposition: null },
])('rejects malformed CSP report %j', (invalid) => {
  expect(isSandboxMessage({ ...validCspReport, ...invalid })).toBe(false)
})
test.each([0, 80, 81, 200])(
  'emits at most 80 UTF-16 units from a %i-unit sample',
  (length) => {
    const ctx = state()
    const post = vi.spyOn(ctx.primordials, 'savedPostMessage')
    const events = new EventTarget()
    vi.spyOn(ctx.doc as EventTarget, 'addEventListener').mockImplementation(
      events.addEventListener.bind(events),
    )
    ctx.readyChallenge = 'synthetic-challenge'
    installCspViolations(ctx)
    for (const disposition of ['enforce', 'report']) {
      events.dispatchEvent(
        Object.assign(new Event('securitypolicyviolation'), {
          effectiveDirective: 'script-src',
          blockedURI: 'eval',
          sample: 'x'.repeat(length),
          disposition,
        }),
      )
      expect(post).toHaveBeenLastCalledWith(
        ctx.primordials.savedParent,
        {
          ...validCspReport,
          ...(length > 0 ? { sample: 'x'.repeat(Math.min(length, 80)) } : {}),
          disposition,
        },
        '*',
      )
    }
  },
)

test('buffers parse-time diagnostics until the first valid parent check, then sends once', () => {
  const ctx = state()
  const post = vi
    .spyOn(ctx.primordials, 'savedPostMessage')
    .mockImplementation(() => {})
  const events = new EventTarget()
  vi.spyOn(ctx.doc as EventTarget, 'addEventListener').mockImplementation(
    events.addEventListener.bind(events),
  )
  installCspViolations(ctx)
  const report = (sample: string) =>
    events.dispatchEvent(
      Object.assign(new Event('securitypolicyviolation'), {
        effectiveDirective: 'script-src',
        blockedURI: 'eval',
        sample,
        disposition: 'enforce',
      }),
    )
  report('before hydration')
  expect(post).not.toHaveBeenCalled()
  const data = {
    ...SANDBOX_READY_CHECK_MESSAGE,
    challenge: 'synthetic-challenge',
  }
  onReadyCheck(ctx, new MessageEvent('message', { source: null, data }))
  onReadyCheck(
    ctx,
    new MessageEvent('message', {
      source: window,
      data: { ...data, challenge: '' },
    }),
  )
  expect(post).not.toHaveBeenCalled()
  onReadyCheck(ctx, new MessageEvent('message', { source: window, data }))
  expect(post).toHaveBeenCalledExactlyOnceWith(
    ctx.primordials.savedParent,
    {
      ...validCspReport,
      sample: 'before hydration',
      disposition: 'enforce',
    },
    '*',
  )
  expect(ctx.pendingCspViolationCount).toBe(0)
  expect(Object.keys(ctx.pendingCspViolations)).toHaveLength(0)
  onReadyCheck(ctx, new MessageEvent('message', { source: window, data }))
  expect(post).toHaveBeenCalledTimes(1)
  report('after hydration')
  expect(post).toHaveBeenCalledTimes(2)
  expect(post.mock.calls[1]![1]).toMatchObject({ sample: 'after hydration' })
})

test('bounds diagnostics while waiting for a parent and releases the queue', () => {
  const ctx = state()
  const post = vi
    .spyOn(ctx.primordials, 'savedPostMessage')
    .mockImplementation(() => {})
  const events = new EventTarget()
  vi.spyOn(ctx.doc as EventTarget, 'addEventListener').mockImplementation(
    events.addEventListener.bind(events),
  )
  installCspViolations(ctx)
  for (let index = 0; index < 150; index++) {
    events.dispatchEvent(
      Object.assign(new Event('securitypolicyviolation'), {
        effectiveDirective: 'script-src',
        blockedURI: 'eval',
        sample: `early-${index}`,
      }),
    )
  }
  expect(post).not.toHaveBeenCalled()
  expect(ctx.pendingCspViolationCount).toBe(100)
  onReadyCheck(
    ctx,
    new MessageEvent('message', {
      source: window,
      data: {
        ...SANDBOX_READY_CHECK_MESSAGE,
        challenge: 'synthetic-challenge',
      },
    }),
  )
  expect(post).toHaveBeenCalledTimes(100)
  expect(post.mock.calls[0]![1]).toMatchObject({ sample: 'early-0' })
  expect(post.mock.calls[99]![1]).toMatchObject({ sample: 'early-99' })
  expect(ctx.pendingCspViolationCount).toBe(0)
  expect(Object.keys(ctx.pendingCspViolations)).toHaveLength(0)
})

describe('hash-changed contract', () => {
  const message = {
    source: 'artifactshare',
    kind: 'hash-changed',
    token: 'a'.repeat(64),
    path: '/index.html',
    hash: '#q=abc',
  }
  test.each(['', '#', '#' + 'a'.repeat(2047)])(
    'accepts bounded fragment %s',
    (hash) => {
      expect(isSandboxMessage({ ...message, hash })).toBe(true)
    },
  )
  test.each([
    { hash: '#' + 'a'.repeat(2048) },
    { hash: 'q=abc' },
    { hash: null },
    { hash: 1 },
    { token: undefined },
    { token: 'a'.repeat(63) },
    { token: 'A'.repeat(64) },
    { path: undefined },
  ])('rejects malformed reports %j', (patch) => {
    expect(isSandboxMessage({ ...message, ...patch })).toBe(false)
  })
})

test('optional locus validates exact bounds and strips unknown keys', () => {
  const locus = {
    headings: Array(6).fill('h'.repeat(120)),
    block_text: 'b'.repeat(600),
  }
  expect(parseTextLocus({ ...locus, extra: 'untrusted' })).toEqual(locus)
  for (const value of [
    null,
    undefined,
    1,
    [],
    {},
    { ...locus, headings: Array(7).fill('h') },
    { ...locus, headings: ['h'.repeat(121)] },
    { ...locus, headings: [1] },
    { ...locus, headings: Array(1) },
    {
      ...locus,
      headings: Object.assign(Array(3), { 0: 'Teams', 2: 'Training' }),
    },
    { ...locus, block_text: 'b'.repeat(601) },
  ]) {
    expect(parseTextLocus(value)).toBeUndefined()
  }
})

test.each([
  undefined,
  null,
  { headings: 1, block_text: false },
  { headings: [], block_text: 'x'.repeat(601) },
])(
  'invalid optional locus does not reject the selection protocol: %j',
  (locus) => {
    expect(
      isSandboxMessage({
        source: 'artifactshare',
        kind: 'text-selection',
        token: 'a'.repeat(64),
        selectorFormat: 'normalized-v1',
        textHash: 'b'.repeat(64),
        ambiguousAtCreation: false,
        versionId: null,
        quotedText: 'quote',
        prefixText: '',
        suffixText: '',
        textStart: 0,
        textEnd: 5,
        cssPath: null,
        rect: { top: 0, left: 0, width: 10, height: 10 },
        locus,
      }),
    ).toBe(true)
  },
)

test.each([
  [undefined, true],
  [null, true],
  ['/index.html#/billing', true],
  ['/' + 'x'.repeat(1000), false],
  [42, false],
])('selection location %j is accepted: %s', (targetPath, accepted) => {
  expect(
    isSandboxMessage({
      source: 'artifactshare',
      kind: 'text-selection',
      token: 'a'.repeat(64),
      selectorFormat: 'normalized-v1',
      textHash: 'b'.repeat(64),
      ambiguousAtCreation: false,
      versionId: null,
      quotedText: 'quote',
      prefixText: '',
      suffixText: '',
      textStart: 0,
      textEnd: 5,
      cssPath: null,
      rect: { top: 0, left: 0, width: 10, height: 10 },
      targetPath,
    }),
  ).toBe(accepted)
})

test('Mermaid failures retain source and allow successful neighbors only for matching pending ids', () => {
  const ctx = state()
  ctx.readyChallenge = 'synthetic-challenge'
  const failed = document.createElement('pre')
  failed.textContent = 'invalid source'
  const valid = document.createElement('pre')
  document.body.appendChild(failed)
  document.body.appendChild(valid)
  ctx.mermaidBlocks = { failed, valid }
  installMermaidResults(ctx, 'stale', [{ id: 'failed', svg: '' }])
  installMermaidResults(ctx, ctx.readyChallenge, [{ id: 'unknown', svg: '' }])
  expect(failed.className).toBe('')
  expect(valid.className).toBe('')
  expect(Object.keys(ctx.mermaidBlocks)).toEqual(['failed', 'valid'])
  installMermaidResults(ctx, ctx.readyChallenge, [
    { id: 'failed', svg: '' },
    {
      id: 'valid',
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>A</text></svg>',
    },
  ])
  expect(failed.classList.contains('mermaid-error')).toBe(true)
  expect(failed.hidden).toBe(false)
  expect(failed.textContent).toBe('invalid source')
  expect(failed.dataset.mermaidRendered).toBeUndefined()
  expect(valid.hidden).toBe(true)
  expect(valid.previousElementSibling?.className).toBe('mermaid-diagram')
  expect(ctx.mermaidBlocks).toEqual({})
})
