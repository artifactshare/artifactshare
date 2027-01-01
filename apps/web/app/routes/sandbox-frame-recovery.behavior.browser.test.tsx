import { waitForRealTaskCondition } from '~/test/wait-for-real-task-condition'
import { act, Profiler, type ProfilerOnRenderCallback } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import type { CommentThreadView } from '~/lib/comments'
import { VIOLATION_REPORTER_SCRIPT_BODY } from '~/lib/csp-reporter'
import { SandboxFrame } from './a.$id/+components/sandbox-frame'
import {
  completeSandboxHandshake,
  lastAcknowledgement,
  postFromFrame,
  SANDBOX_TEST_TOKEN,
} from '~/test/sandbox-handshake'

const realNow = performance.now.bind(performance)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const reloadViewerPage = vi.hoisted(() => vi.fn())

vi.mock('./a.$id/+components/reload-viewer-page', () => ({ reloadViewerPage }))

const i18n = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ja' }))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let root: Root | undefined

afterEach(async () => {
  reloadViewerPage.mockClear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

describe('SandboxFrame recovery', () => {
  test.each([
    [
      'en',
      'Content is being updated',
      'Please reload this page shortly.',
      'Reload',
    ],
    [
      'ja',
      '内容を更新しています',
      '少し待ってから、このページを再読み込みしてください。',
      '再読み込み',
    ],
  ] as const)(
    'shows cutover unavailability without probing or recovery in %s',
    async (locale, title, message, reloadLabel) => {
      vi.useFakeTimers()
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      const host = await renderFrame(undefined, false, false, undefined, {
        url: 'https://a-abc123def4--v-7631.usercontent.localhost:5174/.well-known/artifactshare-delivery-unavailable',
        locale,
      })
      expect(stateOf(host)).toBe('delivery-unavailable')
      expect(host.querySelector('[role=heading]')?.textContent).toBe(title)
      expect(host.textContent).toContain(message)
      const reloadButton = host.querySelector('button')!
      expect(reloadButton.textContent).toBe(reloadLabel)
      expect(host.querySelector('iframe')).toBeNull()
      await act(async () => {
        window.dispatchEvent(
          new PageTransitionEvent('pageshow', { persisted: true }),
        )
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(30000)
      })
      expect(fetchMock).not.toHaveBeenCalled()
      expect(stateOf(host)).toBe('delivery-unavailable')
      expect(host.querySelector('[role=status]')?.textContent).toBe(title)
      expect(
        host.querySelector('[role=status]')?.getAttribute('aria-live'),
      ).toBe('polite')
      expect(reloadViewerPage).not.toHaveBeenCalled()
      await act(async () => reloadButton.click())
      expect(reloadViewerPage).toHaveBeenCalledOnce()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  test('acknowledges a loaded frame once, ignores other origins, and stops probing after it answers', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const host = await renderFrame()
    const frame = host.querySelector('iframe')!
    // Settle native navigation before counting checks from the explicit load
    // below. Otherwise its late load event legitimately starts another check.
    await act(async () => {
      await new Promise<void>((resolve) => {
        const onLoad = () => {
          if (frame.contentDocument?.title !== 'Readiness fixture') return
          frame.removeEventListener('load', onLoad)
          resolve()
        }
        frame.addEventListener('load', onLoad)
        frame.srcdoc = '<!doctype html><title>Readiness fixture</title>'
      })
    })
    const postMessage = vi
      .spyOn(frame.contentWindow!, 'postMessage')
      .mockImplementation(() => {})
    const sent = (kind: string) =>
      postMessage.mock.calls.filter(([message]) => message.kind === kind)

    await act(async () => frame.dispatchEvent(new Event('load')))
    expect(sent('ready-check')).toHaveLength(1)
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(sent('ready-check')).toHaveLength(1)
    expect(stateOf(host)).toBe('loading')

    const ready = { source: 'artifactshare', kind: 'ready' }
    await act(async () => {
      postFromFrame(frame, ready, 'https://wrong-origin.example')
      postFromFrame(frame, ready)
      postFromFrame(frame, ready)
    })
    expect(sent('ready-check')).toHaveLength(1)
    expect(sent('ready-check')[0]![1]).toBe(window.location.origin)
    expect(stateOf(host)).toBe('loading')
    const challenge = lastAcknowledgement(postMessage)!.challenge
    await act(async () => {
      postFromFrame(frame, {
        ...ready,
        challenge: 'not-the-acknowledged-challenge',
        token: SANDBOX_TEST_TOKEN,
      })
    })
    expect(stateOf(host)).toBe('loading')
    await act(async () => {
      postFromFrame(frame, { ...ready, challenge, token: SANDBOX_TEST_TOKEN })
    })
    expect(sent('external-link-policy')).toHaveLength(1)
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(stateOf(host)).toBe('ready')
    expect(sent('ready-check')).toHaveLength(1)
    expect(sent('hello')).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
    postMessage.mockRestore()
  })

  test.each(['pdf', 'video'])(
    'sends a %s frame the app language and theme once it answers and whenever they change',
    async (renderType) => {
      vi.useFakeTimers()
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise<Response>(() => {})),
      )
      document.documentElement.dataset.theme = 'dark'
      try {
        const host = await renderFrame(undefined, false, false, undefined, {
          renderType,
          locale: 'ja',
        })
        const frame = host.querySelector('iframe')!
        await act(async () => {
          await new Promise<void>((resolve) => {
            const onLoad = () => {
              if (frame.contentDocument?.title !== 'Preferences fixture') return
              frame.removeEventListener('load', onLoad)
              resolve()
            }
            frame.addEventListener('load', onLoad)
            frame.srcdoc = '<!doctype html><title>Preferences fixture</title>'
          })
        })
        const postMessage = vi
          .spyOn(frame.contentWindow!, 'postMessage')
          .mockImplementation(() => {})
        const sent = () =>
          postMessage.mock.calls
            .filter(([message]) => message.kind === 'viewer-preferences')
            .map(([message, targetOrigin]) => ({ message, targetOrigin }))

        await act(async () => frame.dispatchEvent(new Event('load')))
        expect(sent()).toEqual([])
        await act(async () => {
          completeSandboxHandshake(frame, postMessage)
        })
        expect(sent().at(-1)).toEqual({
          message: {
            source: 'artifactshare-parent',
            kind: 'viewer-preferences',
            locale: 'ja',
            theme: 'dark',
          },
          targetOrigin: window.location.origin,
        })

        await act(async () => {
          document.documentElement.dataset.theme = 'light'
        })
        expect(sent().at(-1)?.message).toMatchObject({
          locale: 'ja',
          theme: 'light',
        })
        await renderFrame(undefined, false, false, undefined, {
          host,
          renderType,
          locale: 'en',
        })
        expect(sent().at(-1)?.message).toMatchObject({
          locale: 'en',
          theme: 'light',
        })
        postMessage.mockRestore()
      } finally {
        delete document.documentElement.dataset.theme
      }
    },
  )

  test('acknowledges the remounted document of an automatic recovery before its load event', async () => {
    vi.useFakeTimers()
    const tokenRequests: Array<Deferred<Response>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes('/__artifactshare_probe'))
          return Promise.resolve(
            new Response('artifactshare-sandbox-probe-v1', {
              status: 200,
              headers: {
                'X-ArtifactShare-Sandbox-Probe':
                  'artifactshare-sandbox-probe-v1',
              },
            }),
          )
        const request = deferred<Response>()
        tokenRequests.push(request)
        return request.promise
      }),
    )
    const heldLoads = (event: Event) => {
      if (
        event.target instanceof HTMLIFrameElement &&
        event.target.hasAttribute('data-src')
      )
        event.stopPropagation()
    }
    document.addEventListener('load', heldLoads, true)
    try {
      const oldOrigin =
        'https://l-abc123def4--v-7631.usercontent.localhost:5174'
      const freshOrigin =
        'https://l-abc123def4--v-7632.usercontent.localhost:5174'
      const host = await renderFrame(undefined, false, false, undefined, {
        url: `${oldOrigin}/sandbox-frame-test?__as_token=old`,
      })
      const standIn = async () => {
        const helper = document.createElement('iframe')
        await new Promise<void>((resolve) => {
          helper.addEventListener('load', () => resolve(), { once: true })
          helper.srcdoc = '<!doctype html><title>Stand-in</title>'
          document.body.appendChild(helper)
        })
        const frame = host.querySelector<HTMLIFrameElement>('iframe[data-src]')!
        Object.defineProperty(frame, 'contentWindow', {
          configurable: true,
          value: helper.contentWindow,
        })
        const sent = vi
          .spyOn(helper.contentWindow!, 'postMessage')
          .mockImplementation(() => {})
        return { frame, sent }
      }
      const first = await standIn()
      await act(async () => {
        postFromFrame(
          first.frame,
          { source: 'artifactshare', kind: 'ready' },
          oldOrigin,
        )
      })
      expect(lastAcknowledgement(first.sent)).toBeDefined()

      await act(async () => vi.advanceTimersByTimeAsync(3000))
      await waitForRealTaskCondition(
        () => tokenRequests.length === 1,
        'recovery token request',
      )
      await act(async () =>
        tokenRequests[0]!.resolve(
          Response.json({
            sandboxUrl: `${freshOrigin}/sandbox-frame-test?__as_token=fresh`,
            renderType: 'html',
          }),
        ),
      )
      await expectFrameState(host, 'loading')
      const second = await standIn()
      expect(second.frame).not.toBe(first.frame)
      await act(async () => {
        completeSandboxHandshake(second.frame, second.sent, freshOrigin)
      })
      expect(stateOf(host)).toBe('ready')
    } finally {
      document.removeEventListener('load', heldLoads, true)
    }
  })

  test('remounts once, then stops automatic recovery at the manual retry state', async () => {
    vi.useFakeTimers()
    const tokenRequests: Array<Deferred<Response>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/__artifactshare_probe')) {
          return Promise.resolve(
            new Response('artifactshare-sandbox-probe-v1', {
              status: 200,
              headers: {
                'X-ArtifactShare-Sandbox-Probe':
                  'artifactshare-sandbox-probe-v1',
              },
            }),
          )
        }
        expect(init?.cache).toBe('no-store')
        const request = deferred<Response>()
        tokenRequests.push(request)
        return request.promise
      }),
    )

    const checking = vi.fn()
    const host = await renderFrame(checking, false, false, undefined, {
      url: 'https://l-abc123def4--v-7631.usercontent.localhost:5174/sandbox-frame-test?__as_token=old',
    })
    const initialFrame = host.querySelector('iframe')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await waitForRealTaskCondition(
      () => tokenRequests.length === 1,
      'first token request',
    )
    await expectFrameState(host, 'resuming')
    expect(tokenRequests).toHaveLength(1)
    expect(stateOf(host)).toBe('resuming')
    expect(checking).toHaveBeenLastCalledWith(false)
    const callsAfterDeadline = checking.mock.calls.length

    await act(async () => {
      tokenRequests[0]!.resolve(
        Response.json({
          sandboxUrl:
            'https://l-abc123def4--v-7632.usercontent.localhost:5174/sandbox-frame-test?__as_token=fresh',
          renderType: 'html',
        }),
      )
    })
    await expectFrameState(host, 'loading')
    expect(checking.mock.calls.slice(callsAfterDeadline)).not.toContainEqual([
      true,
    ])
    expect(checking).toHaveBeenLastCalledWith(false)
    const recoveredFrame = host.querySelector('iframe')
    expect(recoveredFrame).not.toBe(initialFrame)
    expect(new URL(recoveredFrame!.src).hostname).toBe(
      'l-abc123def4--v-7632.usercontent.localhost',
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await expectFrameState(host, 'paused')
    expect(tokenRequests).toHaveLength(1)
    expect(stateOf(host)).toBe('paused')
    expect(checking).toHaveBeenLastCalledWith(false)

    const retry = host.querySelector<HTMLButtonElement>('button')
    expect(retry?.textContent).toBe('Continue viewing')
    await act(async () => retry!.click())
    expect(stateOf(host)).toBe('resuming')
    expect(host.querySelector('iframe')).toBe(recoveredFrame)
    expect(tokenRequests).toHaveLength(2)

    await act(async () => {
      tokenRequests[1]!.resolve(
        Response.json({
          sandboxUrl:
            'https://l-abc123def4--v-7632.usercontent.localhost:5174/sandbox-frame-test?__as_token=retry',
          renderType: 'html',
        }),
      )
    })
    await expectFrameState(host, 'loading')
    expect(host.querySelector('iframe')).not.toBe(recoveredFrame)
  })

  test('keeps the diagnostics it collected across an automatic recovery', async () => {
    vi.useFakeTimers()
    const tokenRequests: Array<Deferred<Response>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes('/__artifactshare_probe')) {
          return Promise.resolve(
            new Response('artifactshare-sandbox-probe-v1', {
              status: 200,
              headers: {
                'X-ArtifactShare-Sandbox-Probe':
                  'artifactshare-sandbox-probe-v1',
              },
            }),
          )
        }
        const request = deferred<Response>()
        tokenRequests.push(request)
        return request.promise
      }),
    )

    const sandboxOrigin =
      'https://l-abc123def4--v-7631.usercontent.localhost:5174'
    const host = await renderFrame(undefined, false, false, undefined, {
      url: `${sandboxOrigin}/sandbox-frame-test?__as_token=old`,
    })
    const frame = host.querySelector('iframe')!
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: sandboxOrigin,
          source: frame.contentWindow,
          data: {
            source: 'artifactshare',
            kind: 'csp-violation',
            directive: 'script-src',
            blockedURI: 'eval',
            sourceFile: `${sandboxOrigin}/index.html`,
            lineNumber: 1,
            sample: 'reported-before-recovery',
          },
        }),
      )
    })
    expect(host.textContent).toContain('Security blocked 1 resource')
    expect(host.textContent).toContain('reported-before-recovery')

    // Recovery re-signs the URL of the same document, so what that document
    // already reported still describes what the reader is looking at. A
    // recovery that dropped the reports would leave the banner empty while
    // the blocked resources stay blocked.
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    await waitForRealTaskCondition(
      () => tokenRequests.length === 1,
      'recovery token request',
    )
    await expectFrameState(host, 'resuming')
    await act(async () =>
      tokenRequests[0]!.resolve(
        Response.json({
          sandboxUrl: `${sandboxOrigin}/sandbox-frame-test?__as_token=fresh`,
          renderType: 'html',
        }),
      ),
    )
    await expectFrameState(host, 'loading')
    expect(host.querySelector('iframe')?.src).toContain('__as_token=fresh')
    expect(host.textContent).toContain('Security blocked 1 resource')
    expect(host.textContent).toContain('reported-before-recovery')
  })

  test('ignores initial pageshow but checks a visible persisted restore', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const host = await renderFrame()
    const frame = host.querySelector('iframe')!
    await act(async () => {
      await new Promise<void>((resolve) => {
        const onLoad = () => {
          if (frame.contentDocument?.title !== 'Pageshow fixture') return
          frame.removeEventListener('load', onLoad)
          resolve()
        }
        frame.addEventListener('load', onLoad)
        frame.srcdoc = '<!doctype html><title>Pageshow fixture</title>'
      })
    })

    const postMessage = vi.spyOn(frame.contentWindow!, 'postMessage')
    await act(async () => frame.dispatchEvent(new Event('load')))
    await act(async () => {
      completeSandboxHandshake(frame, postMessage)
    })
    expect(stateOf(host)).toBe('ready')

    await act(async () => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: false }),
      )
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(stateOf(host)).toBe('ready')

    await act(async () => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      )
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(stateOf(host)).toBe('loading')
  })

  test('gives a restored navigation its own automatic recovery attempt', async () => {
    vi.useFakeTimers()
    const tokenRequests: Array<Deferred<Response>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes('/__artifactshare_probe')) {
          return Promise.resolve(
            new Response('artifactshare-sandbox-probe-v1', {
              status: 200,
              headers: {
                'X-ArtifactShare-Sandbox-Probe':
                  'artifactshare-sandbox-probe-v1',
              },
            }),
          )
        }
        const request = deferred<Response>()
        tokenRequests.push(request)
        return request.promise
      }),
    )

    const host = await renderFrame()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    await waitForRealTaskCondition(
      () => tokenRequests.length === 1,
      'first token request',
    )
    await expectFrameState(host, 'resuming')
    expect(tokenRequests).toHaveLength(1)
    expect(stateOf(host)).toBe('resuming')

    await act(async () => {
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      )
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(stateOf(host)).toBe('loading')

    const staleResponse = Response.json({
      sandboxUrl: `${window.location.origin}/sandbox-frame-test?t=stale`,
      renderType: 'html',
    })
    const readJson = staleResponse.json.bind(staleResponse)
    let staleBodyRead = false
    staleResponse.json = async () => {
      const body = await readJson()
      staleBodyRead = true
      return body
    }
    await act(async () => tokenRequests[0]!.resolve(staleResponse))
    await waitForRealTaskCondition(async () => {
      await act(async () => {})
      return staleBodyRead
    }, 'stale token body consumed')
    await expectFrameState(host, 'loading')
    expect(host.querySelector('iframe')?.src).not.toContain('t=stale')
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    await waitForRealTaskCondition(
      () => tokenRequests.length === 2,
      'restored token request',
    )
    await expectFrameState(host, 'resuming')

    expect(tokenRequests).toHaveLength(2)
    expect(stateOf(host)).toBe('resuming')
  })

  test('recovers from a connection that drops for a moment without reporting a block', async () => {
    vi.useFakeTimers()
    const delivery = stubDelivery({ failedProbes: 2 })
    const host = await renderFrame(undefined, false, false, undefined, {
      url: 'https://l-abc123def4--v-7631.usercontent.localhost:5174/sandbox-frame-test?__as_token=old',
    })

    await act(async () => vi.advanceTimersByTimeAsync(3000))
    await expectFrameState(host, 'blocked')
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    await expectFrameState(host, 'blocked')
    await act(async () => vi.advanceTimersByTimeAsync(5000))
    await expectFrameState(host, 'loading')
    expect(host.querySelector('iframe')?.src).toContain('__as_token=fresh')
    expect(delivery.reports).toEqual([])
  })

  test('keeps keyboard focus in the viewer when a dropped connection returns', async () => {
    vi.useFakeTimers()
    stubDelivery({ failedProbes: 1, sandboxUrl: 'not a URL' })
    const host = await renderFrame()

    await act(async () => vi.advanceTimersByTimeAsync(3000))
    await expectFrameState(host, 'blocked')
    host.querySelector('summary')!.focus()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    await expectFrameState(host, 'paused')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(document.activeElement).toBe(host.querySelector('button'))
  })

  test('reports a block once when delivery stays unreachable', async () => {
    vi.useFakeTimers()
    const delivery = stubDelivery({ failedProbes: Infinity })
    const host = await renderFrame()

    await act(async () => vi.advanceTimersByTimeAsync(19_000))
    expect(stateOf(host)).toBe('blocked')
    expect(delivery.reports).toEqual([])
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(stateOf(host)).toBe('blocked')
    expect(delivery.reports).toEqual([
      expect.objectContaining({
        artifactId: 'abc123def4',
        failureType: 'network-error',
      }),
    ])
  })

  test('stops checking delivery once the viewer leaves the page', async () => {
    vi.useFakeTimers()
    const delivery = stubDelivery({ failedProbes: Infinity })
    await renderFrame()
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(delivery.probes()).toBe(1)
    await act(async () => root?.unmount())
    root = undefined
    await vi.advanceTimersByTimeAsync(60_000)
    expect(delivery.probes()).toBe(1)
    expect(delivery.reports).toEqual([])
  })

  test('returns to the manual retry state when a refreshed URL is invalid', async () => {
    vi.useFakeTimers()
    const tokenRequests: Array<Deferred<Response>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).includes('/__artifactshare_probe')) {
          return Promise.resolve(new Response('', { status: 403 }))
        }
        const request = deferred<Response>()
        tokenRequests.push(request)
        return request.promise
      }),
    )

    const checking = vi.fn()
    const host = await renderFrame(checking)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
      await Promise.resolve()
    })
    expect(stateOf(host)).toBe('blocked')
    const reassurance = (message: string) => {
      const line = Array.from(host.querySelectorAll('p')).find(
        (element) => element.textContent === message,
      )!
      expect(line).toBeDefined()
      expect(line.classList.contains('justify-center')).toBe(true)
    }
    reassurance('The file hasn’t been deleted')
    expect(checking).toHaveBeenLastCalledWith(false)

    await act(async () =>
      host.querySelector<HTMLButtonElement>('button')!.click(),
    )
    expect(stateOf(host)).toBe('resuming')
    expect(tokenRequests).toHaveLength(1)

    await act(async () => {
      tokenRequests[0]!.resolve(
        Response.json({ sandboxUrl: 'not a URL', renderType: 'html' }),
      )
    })
    await expectFrameState(host, 'paused')
    reassurance('The file and share link are unaffected')
    expect(host.textContent).toContain(
      'The last attempt did not finish. Try again or reload the page.',
    )
    const retryButton = host.querySelector<HTMLButtonElement>('button')
    expect(retryButton?.getAttribute('aria-describedby')).toBe(
      'sandbox-paused-guidance',
    )
    expect(host.querySelector('#sandbox-paused-guidance')?.textContent).toBe(
      'The last attempt did not finish. Try again or reload the page.',
    )
  })
})

