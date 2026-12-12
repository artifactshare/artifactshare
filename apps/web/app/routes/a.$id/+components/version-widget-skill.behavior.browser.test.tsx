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

const followed: VersionRow = {
  id: 'v2',
  ordinal: 2,
  createdAt: '2026-12-11T00:00:00Z',
  sizeBytes: 12000,
  isCurrent: true,
  isDisplayed: true,
  skill: {
    id: 'skill-1',
    name: 'jtcc-design',
    title: 'JTCC標準デザイン',
    version: 2,
    opens: 'catalog',
  },
}
const plain: VersionRow = {
  id: 'v1',
  ordinal: 1,
  createdAt: '2026-12-10T00:00:00Z',
  sizeBytes: 11000,
  isCurrent: false,
  skill: null,
}

function render(versions: VersionRow[]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <MemoryRouter>
      <LocaleProvider locale="en">
        <VersionWidget versions={versions} onOpenHistory={() => {}} />
      </LocaleProvider>
    </MemoryRouter>,
  )
}

test('the version chip names the skill title the displayed version followed and links to it', async () => {
  render([followed, plain])
  const chip = page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' })
  await expect.element(chip).toHaveTextContent('JTCC標準デザイン')
  // The version stays at the right edge, where it sits on every page.
  const version = page.getByRole('button', { name: 'Version status: v2' })
  expect(chip.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    version.element().getBoundingClientRect().left,
  )

  await userEvent.click(chip)
  await expect
    .element(page.getByText('This version followed JTCC標準デザイン v2.'))
    .toBeVisible()
  await expect
    .element(page.getByRole('link', { name: 'Open skill' }))
    .toHaveAttribute('href', '/skills/skill-1')
  await expect
    .element(page.getByRole('button', { name: 'Close' }))
    .toHaveFocus()

  await userEvent.keyboard('{Escape}')
  await expect.element(chip).toHaveFocus()
  await expect
    .element(page.getByText('This version followed JTCC標準デザイン v2.'))
    .not.toBeInTheDocument()
})

test('a viewer who cannot use the skill is sent to its file, and told so', async () => {
  render([{ ...followed, skill: { ...followed.skill!, opens: 'file' } }])
  await userEvent.click(
    page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' }),
  )
  await expect
    .element(page.getByRole('link', { name: 'Open skill file' }))
    .toHaveAttribute('href', '/a/skill-1')
  await expect
    .element(page.getByText(/redo it with another skill/))
    .not.toBeInTheDocument()
})

test('a version made without a skill shows only the version chip', async () => {
  render([{ ...plain, isCurrent: true, isDisplayed: true }])
  await expect
    .element(page.getByRole('button', { name: 'Version status: v1' }))
    .toBeVisible()
  expect(document.querySelector('[aria-label^="Skill:"]')).toBeNull()
})
