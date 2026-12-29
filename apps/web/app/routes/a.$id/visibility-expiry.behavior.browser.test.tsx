import { act, type ComponentProps, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { toast, Toaster } from 'sonner'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale, TKey } from '~/i18n/messages'
import { bindI18n } from '~/lib/i18n'
import {
  formatLocalDate,
  linkExpiryBounds,
  resolveLinkExpiryDate,
} from '~/lib/link-expiry-date'
import { VisibilityDialog } from './+components/visibility-dialog'
import '~/app.css'

const state = vi.hoisted(() => ({ revalidate: vi.fn() }))
vi.mock('react-router', async (original) => ({
  ...(await original<typeof import('react-router')>()),
  useRevalidator: () => ({ revalidate: state.revalidate }),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let fetchMock: ReturnType<typeof vi.fn>
let openChange: ReturnType<typeof vi.fn<(open: boolean) => void>>
beforeEach(() => {
  state.revalidate.mockReset()
  fetchMock = vi.fn()
  openChange = vi.fn<(open: boolean) => void>()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(toast, 'error')
  vi.spyOn(toast, 'success')
  vi.spyOn(toast, 'dismiss')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await page.viewport(1280, 800)
})

const copy = (key: TKey, vars?: Record<string, string | number>) =>
  bindI18n('en').t(key, vars)

function localDate(offsetDays: number) {
  const day = new Date()
  day.setDate(day.getDate() + offsetDays)
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0'),
  ].join('-')
}

function endOfLocalDay(offsetDays: number) {
  const day = new Date()
  day.setDate(day.getDate() + offsetDays)
  day.setHours(23, 59, 59, 999)
  return day.toISOString()
}

function rangeMessage(maxDays: number) {
  const { min, max } = linkExpiryBounds(maxDays)
  return copy('visibilityDialog.link.expiryRange', {
    min: formatLocalDate(min, 'en'),
    max: formatLocalDate(max!, 'en'),
  })
}

type Props = ComponentProps<typeof VisibilityDialog>

type HarnessProps = Partial<Props> & { locale?: Locale }

function Harness({ locale = 'en', ...overrides }: HarnessProps) {
  const [open, setOpen] = useState(false)
  return (
    <LocaleProvider locale={locale}>
      <button type="button" onClick={() => setOpen(true)}>
        Open sharing
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More actions</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen(true)}>
            Change who can view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <VisibilityDialog
        open={open}
        onOpenChange={(next) => {
          openChange(next)
          setOpen(next)
        }}
        shareableId="abc123def4"
        currentVisibility="link"
        availableVisibilities={['private', 'workspace', 'link']}
        workspaceHd="example.com"
        projectBaseVisibility={null}
        owner={{
          id: 'u1',
          email: 'owner@example.com',
          name: 'Owner',
          image: null,
          initial: 'O',
        }}
        grants={[]}
        linkSharingAvailable
        linkExpiresAt={endOfLocalDay(10)}
        linkExpiryDefaultDays={7}
        linkExpiryMaxDays={30}
        linkExpired={false}
        {...overrides}
      />
    </LocaleProvider>
  )
}

async function openDialog(overrides: HarnessProps = {}) {
  await act(async () => root.render(<Harness {...overrides} />))
  await page.getByRole('button', { name: 'Open sharing' }).click()
  await expect.element(page.getByRole('dialog')).toBeVisible()
}

function expiryInput() {
  return page.getByLabelText(copy('visibilityDialog.link.expiry'), {
    exact: true,
  })
}
function expiryElement() {
  return expiryInput().element() as HTMLInputElement
}
function primaryButton() {
  return document.querySelector<HTMLButtonElement>(
    '[data-slot="dialog-footer"] button[type="submit"]',
  )!
}
function described(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}
function saved(expiresAt: string | null) {
  return Response.json({
    visibility: 'link',
    grants: [],
    link_expires_at: expiresAt,
  })
}
function refused(status: number, code: string, details?: object) {
  return Response.json(
    { error: { code, message: `raw ${code} message`, details } },
    { status },
  )
}
function pendingResponse() {
  let finish: (value: Response) => void = () => {
    throw new Error('request not started')
  }
  const promise = new Promise<Response>((resolve) => {
    finish = resolve
  })
  return { promise, finish: (value: Response) => finish(value) }
}

test.each([
  ['a past date', -1],
  ['a date past the workspace maximum', 31],
])(
  '%s is explained on the field when Save is pressed, without a request',
  async (_, offset) => {
    await openDialog()
    await expiryInput().fill(localDate(offset))
    const message = rangeMessage(30)
    expect(document.body.textContent).not.toContain(message)
    await userEvent.click(primaryButton())
    const input = expiryElement()
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(described(input)).toContain(message)
    expect(described(input)).not.toContain('workspace maximum')
    expect(document.body.textContent).not.toContain('workspace maximum')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(primaryButton().disabled).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    await expiryInput().fill(localDate(5))
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    expect(document.body.textContent).not.toContain(message)
    expect(described(input)).toContain('workspace maximum')
  },
)

test('an empty date asks for a date in the allowed range', async () => {
  await openDialog()
  await expiryInput().fill('')
  await userEvent.click(primaryButton())
  await vi.waitFor(() => expect(document.activeElement).toBe(expiryElement()))
  expect(described(expiryElement())).toContain(rangeMessage(30))
  expect(fetchMock).not.toHaveBeenCalled()
})

test('Enter in the date field saves the date and keeps focus in the dialog', async () => {
  fetchMock.mockResolvedValueOnce(saved(endOfLocalDay(12)))
  await openDialog()
  await expiryInput().fill(localDate(12))
  expiryElement().focus()
  await userEvent.keyboard('{Enter}')
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
    link_expires_at: (
      resolveLinkExpiryDate(localDate(12), 30) as { expiresAt: string }
    ).expiresAt,
  })
  expect(
    page.getByRole('dialog').element().contains(document.activeElement),
  ).toBe(true)
  expect(openChange).not.toHaveBeenCalledWith(false)
  expect(toast.error).not.toHaveBeenCalled()
})

