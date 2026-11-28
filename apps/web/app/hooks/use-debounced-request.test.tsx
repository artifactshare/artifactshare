// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useDebouncedRequest } from './use-debounced-request'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Pending = {
  key: string | null
  signal: AbortSignal
  resolve: (value: string) => void
  reject: (error: Error) => void
}

let container: HTMLDivElement
let root: Root
let pending: Pending[]
const results: string[] = []
const errors: string[] = []

function Probe({
  requestKey,
  delayMs = 100,
  label = '',
}: {
  requestKey: string | null
  delayMs?: number
  label?: string
}) {
  useDebouncedRequest(
    requestKey,
    delayMs,
    (signal) =>
      new Promise<string>((resolve, reject) => {
        pending.push({ key: `${requestKey}${label}`, signal, resolve, reject })
      }),
    {
      onResult: (result) => results.push(`${result}${label}`),
      onError: (error) => errors.push(`${(error as Error).message}${label}`),
    },
  )
  return null
}

const render = (props: Parameters<typeof Probe>[0]) =>
  act(() => root.render(<Probe {...props} />))
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const settle = (run: () => void) =>
  act(async () => {
    run()
    await Promise.resolve()
  })

beforeEach(() => {
  vi.useFakeTimers()
  pending = []
  results.length = 0
  errors.length = 0
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

test('requests once the key has held for the delay and delivers the result', async () => {
  render({ requestKey: 'a' })
  advance(99)
  expect(pending).toHaveLength(0)
  advance(1)
  expect(pending.map(({ key }) => key)).toEqual(['a'])
  await settle(() => pending[0]!.resolve('A'))
  expect(results).toEqual(['A'])
})

test('a new key restarts the wait and drops the previous outcome', async () => {
  render({ requestKey: 'a' })
  advance(100)
  render({ requestKey: 'b' })
  expect(pending[0]!.signal.aborted).toBe(true)
  advance(50)
  render({ requestKey: 'c' })
  advance(100)
  expect(pending.map(({ key }) => key)).toEqual(['a', 'c'])
  await settle(() => pending[0]!.resolve('A'))
  await settle(() => pending[1]!.reject(new Error('C failed')))
  expect(results).toEqual([])
  expect(errors).toEqual(['C failed'])
})

test('a null key cancels without requesting', () => {
  render({ requestKey: 'a' })
  render({ requestKey: null })
  advance(200)
  expect(pending).toHaveLength(0)
})

test('re-rendering with the same key keeps the wait and uses the latest callbacks', async () => {
  render({ requestKey: 'a', delayMs: 100 })
  advance(60)
  render({ requestKey: 'a', delayMs: 0, label: '!' })
  advance(39)
  expect(pending).toHaveLength(0)
  advance(1)
  expect(pending.map(({ key }) => key)).toEqual(['a!'])
  render({ requestKey: 'a', label: '?' })
  await settle(() => pending[0]!.resolve('A'))
  expect(results).toEqual(['A?'])
})

test('unmounting aborts the request and drops its outcome', async () => {
  render({ requestKey: 'a' })
  advance(100)
  act(() => root.unmount())
  root = createRoot(container)
  expect(pending[0]!.signal.aborted).toBe(true)
  await settle(() => pending[0]!.resolve('A'))
  expect(results).toEqual([])
})