function stubDelivery({
  failedProbes,
  sandboxUrl = 'https://l-abc123def4--v-7632.usercontent.localhost:5174/sandbox-frame-test?__as_token=fresh',
}: {
  failedProbes: number
  sandboxUrl?: string
}) {
  let probes = 0
  const reports: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/sandbox-block-report')) {
        reports.push(JSON.parse(String(init?.body)))
        return Response.json({})
      }
      if (url.includes('/__artifactshare_probe')) {
        probes += 1
        if (probes <= failedProbes) throw new TypeError('Failed to fetch')
        return new Response('artifactshare-sandbox-probe-v1', {
          headers: {
            'X-ArtifactShare-Sandbox-Probe': 'artifactshare-sandbox-probe-v1',
          },
        })
      }
      return Response.json({ sandboxUrl, renderType: 'html' })
    }),
  )
  return { reports, probes: () => probes }
}

// Native Response body reads can finish after the microtask queue drains.
// Poll without advancing the fake recovery deadlines, flushing React each time.
async function expectFrameState(host: HTMLElement, expected: string) {
  await waitForRealTaskCondition(async () => {
    await act(async () => {})
    return stateOf(host) === expected
  }, `frame state ${expected}`)
  expect(stateOf(host)).toBe(expected)
}

async function renderFrame(
  onAnchorCheckingChange?: (available: boolean) => void,
  canViewEnvironmentDiagnostics = false,
  siteNavigation = false,
  onRender: ProfilerOnRenderCallback = () => {},
  options: {
    host?: HTMLElement
    url?: string
    commentThreads?: CommentThreadView[]
    renderType?: string | null
    locale?: Locale
    beforeHydrate?: (host: HTMLElement) => void
  } = {},
) {
  const host = options.host ?? document.createElement('div')
  if (!options.host) {
    document.body.appendChild(host)
    if (!options.beforeHydrate) root = createRoot(host)
  }
  await act(async () => {
    const view = (
      <LocaleProvider locale={options.locale ?? 'en'}>
        <Profiler id="sandbox-frame" onRender={onRender}>
          <SandboxFrame
            renderType={
              options.renderType === undefined
                ? siteNavigation
                  ? 'static_site'
                  : 'html'
                : options.renderType
            }
            canViewEnvironmentDiagnostics={canViewEnvironmentDiagnostics}
            onAnchorCheckingChange={onAnchorCheckingChange}
            shareableId="abc123def4"
            versionId="v1"
            url={
              options.url ??
              `${window.location.origin}/sandbox-frame-test?t=old`
            }
            name="Recovery test"
            mermaidEnabled={false}
            textAnchorsEnabled={Boolean(options.commentThreads)}
            linkNavigationMode={siteNavigation ? 'site' : 'document'}
            bundlePaths={siteNavigation ? ['/next.html'] : []}
            fallbackToIndex={false}
            commentThreads={options.commentThreads ?? []}
            targetThreadId={null}
            highlightThreadId={null}
            followsAppTheme={false}
            onTextSelection={() => {}}
            onTextSelectionClear={() => {}}
            onThreadSelect={() => {}}
            onOutsidePointerDown={() => {}}
            sandboxPermissions="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
          />
        </Profiler>
      </LocaleProvider>
    )
    if (options.beforeHydrate) {
      host.replaceChildren(
        document.createRange().createContextualFragment(renderToString(view)),
      )
      options.beforeHydrate(host)
      root = hydrateRoot(host, view)
    } else {
      root?.render(view)
    }
  })
  return host
}