test('the hint gives the relative expiry and the latest date the workspace allows', async () => {
  await openDialog()
  await expiryInput().fill(localDate(10))
  const { max } = linkExpiryBounds(30)
  expect(described(expiryElement())).toBe(
    `${copy('visibilityDialog.link.expiresIn', { relative: 'in 10 days' })} ${copy(
      'visibilityDialog.link.expiryMax',
      { date: formatLocalDate(max!, 'en'), days: 30 },
    )}`,
  )
  await expiryInput().fill(localDate(1))
  expect(described(expiryElement())).toContain('Expires tomorrow.')
  expect(expiryElement().max).toBe(max)
  expect(expiryElement().min).toBe(localDate(0))
  await expiryInput().fill(localDate(45))
  expect(described(expiryElement())).not.toContain('Expires')
})

test('the Japanese hint runs its two sentences together without a space', async () => {
  await openDialog({ locale: 'ja' })
  const input = page.getByLabelText(
    bindI18n('ja').t('visibilityDialog.link.expiry'),
    {
      exact: true,
    },
  )
  await input.fill(localDate(10))
  const { max } = linkExpiryBounds(30)
  const ja = bindI18n('ja')
  expect(described(input.element())).toBe(
    `${ja.t('visibilityDialog.link.expiresIn', { relative: '10 日後' })}${ja.t(
      'visibilityDialog.link.expiryMax',
      { date: formatLocalDate(max!, 'ja'), days: 30 },
    )}`,
  )
})

test('an offline save explains itself beside Save, toasts nothing, and clears on the next edit', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await openDialog()
  await expiryInput().fill(localDate(12))
  await userEvent.click(primaryButton())
  const save = primaryButton()
  await vi.waitFor(() => expect(described(save)).toBe(copy('form.offline')))
  expect(document.activeElement).toBe(save)
  expect(
    Array.from(document.querySelectorAll('[role="status"]')).map(
      (node) => node.textContent,
    ),
  ).toContain(copy('form.offline'))
  expect(toast.error).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('Failed to fetch')
  await expiryInput().fill(localDate(13))
  expect(document.body.textContent).not.toContain(copy('form.offline'))
  expect(save.hasAttribute('aria-describedby')).toBe(false)
})

