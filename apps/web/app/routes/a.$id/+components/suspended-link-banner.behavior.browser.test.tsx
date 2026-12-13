import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import type { LinkAppealState } from '~/lib/link-appeal'
import { SuspendedLinkBanner } from './suspended-link-banner'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ url: string; body: Record<string, unknown> }>,
    respond: (): Promise<Response> =>
      Promise.resolve(Response.json({ ok: true })),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return Response.json({})
    state.calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')),
    })
    return state.respond()
  }) as typeof fetch
  return state
})

let root: Root | undefined
beforeEach(async () => {
  await page.viewport(1280, 800)
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ ok: true }))
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function render(appeal: LinkAppealState | null, shareableId = 'file1') {
  root!.render(
    <LocaleProvider locale="en">
      <SuspendedLinkBanner
        shareableId={shareableId}
        reason="Looks like a sign-in page"
        appeal={appeal}
      />
    </LocaleProvider>,
  )
}

function mount(appeal: LinkAppealState | null = null) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  render(appeal)
}

const message = () =>
  page.getByRole('textbox', { name: en['visibilityDialog.link.appeal'] })
const send = () => page.getByRole('button', { name: /^Send request/ })
const sentLine = () => page.getByText(en['visibilityDialog.link.appealSent'])
const askAgain = () =>
  page.getByRole('button', { name: en['visibilityDialog.link.appealAgain'] })
const announcement = (text: string) =>
  page.getByRole('status').filter({ hasText: text })
const fail = (status: number, error: string) => () =>
  Promise.resolve(Response.json({ error }, { status }))

function describedText(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}