function stateOf(host: HTMLElement) {
  return host
    .querySelector('[data-sandbox-state]')
    ?.getAttribute('data-sandbox-state')
}

test('a frame that never becomes ready expires checking without inventing a resolution', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  )
  const checking = vi.fn()
  const host = await renderFrame(checking)
  expect(checking).toHaveBeenLastCalledWith(true)
  await act(async () => vi.advanceTimersByTimeAsync(3001))
  expect(stateOf(host)).toBe('loading')
  expect(checking).toHaveBeenLastCalledWith(false)
})

describe('waitForRealTaskCondition', () => {
  test.each(['native', 'streamed'] as const)(
    'consumes a %s Response body without advancing fake time',
    async (kind) => {
      vi.useFakeTimers()
      const now = Date.now()
      const timer = vi.fn()
      setTimeout(timer, 1)
      const delivery = new MessageChannel()
      let turns = 0
      const startedAt = realNow()
      try {
        const response =
          kind === 'native'
            ? new Response('body ready')
            : new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    delivery.port1.onmessage = () => {
                      turns += 1
                      if (turns < 60 || realNow() - startedAt < 100) {
                        delivery.port2.postMessage(null)
                      } else {
                        controller.enqueue(
                          new TextEncoder().encode('body ready'),
                        )
                        controller.close()
                      }
                    }
                    delivery.port2.postMessage(null)
                  },
                }),
              )
        let text: string | undefined
        const consumed = response.text().then((value) => {
          text = value
        })
        // This control fails if the stream fixture stops requiring real tasks.
        await Promise.resolve()
        await Promise.resolve()
        if (kind === 'streamed') expect(text).toBeUndefined()
        await waitForRealTaskCondition(
          () => text === 'body ready',
          `${kind} body read`,
        )
        await consumed
        expect(text).toBe('body ready')
        if (kind === 'streamed') {
          expect(turns).toBeGreaterThanOrEqual(60)
          expect(realNow() - startedAt).toBeGreaterThanOrEqual(100)
        }
        expect(Date.now()).toBe(now)
        expect(timer).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(1)
      } finally {
        delivery.port1.onmessage = null
        delivery.port1.close()
        delivery.port2.close()
      }
    },
  )

  test.each([undefined, 30])(
    'waits for the real-time budget (%s) without advancing fake time',
    async (budgetMs) => {
      vi.useFakeTimers()
      const now = Date.now()
      const timer = vi.fn()
      setTimeout(timer, 1)
      const condition = vi.fn(() => false)
      const startedAt = realNow()
      await expect(
        waitForRealTaskCondition(condition, 'missing response', budgetMs),
      ).rejects.toThrow(
        `Condition "missing response" did not hold after ${budgetMs ?? 1000} ms of real time`,
      )
      expect(realNow() - startedAt).toBeGreaterThanOrEqual(budgetMs ?? 1000)
      expect(condition).toHaveBeenCalled()
      expect(Date.now()).toBe(now)
      expect(timer).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(1)
    },
  )

  test('checks initially, closes ports on settlement, and propagates predicate errors', async () => {
    vi.useFakeTimers()
    const postMessage = vi.spyOn(MessagePort.prototype, 'postMessage')
    const close = vi.spyOn(MessagePort.prototype, 'close')
    try {
      await waitForRealTaskCondition(() => true, 'already ready', 0)
      expect(postMessage).not.toHaveBeenCalled()
      let checks = 0
      await waitForRealTaskCondition(() => ++checks === 3, 'eventually ready')
      expect(checks).toBe(3)
      expect(close).toHaveBeenCalledTimes(2)
      close.mockClear()
      await expect(
        waitForRealTaskCondition(() => false, 'never ready', 30),
      ).rejects.toThrow('never ready')
      expect(close).toHaveBeenCalledTimes(2)
      close.mockClear()
      const failure = new Error('predicate failed')
      await expect(
        waitForRealTaskCondition(() => {
          if (++checks === 5) throw failure
          return false
        }, 'broken predicate'),
      ).rejects.toBe(failure)
      expect(close).toHaveBeenCalledTimes(2)
    } finally {
      close.mockRestore()
      postMessage.mockRestore()
    }
  })
})

