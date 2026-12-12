import { afterEach, expect, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { VersionWidget } from './version-widget'
import type { VersionRow } from './version-history-types'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

const WIDTH = 1024
const HEIGHT = 768

const current: VersionRow = {
  id: 'v3',
  ordinal: 3,
  createdAt: '2026-12-11T00:00:00Z',
  sizeBytes: 12000,
  isCurrent: true,
  isDisplayed: true,
  skill: null,
}

const chip = page.getByRole('button', { name: 'Version status: v3' })
const grip = page.getByRole('button', { name: 'Move version button' })
const history = page.getByRole('heading', { name: 'Version history' })
const pill = () => chip.element().parentElement!.getBoundingClientRect()

async function render() {
  await page.viewport(WIDTH, HEIGHT)
  const floor = document.createElement('div')
  floor.className = 'fixed inset-0'
  floor.dataset.testid = 'floor'
  const host = document.createElement('div')
  document.body.appendChild(floor)
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <MemoryRouter>
      <LocaleProvider locale="en">
        <VersionWidget versions={[current]} onOpenHistory={() => {}} />
      </LocaleProvider>
    </MemoryRouter>,
  )
  await expect.element(chip).toBeVisible()
}

function dragChipTo(x: number, y: number) {
  return userEvent.dragAndDrop(chip, page.getByTestId('floor'), {
    targetPosition: { x, y },
  })
}

test('dragging the version button snaps it to the nearer edge without opening the history', async () => {
  await render()
  expect(pill().right).toBe(WIDTH - 12)

  await dragChipTo(80, 500)

  await expect.poll(() => pill().left).toBe(12)
  const { top, bottom } = chip.element().getBoundingClientRect()
  // The pointer lands on whole pixels; the chip's center is fractional.
  expect(Math.abs((top + bottom) / 2 - 500)).toBeLessThanOrEqual(1)
  await expect.element(chip).toHaveAttribute('aria-expanded', 'false')
  await expect.element(history).not.toBeInTheDocument()

  await userEvent.click(chip)
  await expect.element(history).toBeVisible()
  expect(history.element().getBoundingClientRect().bottom).toBeLessThan(
    pill().top,
  )
})

test('in the upper half the history opens below the button', async () => {
  await render()
  await dragChipTo(WIDTH - 80, 150)
  await expect.poll(() => pill().right).toBe(WIDTH - 12)

  await userEvent.click(chip)
  await expect.element(history).toBeVisible()
  expect(history.element().getBoundingClientRect().top).toBeGreaterThan(
    pill().bottom,
  )
})

test('arrow keys on the grip move the button up and across', async () => {
  await render()
  const start = pill().bottom

  await userEvent.click(grip)
  await userEvent.keyboard('{ArrowUp}')
  await expect.poll(() => pill().bottom).toBeCloseTo(start - 48, 0)
  expect(pill().right).toBe(WIDTH - 12)

  await userEvent.keyboard('{ArrowLeft}')
  await expect.poll(() => pill().left).toBe(12)
  expect(pill().bottom).toBeCloseTo(start - 48, 0)
  await expect.element(grip).toHaveFocus()

  await userEvent.keyboard('{ArrowRight}')
  await expect.poll(() => pill().right).toBe(WIDTH - 12)
})

test('the history offers a move to the other corner and back', async () => {
  await render()
  const start = pill().bottom

  await userEvent.click(chip)
  await expect
    .element(page.getByRole('button', { name: 'Reset position' }))
    .not.toBeInTheDocument()
  await userEvent.click(
    page.getByRole('button', { name: 'Move to bottom left' }),
  )
  await expect.poll(() => pill().left).toBe(12)
  expect(pill().bottom).toBeCloseTo(start, 0)
  await expect.element(chip).toHaveFocus()

  await userEvent.click(chip)
  await userEvent.click(
    page.getByRole('button', { name: 'Move to bottom right' }),
  )
  await expect.poll(() => pill().right).toBe(WIDTH - 12)

  await userEvent.click(grip)
  await userEvent.keyboard('{ArrowUp}')
  await userEvent.click(chip)
  await userEvent.click(page.getByRole('button', { name: 'Reset position' }))
  await expect.poll(() => pill().bottom).toBeCloseTo(start, 0)
})