test('the request has a visible label, a hint, and a count, and asks for a message before sending', async () => {
  mount()
  await expect.element(message()).toBeInTheDocument()
  expect(describedText(message().element())).toBe(
    `${en['visibilityDialog.link.appealHint']} 0 / 1000`,
  )
  await expect.element(send()).not.toHaveAttribute('aria-disabled')
  await expect
    .element(send())
    .toHaveAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter')
  await send().click()
  const required = en['visibilityDialog.link.appealRequired']
  await expect.element(message()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(message()).toHaveFocus()
  expect(describedText(message().element())).toContain(required)
  expect(network.calls).toHaveLength(0)
})

test('a pasted message over the limit stays whole and is explained without a request', async () => {
  mount()
  const long = 'This report is an internal finance summary. '.repeat(30)
  await message().fill(long)
  await expect.element(message()).toHaveValue(long)
  await expect
    .element(page.getByText(`${long.trim().length} / 1000`))
    .toBeInTheDocument()
  await message().click()
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  const tooLong = en['form.tooLong'].replace('{max}', '1000')
  await expect.element(message()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(message().element())).toContain(tooLong)
  await expect.element(announcement(tooLong)).toBeInTheDocument()
  expect(network.calls).toHaveLength(0)
})

test('Control+Enter sends once; the field is read-only while sending', async () => {
  network.respond = () => new Promise(() => {})
  mount()
  await message().fill('  It is our own quarterly report.  ')
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await expect
    .element(page.getByRole('button', { name: /^Sending…/ }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(message()).toHaveAttribute('readonly')
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  page
    .getByRole('button', { name: /^Sending…/ })
    .element()
    .focus()
  await userEvent.keyboard('{Enter}')
  expect(network.calls).toEqual([
    {
      url: '/api/shareables/file1/appeal',
      body: { message: 'It is our own quarterly report.' },
    },
  ])
})

test('after sending, the form gives way to a lasting line that takes focus', async () => {
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  await expect.element(sentLine()).toHaveFocus()
  await expect.element(message()).not.toBeInTheDocument()
})

test('a request refused for the hour says the new message was not sent and when to ask again', async () => {
  const againAt = new Date(Date.now() + 40 * 60 * 1000 + 10_000).toISOString()
  network.respond = () =>
    Promise.resolve(
      Response.json(
        { error: { code: 'appeal-cooldown', details: { againAt } } },
        { status: 429 },
      ),
    )
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  const text = `${en['visibilityDialog.link.appealCooldown']} ${en[
    'visibilityDialog.link.appealAgainWhen'
  ].replace('{when}', 'in 40 minutes')}`
  await expect.element(send()).toHaveFocus()
  expect(describedText(send().element())).toBe(text)
  await expect.element(announcement(text)).toBeInTheDocument()
  await expect.element(sentLine()).not.toBeInTheDocument()
  await expect.element(message()).toHaveValue('It is our own quarterly report.')
})

test('a rejected message is explained under it, which keeps focus', async () => {
  network.respond = fail(400, 'invalid-appeal')
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  const text = en['visibilityDialog.link.appealInvalid'].replace(
    '{max}',
    '1000',
  )
  await expect.element(message()).toHaveFocus()
  await expect.element(message()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(message().element())).toContain(text)
})

test.each([
  [
    'offline',
    () => Promise.reject(new TypeError('Failed to fetch')),
    en['form.offline'],
  ],
  [
    '409',
    fail(409, 'not-suspended'),
    en['visibilityDialog.link.appealNotSuspended'],
  ],
  [
    '401',
    fail(401, 'unauthorized'),
    en['visibilityDialog.link.appealSignedOut'],
  ],
  [
    '403',
    fail(403, 'forbidden'),
    en['visibilityDialog.link.appealUnavailable'],
  ],
  ['500', fail(500, 'unexpected'), en['visibilityDialog.link.appealError']],
] as const)(
  'a %s failure is explained above Send, which takes focus, and the message is kept',
  async (_name, respond, text) => {
    network.respond = respond
    mount()
    await message().fill('It is our own quarterly report.')
    await message().click()
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    await expect.element(send()).toHaveFocus()
    expect(describedText(send().element())).toBe(text)
    expect(describedText(message().element())).not.toContain(text)
    await expect.element(message()).not.toHaveAttribute('aria-invalid')
    await expect
      .element(message())
      .toHaveValue('It is our own quarterly report.')
  },
)

test('a retry clears the earlier problem while it is sent', async () => {
  network.respond = fail(500, 'unexpected')
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  const failed = en['visibilityDialog.link.appealError']
  await expect.element(page.getByText(failed).first()).toBeInTheDocument()
  network.respond = () => new Promise(() => {})
  await send().click()
  await expect
    .element(page.getByRole('button', { name: /^Sending…/ }))
    .toBeInTheDocument()
  await expect.element(page.getByText(failed)).not.toBeInTheDocument()
})

test('a request already sent for this suspension shows when, and when the owner can ask again', async () => {
  const sentAt = new Date(Date.now() - 20 * 60 * 1000).toISOString()
  const againAt = new Date(Date.now() + 40 * 60 * 1000 + 10_000).toISOString()
  mount({ sentAt, againAt })
  await expect
    .element(
      page.getByText(
        en['visibilityDialog.link.appealSentWhen'].replace(
          '{when}',
          '20 minutes ago',
        ),
      ),
    )
    .toBeInTheDocument()
  await expect
    .element(
      page.getByText(
        en['visibilityDialog.link.appealAgainWhen'].replace(
          '{when}',
          'in 40 minutes',
        ),
      ),
    )
    .toBeInTheDocument()
  await expect.element(message()).not.toBeInTheDocument()
  await expect.element(askAgain()).not.toBeInTheDocument()
})

test('a request sent under a minute ago is shown without a time', async () => {
  mount({
    sentAt: null,
    againAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  await expect.element(sentLine()).toBeInTheDocument()
  await expect.element(message()).not.toBeInTheDocument()
})

test('after the cooldown the owner can ask again', async () => {
  const sentAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
  mount({ sentAt, againAt: null })
  await expect.element(askAgain()).toHaveAttribute('aria-expanded', 'false')
  await askAgain().click()
  await expect.element(askAgain()).toHaveAttribute('aria-expanded', 'true')
  await expect.element(message()).toHaveFocus()
  await expect.element(message()).toBeRequired()
  await message().fill('We removed the sign-in form.')
  await send().click()
  await expect.element(sentLine()).toHaveFocus()
  expect(network.calls).toHaveLength(1)
})

test.each(['Cancel', 'Escape'])(
  '%s puts the request away and returns focus to Ask again',
  async (how) => {
    const sentAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    mount({ sentAt, againAt: null })
    await askAgain().click()
    await message().fill('We removed the sign-in form.')
    if (how === 'Cancel')
      await page.getByRole('button', { name: en['confirm.cancel'] }).click()
    else await userEvent.keyboard('{Escape}')
    await expect.element(message()).not.toBeInTheDocument()
    await expect.element(askAgain()).toHaveFocus()
    await expect.element(askAgain()).toHaveAttribute('aria-expanded', 'false')
    expect(network.calls).toHaveLength(0)
  },
)

test('at phone width the first request waits behind a disclosure button', async () => {
  await page.viewport(390, 844)
  mount()
  const disclose = page.getByRole('button', {
    name: en['visibilityDialog.link.appeal'],
  })
  await expect.element(disclose).toHaveAttribute('aria-expanded', 'false')
  await expect.element(message()).not.toBeInTheDocument()
  const banner = disclose.element().closest('[data-slot="suspended-banner"]')!
  expect(banner.getBoundingClientRect().height).toBeLessThan(200)
  await disclose.click()
  await expect.element(disclose).toHaveAttribute('aria-expanded', 'true')
  await expect.element(message()).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await expect.element(message()).not.toBeInTheDocument()
  await expect.element(disclose).toHaveFocus()
})

test('at desktop width the request is open, no wider than the reading width, with Send under it', async () => {
  mount()
  await expect.element(message()).toBeVisible()
  await expect
    .element(
      page.getByRole('button', { name: en['visibilityDialog.link.appeal'] }),
    )
    .not.toBeInTheDocument()
  const field = message().element().getBoundingClientRect()
  const button = send().element().getBoundingClientRect()
  expect(field.width).toBeLessThanOrEqual(680)
  expect(button.top).toBeGreaterThan(field.bottom)
  expect(Math.abs(button.left - field.left)).toBeLessThan(1)
})

test('moving to another paused file starts its request afresh', async () => {
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  await expect.element(sentLine()).toBeInTheDocument()
  render(null, 'file2')
  await expect.element(message()).toBeInTheDocument()
  await expect.element(message()).toHaveValue('')
  await expect.element(sentLine()).not.toBeInTheDocument()
})