test.each([
  [401, 'unauthorized', undefined, copy('visibilityDialog.error.signedOut')],
  [
    403,
    'link-sharing-disabled',
    undefined,
    copy('visibilityDialog.link.unavailable'),
  ],
  [
    429,
    'link-publish-rate-limited',
    { limit: 5, retryAfterSeconds: 5400 },
    copy('visibilityDialog.link.rateLimited', { limit: 5, hours: 2 }),
  ],
  [
    400,
    'too-many-grants',
    undefined,
    copy('visibilityDialog.grants.limitReached', { limit: 50 }),
  ],
  [
    400,
    'workspace-unavailable',
    undefined,
    copy('visibilityDialog.error.workspaceUnavailable'),
  ],
  [
    502,
    'commit-failed',
    undefined,
    copy('visibilityDialog.error.storageFailed'),
  ],
  [404, 'not-found', undefined, copy('visibilityDialog.error.unavailable')],
  [
    400,
    'bot-artifact-grant-unsupported',
    undefined,
    copy('visibilityDialog.error.botGrant'),
  ],
] as const)(
  'a %s %s reply is shown in our own words beside Save',
  async (status, code, details, message) => {
    fetchMock.mockResolvedValueOnce(refused(status, code, details))
    await openDialog()
    await expiryInput().fill(localDate(12))
    await userEvent.click(primaryButton())
    await vi.waitFor(() => expect(described(primaryButton())).toBe(message))
    expect(document.activeElement).toBe(primaryButton())
    expect(document.body.textContent).not.toContain(`raw ${code} message`)
    expect(toast.error).not.toHaveBeenCalled()
    expect(openChange).not.toHaveBeenCalledWith(false)
  },
)

test('a link-expiry-invalid reply for a date we allowed names the workspace policy on the field and reloads the policy', async () => {
  fetchMock.mockResolvedValueOnce(refused(400, 'link-expiry-invalid'))
  await openDialog()
  await expiryInput().fill(localDate(12))
  await userEvent.click(primaryButton())
  const input = expiryElement()
  await vi.waitFor(() => expect(document.activeElement).toBe(input))
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(described(input)).toContain(
    copy('visibilityDialog.link.expiryInvalid'),
  )
  expect(described(input)).not.toContain(rangeMessage(30))
  expect(state.revalidate).toHaveBeenCalledOnce()
  expect(primaryButton().hasAttribute('aria-describedby')).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()
})

test('a link-expiry-invalid reply for No expiration marks the checkbox, and unticking it clears the error with a date', async () => {
  fetchMock.mockResolvedValueOnce(refused(400, 'link-expiry-invalid'))
  await openDialog({ linkExpiryMaxDays: null, linkExpiryDefaultDays: null })
  const unlimited = page
    .getByRole('checkbox', { name: copy('visibilityDialog.link.unlimited') })
    .element() as HTMLButtonElement
  await userEvent.click(unlimited)
  await userEvent.click(primaryButton())
  await vi.waitFor(() => expect(document.activeElement).toBe(unlimited))
  expect(unlimited.getAttribute('aria-invalid')).toBe('true')
  expect(described(unlimited)).toBe(copy('visibilityDialog.link.expiryInvalid'))
  expect(primaryButton().hasAttribute('aria-describedby')).toBe(false)
  expect(expiryElement().hasAttribute('aria-invalid')).toBe(false)
  expect(state.revalidate).toHaveBeenCalledOnce()
  await userEvent.click(unlimited)
  expect(unlimited.hasAttribute('aria-invalid')).toBe(false)
  expect(expiryElement().hasAttribute('aria-invalid')).toBe(false)
  expect(document.body.textContent).not.toContain(
    copy('visibilityDialog.link.expiryInvalid'),
  )
  expect(expiryElement().value).toBe(localDate(10))
})

