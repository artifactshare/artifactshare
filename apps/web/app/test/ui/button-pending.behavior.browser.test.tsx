import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { page, server } from 'vitest/browser'
import { waitForBrowserLayout } from '~/test/browser-layout'
import { Button } from '@artifactshare/ui/button'
import '~/app.css'

function Harness({ onSave }: { onSave: () => void }) {
  const [pending, setPending] = useState(false)
  return (
    <>
      <Button
        pending={pending}
        pendingLabel="Saving…"
        onClick={() => {
          onSave()
          setPending(true)
        }}
      >
        Save
      </Button>
      <button type="button" onClick={() => setPending(false)}>
        Finish
      </button>
    </>
  )
}

test('the pressed button says what it is doing, holds its width, and ignores another press', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onSave = vi.fn()
  try {
    await act(async () => root.render(<Harness onSave={onSave} />))
    await waitForBrowserLayout()
    const idle = page.getByRole('button', { name: 'Save', exact: true })
    const width = idle.element().getBoundingClientRect().width

    await idle.click()
    const busy = page.getByRole('button', { name: 'Saving…', exact: true })
    await expect.element(busy).toHaveAttribute('aria-disabled', 'true')
    await expect.element(busy).toHaveAttribute('aria-busy', 'true')
    expect(busy.element().getBoundingClientRect().width).toBe(width)
    const spinner = busy.element().querySelector('svg')!
    await vi.waitFor(() => expect(getComputedStyle(spinner).opacity).toBe('1'))

    ;(busy.element() as HTMLButtonElement).click()
    expect(onSave).toHaveBeenCalledTimes(1)

    await page.getByRole('button', { name: 'Finish' }).click()
    await expect
      .element(page.getByRole('button', { name: 'Save', exact: true }))
      .not.toHaveAttribute('aria-disabled')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test('with reduced motion the spinner still waits before it shows', async () => {
  await server.commands.setReducedMotion('reduce')
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<Harness onSave={vi.fn()} />))
    await waitForBrowserLayout()
    const button = container.querySelector('button')!
    await act(async () => button.click())
    const spinner = button.querySelector('svg')!
    expect(getComputedStyle(spinner).opacity).toBe('0')
    await vi.waitFor(() => expect(getComputedStyle(spinner).opacity).toBe('1'))
  } finally {
    await act(async () => root.unmount())
    container.remove()
    await server.commands.setReducedMotion(null)
  }
})
