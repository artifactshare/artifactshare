// @vitest-environment happy-dom
import { act, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useAdjustOnChange } from './use-adjust-on-change'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
const committed: string[] = []

function Probe({ source }: { source: string }) {
  const [label, setLabel] = useState(`initial ${source}`)
  useAdjustOnChange(source, (next) => setLabel(`reset ${next}`))
  useLayoutEffect(() => {
    committed.push(label)
  })
  return (
    <button type="button" onClick={() => setLabel('edited')}>
      {label}
    </button>
  )
}

const adjust = vi.fn()
function Counter({ source }: { source: string }) {
  useAdjustOnChange(source, adjust)
  return null
}

beforeEach(() => {
  committed.length = 0
  adjust.mockClear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

test('does not adjust on mount', () => {
  act(() => root.render(<Counter source="a" />))
  expect(adjust).not.toHaveBeenCalled()
})

test('adjusts once per new value', () => {
  act(() => root.render(<Counter source="a" />))
  act(() => root.render(<Counter source="b" />))
  act(() => root.render(<Counter source="b" />))
  expect(adjust).toHaveBeenCalledTimes(1)
  expect(adjust).toHaveBeenCalledWith('b')
})

test('keeps local edits while the value stays the same', () => {
  act(() => root.render(<Probe source="a" />))
  act(() => container.querySelector('button')!.click())
  act(() => root.render(<Probe source="a" />))
  expect(container.textContent).toBe('edited')
})

test('never commits the stale state for a new value', () => {
  act(() => root.render(<Probe source="a" />))
  act(() => root.render(<Probe source="b" />))
  expect(container.textContent).toBe('reset b')
  expect(committed).toEqual(['initial a', 'reset b'])
})