test.each([false, true])(
  'CSP diagnostics visibility with editor permission %s',
  async (privileged) => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const onRender = vi.fn()
    const host = await renderFrame(undefined, privileged, true, onRender)
    const frame = host.querySelector('iframe')!
    const report = (
      sourceFile: string | null,
      sample: string,
      blockedURI = 'eval',
      directive = 'script-src',
    ) => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: frame.contentWindow,
            data: {
              source: 'artifactshare',
              kind: 'csp-violation',
              directive,
              blockedURI,
              sourceFile,
              lineNumber: 1,
              sample,
              disposition: 'enforce',
            },
          }),
        )
      })
    }
    onRender.mockClear()
    for (let index = 0; index < 100; index++) {
      report(null, '<img src=x onerror=alert(1)>')
    }
    // Retain hidden reports for later permission changes, without rendering them.
    expect(onRender.mock.calls.length).toBeGreaterThan(0)
    expect(host.querySelector('aside') !== null).toBe(privileged)
    expect(host.textContent?.includes('browser environment')).toBe(privileged)
    expect(host.textContent?.includes('<img src=x onerror=alert(1)>')).toBe(
      privileged,
    )
    if (privileged) expect(host.textContent).not.toContain('Security blocked')
    for (const blockedURI of [
      'eval',
      'wasm-eval',
      'inline',
      '',
      'chrome-extension://abc/app.js',
      'moz-extension://abc/app.js',
      'safari-web-extension://abc/app.js',
      'webkit-masked-url://hidden/',
      'custom:script',
    ]) {
      report(null, 'unattributed-resource', blockedURI)
      expect(host.querySelector('aside') !== null).toBe(privileged)
      expect(host.textContent?.includes('unattributed-resource')).toBe(
        privileged,
      )
      expect(host.textContent).not.toContain('Security blocked')
    }
    report(`${window.location.origin}/index.html`, 'inline-positive-control')
    expect(host.textContent).toContain('Security blocked 1 resource')
    report('https://cdn.jsdelivr.net/app.js', 'cdn-positive-control')
    expect(host.textContent).toContain('Security blocked 2 resources')
    expect(host.textContent?.includes('<img src=x onerror=alert(1)>')).toBe(
      privileged,
    )
    report(null, 'parser-image', 'https://example.com/a.png', 'img-src')
    report('', 'parser-frame', 'http://example.com/frame.html', 'frame-src')
    expect(host.textContent).toContain('parser-image')
    expect(host.textContent).toContain('parser-frame')
    expect(host.textContent).toContain('Security blocked 4 resources')
    report(null, 'parser-data', 'data', 'img-src')
    report('', 'parser-blob', 'blob', 'frame-src')
    expect(host.textContent).toContain('parser-data')
    expect(host.textContent).toContain('parser-blob')
    expect(host.textContent).toContain('Security blocked 6 resources')
    report(
      null,
      'extension-resource',
      'chrome-extension://abc/a.png',
      'img-src',
    )
    expect(host.textContent).toContain('Security blocked 6 resources')
    expect(host.textContent?.includes('extension-resource')).toBe(privileged)
    expect(host.querySelector('aside img')).toBeNull()
    for (const summary of host.querySelectorAll('aside summary'))
      await act(async () => (summary as HTMLElement).click())
    expect(host.textContent).toContain('Sample: inline-positive-control')
    const nextUrl = `${window.location.origin}/next.html`
    expect(frame.src).not.toBe(nextUrl)
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: frame.contentWindow,
          data: {
            source: 'artifactshare',
            kind: 'link-clicked',
            href: nextUrl,
          },
        }),
      )
    })
    expect(frame.src).toBe(nextUrl)
    expect(host.querySelector('aside')).toBeNull()
  },
)

