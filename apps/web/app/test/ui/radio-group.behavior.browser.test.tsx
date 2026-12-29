import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import '~/app.css'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  vi.useRealTimers()
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

function Choices({
  onValueChange,
}: {
  onValueChange: (value: string) => void
}) {
  const [value, setValue] = useState('a')
  return (
    <>
      <button type="button">Before</button>
      <RadioGroup
        aria-label="Choices"
        value={value}
        onValueChange={(next) => {
          onValueChange(next)
          setValue(next)
        }}
      >
        {['a', 'b', 'c'].map((item) => (
          <label key={item} className="flex items-center gap-2">
            <RadioGroupItem value={item} />
            {item.toUpperCase()}
          </label>
        ))}
      </RadioGroup>
    </>
  )
}

async function renderChoices() {
  const onValueChange = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root?.render(<Choices onValueChange={onValueChange} />))
  const radio = (name: string) =>
    page.getByRole('radio', { name }).element() as HTMLButtonElement
  await vi.waitFor(() => expect(radio('A').isConnected).toBe(true))
  radio('A').focus()
  return { onValueChange, radio }
}

test('an arrow key held until focus moves selects the next choice once', async () => {
  const { onValueChange, radio } = await renderChoices()
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  await userEvent.keyboard('{ArrowDown>}')
  await act(async () => vi.runOnlyPendingTimers())
  vi.useRealTimers()
  await userEvent.keyboard('{/ArrowDown}')
  await vi.waitFor(() =>
    expect(radio('B').getAttribute('aria-checked')).toBe('true'),
  )
  expect(document.activeElement).toBe(radio('B'))
  expect(onValueChange.mock.calls).toEqual([['b']])
})

test('an arrow key released before focus moves selects the next choice once', async () => {
  const { onValueChange, radio } = await renderChoices()
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(radio('A'))
  await act(async () => vi.runOnlyPendingTimers())
  vi.useRealTimers()
  await vi.waitFor(() =>
    expect(radio('B').getAttribute('aria-checked')).toBe('true'),
  )
  expect(document.activeElement).toBe(radio('B'))
  expect(onValueChange.mock.calls).toEqual([['b']])
})

test('each arrow move selects once, and focus from Tab selects nothing', async () => {
  const { onValueChange, radio } = await renderChoices()
  await userEvent.keyboard('{ArrowDown}')
  await vi.waitFor(() =>
    expect(radio('B').getAttribute('aria-checked')).toBe('true'),
  )
  await userEvent.keyboard('{ArrowDown}')
  await vi.waitFor(() =>
    expect(radio('C').getAttribute('aria-checked')).toBe('true'),
  )
  await userEvent.keyboard('{ArrowUp}')
  await vi.waitFor(() =>
    expect(radio('B').getAttribute('aria-checked')).toBe('true'),
  )
  expect(onValueChange.mock.calls).toEqual([['b'], ['c'], ['b']])
  ;(
    page.getByRole('button', { name: 'Before' }).element() as HTMLElement
  ).focus()
  await userEvent.keyboard('{Tab}')
  await vi.waitFor(() => expect(document.activeElement).toBe(radio('B')))
  expect(onValueChange).toHaveBeenCalledTimes(3)
})