test('while saving, Save keeps focus, the fields are read-only, and the dialog stays open', async () => {
  const save = pendingResponse()
  fetchMock.mockImplementationOnce(() => save.promise)
  await openDialog({ linkExpiryMaxDays: null, linkExpiryDefaultDays: null })
  await expiryInput().fill(localDate(40))
  await userEvent.click(primaryButton())
  const button = primaryButton()
  await vi.waitFor(() =>
    expect(button.getAttribute('aria-disabled')).toBe('true'),
  )
  const unlimited = page
    .getByRole('checkbox', { name: copy('visibilityDialog.link.unlimited') })
    .element() as HTMLButtonElement
  const close = page
    .getByRole('button', { name: copy('common.close'), exact: true })
    .element() as HTMLButtonElement
  const cancel = page
    .getByRole('button', { name: copy('visibilityDialog.cancel') })
    .element() as HTMLButtonElement
  expect(button.disabled).toBe(false)
  expect(document.activeElement).toBe(button)
  await userEvent.dblClick(button, { force: true })
  expect(document.activeElement).toBe(button)
  const trigger = page
    .getByRole('dialog')
    .element()
    .querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
  expect(trigger.disabled).toBe(false)
  expect(trigger.getAttribute('aria-disabled')).toBe('true')
  await userEvent.click(trigger, { force: true })
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(button)
  expect(expiryElement().readOnly).toBe(true)
  expect(unlimited.getAttribute('aria-disabled')).toBe('true')
  expect(unlimited.disabled).toBe(false)
  expect(close.getAttribute('aria-disabled')).toBe('true')
  expect(cancel.getAttribute('aria-disabled')).toBe('true')
  expect(
    Array.from(document.querySelectorAll('[role="status"]'))
      .map((node) => node.textContent)
      .filter(Boolean),
  ).toEqual([copy('visibilityDialog.saving')])
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  for (const control of [close, cancel, unlimited]) control.click()
  expect(unlimited.getAttribute('aria-checked')).toBe('false')
  expect(openChange).not.toHaveBeenCalledWith(false)
  expect(page.getByRole('dialog').query()).not.toBeNull()
  expect(fetchMock).toHaveBeenCalledOnce()
  await act(async () => save.finish(saved(endOfLocalDay(40))))
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
  expect(document.activeElement).toBe(button)
  expect(button.textContent).toContain(copy('visibilityDialog.done'))
  expect(button.hasAttribute('aria-disabled')).toBe(false)
})

test.each(['Escape', 'Done', 'a save that leaves link sharing'] as const)(
  'closing with %s returns focus to the opener',
  async (how) => {
    if (how === 'a save that leaves link sharing')
      fetchMock.mockResolvedValueOnce(
        Response.json({
          visibility: 'private',
          grants: [],
          link_expires_at: null,
        }),
      )
    await openDialog({
      currentVisibility:
        how === 'a save that leaves link sharing' ? 'link' : 'private',
    })
    const opener = host.querySelector('button')!
    if (how === 'Escape') await userEvent.keyboard('{Escape}')
    else if (how === 'Done') await userEvent.click(primaryButton())
    else {
      await page.getByRole('button', { expanded: false }).first().click()
      await page
        .getByRole('menuitemradio', { name: /^Specific people/ })
        .click()
      await userEvent.click(primaryButton())
    }
    await vi.waitFor(() => expect(page.getByRole('dialog').query()).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(opener))
  },
)

test('closing a dialog opened from a menu returns focus to the menu button', async () => {
  await act(async () => root.render(<Harness currentVisibility="private" />))
  const trigger = page.getByRole('button', { name: 'More actions' })
  const menuButton = trigger.element()
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Change who can view' }).click()
  await expect.element(page.getByRole('dialog')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(page.getByRole('dialog').query()).toBeNull())
  await vi.waitFor(() => expect(document.activeElement).toBe(menuButton))
})

test('a link with no expiry under a new workspace maximum asks for a date', async () => {
  fetchMock.mockResolvedValueOnce(saved(endOfLocalDay(7)))
  await openDialog({ linkExpiresAt: null })
  const input = expiryElement()
  expect(input.disabled).toBe(false)
  expect(input.value).toBe(localDate(7))
  expect(described(input)).toContain(
    copy('visibilityDialog.link.expiryNowRequired'),
  )
  expect(
    page
      .getByRole('checkbox', { name: copy('visibilityDialog.link.unlimited') })
      .query(),
  ).toBeNull()
  expect(primaryButton().textContent).toContain(copy('visibilityDialog.save'))
  await userEvent.click(primaryButton())
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
    link_expires_at: (
      resolveLinkExpiryDate(localDate(7), 30) as { expiresAt: string }
    ).expiresAt,
  })
})