test('retains early CSP reports across load and settled diagnostics props with a bounded history', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  )
  const host = await renderFrame(undefined, false, false, undefined, {
    renderType: null,
  })
  const frame = host.querySelector('iframe')!
  const report = (sourceFile: string | null, sample: string) => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        source: frame.contentWindow,
        data: {
          source: 'artifactshare',
          kind: 'csp-violation',
          directive: 'script-src',
          blockedURI: 'eval',
          sourceFile,
          lineNumber: 1,
          sample,
        },
      }),
    )
  }
  await act(async () => {
    report('https://cdn.jsdelivr.net/app.js', 'early-cdn')
    for (let index = 0; index < 110; index++)
      report(null, `environment-${index}`)
  })
  expect(host.querySelector('aside')).toBeNull()
  await act(async () => {
    report(window.location.origin, 'early-inline')
    for (let index = 110; index < 220; index++)
      report(null, `environment-${index}`)
  })
  expect(host.textContent).toContain('Security blocked 1 resource')
  // Loading the document must not clear diagnostics emitted during parsing.
  await act(async () => frame.dispatchEvent(new Event('load')))
  const removed = vi.spyOn(window as Window, 'removeEventListener')
  try {
    await renderFrame(undefined, false, false, undefined, {
      host,
      renderType: 'html',
    })
    expect(host.querySelector('iframe')).toBe(frame)
    expect(host.textContent).toContain('Security blocked 2 resources')
    expect(host.textContent).toContain('early-cdn')
    expect(host.textContent).not.toContain('environment-')
    await renderFrame(undefined, true, false, undefined, {
      host,
      renderType: 'html',
    })
    expect(host.textContent).toContain('browser environment')
    expect(host.textContent).toContain('environment-219')
    expect(host.textContent).not.toContain('environment-0')
    expect(host.querySelectorAll('aside li')).toHaveLength(102)
    expect(
      removed.mock.calls.filter(([type]) => type === 'message'),
    ).toHaveLength(0)
    await renderFrame(undefined, false, false, undefined, {
      host,
      renderType: 'markdown',
    })
    expect(host.textContent).toContain('Security blocked 1 resource')
    expect(host.textContent).toContain('early-inline')
    expect(host.textContent).not.toContain('early-cdn')
    expect(host.textContent).not.toContain('browser environment')
  } finally {
    removed.mockRestore()
  }
})

