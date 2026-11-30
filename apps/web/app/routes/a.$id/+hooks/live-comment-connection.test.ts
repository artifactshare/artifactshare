import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CommentSession } from '../+components/comment-session'
import {
  type CommentDisplay,
  type LiveConnectionEnvironment,
  type LiveConnectionPhase,
  startLiveCommentConnection,
} from './live-comment-connection'

class FakeSocket extends EventTarget {
  readyState = 0
  sent: string[] = []
  closed = false
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }
  drop(code = 1006, reason = '') {
    this.readyState = 3
    this.dispatchEvent(
      Object.assign(new Event('close'), { code, reason, wasClean: false }),
    )
  }
  receive(data: string) {
    this.dispatchEvent(Object.assign(new Event('message'), { data }))
  }
}

let sockets: FakeSocket[]
let hidden: boolean
let visibilityListener: (() => void) | null
let recovery: 'authorized' | 'denied'
let phases: LiveConnectionPhase['kind'][]
let connected: boolean[]

function environment(): LiveConnectionEnvironment {
  return {
    createSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    },
    fetchThreads: async () =>
      recovery === 'authorized'
        ? {
            response: new Response('{}', { status: 200 }),
            body: { threads: [] },
          }
        : { response: new Response('', { status: 403 }), body: null },
    isHidden: () => hidden,
    onVisibilityChange: (listener) => {
      visibilityListener = listener
      return () => {
        visibilityListener = null
      }
    },
    random: () => 0,
  }
}

function session() {
  return {
    requestRefresh: vi.fn(async () => 'refreshed'),
    captureRecovery: vi.fn(() => ({})),
    retainRecovery: vi.fn(),
    applyRecovery: vi.fn(() => false),
    clearRecovery: vi.fn(),
    invalidatePages: vi.fn(),
    markAllDirty: vi.fn(),
    abortRefresh: vi.fn(),
    remoteChanged: vi.fn(() => true),
    hasStaleRecovery: vi.fn(() => false),
    hasPending: vi.fn(() => false),
  }
}

const display: CommentDisplay = {
  session: {} as CommentSession,
  subscribeSettlement: () => () => {},
  onPageAuthError: () => () => {},
  attach: () => () => {},
}

function start() {
  const live = session()
  const committedSessionRef = {
    current: live as unknown as CommentSession,
  }
  const dispose = startLiveCommentConnection(
    {
      artifactId: 'a1',
      currentUserId: 'u1',
      liveEnabled: true,
      display,
      session: live as unknown as CommentSession,
      committedSessionRef,
      isCurrentArtifactId: () => true,
      onPresenceReplaced: () => {},
      onLiveConnectionChanged: (value) => connected.push(value),
    },
    environment(),
    (phase) => phases.push(phase.kind),
  )
  return { live, dispose }
}

const latest = () => sockets.at(-1)!

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.stubGlobal('window', {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: number) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) =>
      setInterval(...args),
    clearInterval: (id: number) => clearInterval(id),
    location: { href: 'https://artifactshare.test/a/a1', protocol: 'https:' },
  })
  sockets = []
  hidden = false
  visibilityListener = null
  recovery = 'authorized'
  phases = []
  connected = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('an open socket pings, and a missing pong reconnects after backoff', async () => {
  const { live } = start()
  latest().open()
  expect(latest().sent).toEqual(['ping'])
  expect(connected).toEqual([true])
  expect(live.markAllDirty).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(latest().closed).toBe(true)
  latest().drop()
  expect(connected.at(-1)).toBe(false)
  expect(sockets).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(sockets).toHaveLength(2)
  latest().open()
  expect(live.invalidatePages).toHaveBeenCalledOnce()
})

test('a pong keeps the socket open', async () => {
  start()
  latest().open()
  await vi.advanceTimersByTimeAsync(5_000)
  latest().receive('pong')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(latest().closed).toBe(false)
})

test('an expired authorization renews three times, then stops', async () => {
  const { live } = start()
  latest().open()
  latest().drop(4401, 'live-authorization-expired')
  expect(phases.at(-1)).toBe('renewal')
  expect(live.clearRecovery).toHaveBeenCalledOnce()
  expect(sockets).toHaveLength(2)
  latest().drop()
  await vi.advanceTimersByTimeAsync(0)
  expect(live.retainRecovery).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(sockets).toHaveLength(3)
  latest().drop()
  await vi.advanceTimersByTimeAsync(4_000)
  expect(sockets).toHaveLength(4)
  latest().drop()
  expect(phases.at(-1)).toBe('stopped')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sockets).toHaveLength(4)
})

test('a denied renewal check stops at once', async () => {
  start()
  latest().open()
  latest().drop(4401, 'live-authorization-expired')
  recovery = 'denied'
  latest().drop()
  await vi.advanceTimersByTimeAsync(0)
  expect(phases.at(-1)).toBe('stopped')
})

test('ordinary failures check access after a minute and stop when denied', async () => {
  const began = Date.now()
  start()
  recovery = 'denied'
  for (
    let elapsed = 0;
    phases.at(-1) !== 'stopped' && elapsed < 200;
    elapsed++
  ) {
    if (sockets.length > 0 && latest().readyState === 0) latest().drop()
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(phases).toContain('ordinary')
  expect(phases.at(-1)).toBe('stopped')
  expect(Date.now() - began).toBeGreaterThanOrEqual(60_000)
  expect(Date.now() - began).toBeLessThan(121_000)
})

test('hiding releases the socket, and showing again recovers into bounded attempts', async () => {
  start()
  latest().open()
  hidden = true
  visibilityListener!()
  expect(latest().closed).toBe(true)
  expect(connected.at(-1)).toBe(false)
  hidden = false
  visibilityListener!()
  await vi.advanceTimersByTimeAsync(0)
  expect(phases.at(-1)).toBe('bounded')
  expect(sockets).toHaveLength(2)
  latest().open()
  expect(phases.at(-1)).toBe('ordinary')
})

test('disposing closes the socket and stops reconnecting', async () => {
  const { dispose, live } = start()
  latest().open()
  dispose()
  expect(latest().closed).toBe(true)
  expect(live.clearRecovery).toHaveBeenCalled()
  expect(visibilityListener).toBeNull()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sockets).toHaveLength(1)
})