test('paused link sharing is offered as unavailable, with its reason', async () => {
  await openDialog({
    currentVisibility: 'private',
    linkSharingAvailable: false,
  })
  await page.getByRole('button', { expanded: false }).first().click()
  const link = page.getByRole('menuitemradio', {
    name: new RegExp(`^${copy('upload.visibility.link')}`),
  })
  const item = link.element() as HTMLElement
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.textContent).toContain(copy('visibilityDialog.link.unavailable'))
  item.click()
  item.focus()
  await userEvent.keyboard('{Enter}')
  expect(item.isConnected).toBe(true)
  expect(item.getAttribute('aria-checked')).toBe('false')
  await userEvent.keyboard('{Escape}')
  expect(
    page.getByLabelText(copy('visibilityDialog.link.expiry')).query(),
  ).toBeNull()
  expect(fetchMock).not.toHaveBeenCalled()
})

test('copying the link changes the button label and announces it without moving the layout', async () => {
  await openDialog()
  await Promise.all(document.getAnimations().map((motion) => motion.finished))
  const status = document.querySelector('[data-copy-status]')!
  const recipient = page
    .getByRole('link', { name: copy('visibilityDialog.link.openAsRecipient') })
    .element()
  const before = recipient.getBoundingClientRect().top
  const copyButton = page
    .getByRole('button', { name: copy('visibilityDialog.link.copyButton') })
    .element()
  expect(status.textContent).toBe('')
  expect(status.getBoundingClientRect().height).toBeLessThanOrEqual(1)
  await userEvent.click(copyButton)
  await vi.waitFor(() => expect(status.textContent).not.toBe(''))
  const outcome =
    status.textContent === copy('visibilityDialog.link.copied')
      ? copy('visibilityDialog.link.copied')
      : copy('visibilityDialog.link.copyFailedButton')
  expect(
    page.getByRole('button', { name: outcome, exact: true }).element(),
  ).toBe(copyButton)
  expect(recipient.getBoundingClientRect().top).toBe(before)
})

test('with link sharing paused, a link the workspace now requires to expire has nothing to save and no date error', async () => {
  await openDialog({ linkExpiresAt: null, linkSharingAvailable: false })
  expect(expiryElement().disabled).toBe(true)
  expect(primaryButton().textContent).toContain(copy('visibilityDialog.done'))
  await userEvent.click(primaryButton())
  await vi.waitFor(() => expect(openChange).toHaveBeenCalledWith(false))
  expect(document.body.textContent).not.toContain(rangeMessage(30))
  expect(fetchMock).not.toHaveBeenCalled()
})

test.each([
  [7, 7],
  [null, 30],
] as const)(
  'unticking No expiration fills the policy default or 30 days (default %s) with its hint, and the first Save sends it',
  async (defaultDays, days) => {
    fetchMock.mockResolvedValueOnce(saved(endOfLocalDay(days)))
    await openDialog({
      linkExpiresAt: null,
      linkExpiryMaxDays: null,
      linkExpiryDefaultDays: defaultDays,
    })
    const unlimited = page
      .getByRole('checkbox', { name: copy('visibilityDialog.link.unlimited') })
      .element() as HTMLButtonElement
    expect(unlimited.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(unlimited)
    expect(expiryElement().value).toBe(localDate(days))
    expect(described(expiryElement())).toContain(
      copy('visibilityDialog.link.expiresIn', { relative: `in ${days} days` }),
    )
    await userEvent.click(primaryButton())
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      link_expires_at: (
        resolveLinkExpiryDate(localDate(days), null) as { expiresAt: string }
      ).expiresAt,
    })
  },
)

test.each([
  [7, 30, 7],
  [null, null, 30],
] as const)(
  'Set a new expiry on an expired link (default %s) fills a date, moves focus to it with its hint, and is only locked while saving',
  async (defaultDays, maxDays, days) => {
    const save = pendingResponse()
    fetchMock.mockImplementationOnce(() => save.promise)
    await openDialog({
      linkExpired: true,
      linkExpiresAt: endOfLocalDay(-2),
      linkExpiryDefaultDays: defaultDays,
      linkExpiryMaxDays: maxDays,
    })
    const republish = page
      .getByRole('button', { name: copy('visibilityDialog.link.republish') })
      .element() as HTMLButtonElement
    await userEvent.click(republish)
    expect(document.activeElement).toBe(expiryElement())
    expect(expiryElement().value).toBe(localDate(days))
    expect(described(expiryElement())).toContain(`in ${days} days`)
    await userEvent.click(primaryButton())
    await vi.waitFor(() =>
      expect(republish.getAttribute('aria-disabled')).toBe('true'),
    )
    expect(republish.disabled).toBe(false)
    await act(async () => save.finish(saved(endOfLocalDay(days))))
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
  },
)