test('accepts a parse-time report before passive effects run', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  )
  const host = await renderFrame(undefined, false, false, (_id, phase) => {
    if (phase !== 'mount') return
    const frame = document.querySelector('iframe')!
    // Profiler runs during commit, before the passive message subscription.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        source: frame.contentWindow,
        data: {
          source: 'artifactshare',
          kind: 'csp-violation',
          directive: 'connect-src',
          blockedURI: 'https://example.com/blocked',
          sourceFile: window.location.origin,
          lineNumber: 1,
          sample: 'during-parse',
        },
      }),
    )
  })
  expect(host.textContent).toContain('Security blocked 1 resource')
  expect(host.textContent).toContain('during-parse')
})

test.each([false, true])(
  'SSR starts the document immediately and accepts diagnostics after hydration (owner %s)',
  async (privileged) => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    let serverFrame: HTMLIFrameElement | null = null
    let delivered = false
    const host = await renderFrame(
      undefined,
      privileged,
      false,
      () => {
        const frame = document.querySelector('iframe')!
        if (!frame.hasAttribute('src') || delivered) return
        delivered = true
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: frame.contentWindow,
            data: {
              source: 'artifactshare',
              kind: 'csp-violation',
              directive: 'script-src',
              blockedURI: 'eval',
              sourceFile: privileged ? null : window.location.origin,
              lineNumber: 1,
              sample: 'first-document-report',
            },
          }),
        )
      },
      {
        beforeHydrate: (serverHost) => {
          serverFrame = serverHost.querySelector('iframe')
          expect(serverFrame).not.toBeNull()
          expect(serverFrame!.getAttribute('src')).toBe(
            `${window.location.origin}/sandbox-frame-test?t=old`,
          )
          expect(serverHost.querySelector('aside')).toBeNull()
        },
      },
    )
    expect(host.querySelector('iframe')).toBe(serverFrame)
    expect(delivered).toBe(true)
    expect(host.textContent).toContain('first-document-report')
    expect(host.textContent?.includes('browser environment')).toBe(privileged)
    expect(host.textContent?.includes('Security blocked 1 resource')).toBe(
      !privileged,
    )
  },
)

