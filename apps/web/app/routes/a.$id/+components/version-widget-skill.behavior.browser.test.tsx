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

async function render(versions: VersionRow[], width = 1024) {
  await page.viewport(width, 768)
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
  await render([followed, plain])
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
  await render([{ ...followed, skill: { ...followed.skill!, opens: 'file' } }])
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
  await render([{ ...plain, isCurrent: true, isDisplayed: true }])
  await expect
    .element(page.getByRole('button', { name: 'Version status: v1' }))
    .toBeVisible()
  expect(document.querySelector('[aria-label^="Skill:"]')).toBeNull()
})

test('a phone keeps the frame clear: no skill or version chip, only a dismissible update notice', async () => {
  await render([followed, plain], 390)
  await expect
    .element(page.getByRole('button', { name: 'Version status: v2' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' }))
    .not.toBeInTheDocument()

  await page.viewport(1024, 768)
  await expect
    .element(page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' }))
    .toBeVisible()
})

test('on a phone a newer version is announced with a notice that closes', async () => {
  await page.viewport(390, 768)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <MemoryRouter>
      <LocaleProvider locale="en">
        <VersionWidget
          versions={[followed, plain]}
          hasNewerVersion
          onOpenHistory={() => {}}
        />
      </LocaleProvider>
    </MemoryRouter>,
  )
  const notice = page.getByText('A new version is available')
  await expect.element(notice).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Dismiss notice' }))
  await expect.element(notice).not.toBeInTheDocument()
})