test('typing more people than the limit allows explains it inline and announces it, without a toast', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/grants/lookup')
      ? Response.json({ entries: [] })
      : new Response(null, { status: 500 }),
  )
  await openDialog({
    currentVisibility: 'private',
    grants: Array.from({ length: 49 }, (_, index) => ({
      email: `person${index}@example.com`,
      grantedAt: '2026-01-01T00:00:00.000Z',
      user: null,
    })),
  })
  await page
    .getByRole('combobox', {
      name: copy('visibilityDialog.grants.inputPlaceholder'),
    })
    .fill('new1@example.com new2@example.com')
  await page
    .getByRole('button', { name: copy('visibilityDialog.grants.addButton') })
    .click()
  const message = copy('visibilityDialog.grants.limitReached', { limit: 50 })
  await vi.waitFor(() =>
    expect(
      Array.from(document.querySelectorAll('[role="status"]')).map((node) =>
        node.textContent?.trim(),
      ),
    ).toContain(message),
  )
  expect(page.getByRole('dialog').element().textContent).toContain(message)
  expect(toast.error).not.toHaveBeenCalled()
})

test('the success toast of the last save is dismissed when the next save starts', async () => {
  const toasterHost = document.createElement('div')
  document.body.appendChild(toasterHost)
  const toasterRoot = createRoot(toasterHost)
  toast.dismiss()
  try {
    await act(async () => toasterRoot.render(<Toaster />))
    expect(toasterHost.querySelector('[data-sonner-toast]')).toBeNull()
    fetchMock
      .mockResolvedValueOnce(saved(endOfLocalDay(12)))
      .mockResolvedValueOnce(refused(502, 'commit-failed'))
    await openDialog()
    await expiryInput().fill(localDate(12))
    await userEvent.click(primaryButton())
    await vi.waitFor(() =>
      expect(toasterHost.textContent).toContain(
        copy('visibilityDialog.success'),
      ),
    )
    await expiryInput().fill(localDate(13))
    await userEvent.click(primaryButton())
    await vi.waitFor(() =>
      expect(described(primaryButton())).toBe(
        copy('visibilityDialog.error.storageFailed'),
      ),
    )
    await vi.waitFor(() => {
      const toasts = Array.from(
        toasterHost.querySelectorAll('[data-sonner-toast]'),
      ).filter((node) =>
        node.textContent?.includes(copy('visibilityDialog.success')),
      )
      expect(toasts.map((node) => node.getAttribute('data-removed'))).toEqual(
        toasts.map(() => 'true'),
      )
    })
  } finally {
    await act(async () => toasterRoot.unmount())
    toasterHost.remove()
  }
})

test('a quick second save still shows its own success toast', async () => {
  const toasterHost = document.createElement('div')
  document.body.appendChild(toasterHost)
  const toasterRoot = createRoot(toasterHost)
  toast.dismiss()
  const successToasts = () =>
    Array.from(toasterHost.querySelectorAll('[data-sonner-toast]')).filter(
      (node) => node.textContent?.includes(copy('visibilityDialog.success')),
    )
  try {
    await act(async () => toasterRoot.render(<Toaster />))
    fetchMock
      .mockResolvedValueOnce(saved(endOfLocalDay(12)))
      .mockResolvedValueOnce(saved(endOfLocalDay(13)))
    await openDialog()
    await expiryInput().fill(localDate(12))
    await userEvent.click(primaryButton())
    await vi.waitFor(() => expect(successToasts()).toHaveLength(1))
    const [first] = successToasts()
    await expiryInput().fill(localDate(13))
    await userEvent.click(primaryButton())
    await vi.waitFor(() => expect(first!.isConnected).toBe(false))
    await vi.waitFor(() =>
      expect(
        successToasts().filter(
          (node) => node.getAttribute('data-removed') !== 'true',
        ),
      ).toHaveLength(1),
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => toasterRoot.unmount())
    toasterHost.remove()
  }
})