test.each([false, true])(
  'Markdown retains artifact diagnostics through CDN environment noise (owner %s)',
  async (privileged) => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const host = await renderFrame(undefined, privileged, false, undefined, {
      renderType: 'markdown',
    })
    const frame = host.querySelector('iframe')!
    await act(async () => {
      for (let index = 0; index <= 200; index++) {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: frame.contentWindow,
            data: {
              source: 'artifactshare',
              kind: 'csp-violation',
              directive: 'script-src',
              blockedURI: 'eval',
              lineNumber: 1,
              sourceFile:
                index === 0
                  ? window.location.origin
                  : 'https://cdn.jsdelivr.net/app.js',
              sample: index === 0 ? 'inline-survives' : `cdn-noise-${index}`,
            },
          }),
        )
      }
    })
    expect(host.textContent).toContain('Security blocked 1 resource')
    expect(host.textContent).toContain('inline-survives')
    expect(host.textContent?.includes('cdn-noise-200')).toBe(privileged)
    expect(host.querySelectorAll('aside li')).toHaveLength(privileged ? 101 : 1)
  },
)

test.each([
  ['en', 'Open 7 unresolved comments on this text: Selected words'],
  ['ja', 'この箇所の未解決コメント 7 件を開く: Selected words'],
] as const)(
  'inline totals stay stable as older replies load (%s)',
  async (locale, label) => {
    const messages = Array.from({ length: 7 }, (_, index) => ({
      id: `message-${index}`,
      body: `Comment ${index}`,
      agent: null,
      createdAt: `2026-01-01T00:00:0${index}Z`,
      updatedAt: `2026-01-01T00:00:0${index}Z`,
      author: {
        id: 'viewer',
        name: 'Viewer',
        email: 'viewer@example.com',
        image: null,
      },
      canEdit: false,
      canDelete: false,
    }))
    const thread: CommentThreadView = {
      id: 'inline-thread',
      status: 'open',
      createdAt: messages[0]!.createdAt,
      updatedAt: messages[6]!.createdAt,
      resolvedAt: null,
      canResolve: false,
      messageCount: 7,
      replyCount: 6,
      olderCursor: 'older-page',
      messages: [messages[0]!, ...messages.slice(-3)],
      subject: {
        kind: 'text',
        state: 'attached',
        quotedText: 'Selected words',
        prefixText: '',
        suffixText: '',
        targetPath: '/sandbox-frame-test',
        versionId: 'v1',
        textStart: null,
        textEnd: null,
        cssPath: null,
      },
    }
    const host = await renderFrame(undefined, false, false, undefined, {
      commentThreads: [thread],
      locale,
    })
    const frame = host.querySelector('iframe')!
    await act(async () => {
      await new Promise<void>((resolve) => {
        frame.addEventListener('load', () => resolve(), { once: true })
        frame.srcdoc = `<!doctype html><body><main data-comment-content><p>Selected words</p></main><script>${VIOLATION_REPORTER_SCRIPT_BODY}</script></body>`
      })
    })
    const assertBadge = () => {
      const badge = frame.contentDocument!.querySelector(
        '.ash-comment-highlight-badge',
      )
      expect(badge?.getAttribute('data-count')).toBe('7')
      expect(badge?.getAttribute('aria-label')).toBe(label)
    }
    await vi.waitFor(assertBadge)
    const sent = vi.spyOn(frame.contentWindow!, 'postMessage')
    try {
      await renderFrame(undefined, false, false, undefined, {
        host,
        commentThreads: [{ ...thread, messages, olderCursor: null }],
        locale,
      })
      await vi.waitFor(() =>
        expect(
          sent.mock.calls.some(
            ([message]) =>
              message.kind === 'comment-highlights' &&
              message.highlights[0]?.count === 7,
          ),
        ).toBe(true),
      )
      await vi.waitFor(assertBadge)
    } finally {
      sent.mockRestore()
    }
  },
)