test('at phone width the footer actions are at least 44 pixels tall', async () => {
  await page.viewport(390, 800)
  await openDialog()
  await expiryInput().fill(localDate(12))
  await Promise.all(document.getAnimations().map((motion) => motion.finished))
  const footer = document.querySelector('[data-slot="dialog-footer"]')!
  const buttons = Array.from(footer.querySelectorAll('button'))
  expect(buttons).toHaveLength(2)
  for (const button of buttons)
    expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
})

test.each([
  ['ja', 390, true],
  ['en', 390, true],
  ['ja', 1280, false],
] as const)(
  'the %s share link and its copy button stack at %s pixels: %s',
  async (locale, width, stacked) => {
    await page.viewport(width, 800)
    await openDialog({ locale })
    await Promise.all(document.getAnimations().map((motion) => motion.finished))
    const t = bindI18n(locale).t
    const url = page
      .getByRole('textbox', { name: t('visibilityDialog.link.urlLabel') })
      .element()
    const button = page
      .getByRole('button', { name: t('visibilityDialog.link.copyButton') })
      .element()
    const urlBox = url.getBoundingClientRect()
    const buttonBox = button.getBoundingClientRect()
    if (stacked) {
      expect(buttonBox.top).toBeGreaterThanOrEqual(urlBox.bottom)
      expect(buttonBox.width).toBe(urlBox.width)
    } else {
      expect(buttonBox.left).toBeGreaterThanOrEqual(urlBox.right)
      expect(buttonBox.top).toBeLessThan(urlBox.bottom)
    }
    expect(url.scrollWidth).toBeLessThanOrEqual(Math.ceil(urlBox.width) + 1000)
  },
)

test('a project manager switches a colleague’s file without the people field', async () => {
  fetchMock.mockResolvedValue(
    Response.json({
      visibility: 'workspace',
      grants: [],
      link_expires_at: null,
    }),
  )
  await openDialog({
    ownerControls: false,
    currentVisibility: 'project',
    availableVisibilities: ['project', 'workspace'],
    projectBaseVisibility: 'private',
    linkExpiresAt: null,
  })
  const dialog = page.getByRole('dialog')
  await expect
    .element(
      dialog.getByText(copy('visibilityDialog.projectAudience.ownerOnly')),
    )
    .toBeVisible()
  expect(document.querySelector('[role="combobox"]')).toBeNull()
  await dialog.getByRole('button', { expanded: false }).click()
  await page
    .getByRole('menuitemradio', { name: /^Everyone in this workspace/u })
    .click()
  await expect
    .element(
      dialog.getByText(copy('visibilityDialog.projectAudience.workspace')),
    )
    .toBeVisible()
  await userEvent.click(primaryButton())
  await vi.waitFor(() => expect(openChange).toHaveBeenLastCalledWith(false))
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
    visibility: 'workspace',
  })
})

test.each([
  [false, { visibility: 'project' }],
  [true, { visibility: 'project', slack_notify: false }],
])(
  'a first share says it notifies Slack and can skip it (%s)',
  async (mute, expected) => {
    fetchMock.mockResolvedValue(
      Response.json({
        visibility: 'project',
        grants: [],
        link_expires_at: null,
      }),
    )
    await openDialog({
      currentVisibility: 'private',
      availableVisibilities: ['private', 'project', 'link'],
      projectBaseVisibility: 'private',
      linkExpiresAt: null,
      firstShareSlackChannel: 'design',
    })
    const optOut = page.getByRole('checkbox', {
      name: copy('upload.slackNotify.optOut'),
    })
    await expect.element(optOut).not.toBeInTheDocument()
    await page.getByRole('button', { expanded: false }).first().click()
    await page
      .getByRole('menuitemradio', {
        name: new RegExp(`^${copy('upload.visibility.project')}`),
      })
      .click()
    await expect
      .element(optOut)
      .toHaveAccessibleDescription(
        copy('slackNotify.share', { channel: 'design' }),
      )
    if (mute) {
      await optOut.click()
      await expect
        .element(optOut)
        .toHaveAccessibleDescription(
          copy('slackNotify.muted', { channel: 'design' }),
        )
    }
    await page
      .getByRole('button', { name: copy('visibilityDialog.save') })
      .click()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual(expected)
  },
)
