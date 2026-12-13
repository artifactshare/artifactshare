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
beforeEach(() => {
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ ok: true }))
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function mount(appeal: LinkAppealState | null = null) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <SuspendedLinkBanner
        shareableId="file1"
        reason="Looks like a sign-in page"
        appeal={appeal}
      />
    </LocaleProvider>,
  )
}

const message = () =>
  page.getByRole('textbox', { name: en['visibilityDialog.link.appeal'] })
const send = () => page.getByRole('button', { name: /^Send request/ })
const sentLine = () => page.getByText(en['visibilityDialog.link.appealSent'])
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

test('a request inside the cooldown shows the same sent line', async () => {
  network.respond = fail(429, 'appeal-cooldown')
  mount()
  await message().fill('It is our own quarterly report.')
  await send().click()
  await expect.element(sentLine()).toHaveFocus()
  await expect.element(message()).not.toBeInTheDocument()
})

test.each([
  [
    'offline',
    () => Promise.reject(new TypeError('Failed to fetch')),
    en['form.offline'],
    false,
  ],
  [
    '409',
    fail(409, 'not-suspended'),
    en['visibilityDialog.link.appealNotSuspended'],
    false,
  ],
  [
    '401',
    fail(401, 'unauthorized'),
    en['visibilityDialog.link.appealSignedOut'],
    false,
  ],
  [
    '403',
    fail(403, 'forbidden'),
    en['visibilityDialog.link.appealUnavailable'],
    false,
  ],
  [
    '400',
    fail(400, 'invalid-appeal'),
    en['visibilityDialog.link.appealInvalid'].replace('{max}', '1000'),
    true,
  ],
  [
    '500',
    fail(500, 'unexpected'),
    en['visibilityDialog.link.appealError'],
    false,
  ],
] as const)(
  'a %s failure is explained under the message, which keeps focus',
  async (_name, respond, text, invalid) => {
    network.respond = respond
    mount()
    await message().fill('It is our own quarterly report.')
    await send().click()
    await expect.element(message()).toHaveFocus()
    expect(describedText(message().element())).toContain(text)
    if (invalid)
      await expect.element(message()).toHaveAttribute('aria-invalid', 'true')
    else await expect.element(message()).not.toHaveAttribute('aria-invalid')
    await expect
      .element(message())
      .toHaveValue('It is our own quarterly report.')
  },
)

test('a request already sent for this suspension shows when, instead of the form', async () => {
  const sentAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  mount({
    sentAt,
    againAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  await expect
    .element(
      page.getByText(
        en['visibilityDialog.link.appealSentWhen'].replace(
          '{when}',
          '3 hours ago',
        ),
      ),
    )
    .toBeInTheDocument()
  await expect.element(message()).not.toBeInTheDocument()
  await expect
    .element(
      page.getByRole('button', {
        name: en['visibilityDialog.link.appealAgain'],
      }),
    )
    .not.toBeInTheDocument()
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
  await page
    .getByRole('button', { name: en['visibilityDialog.link.appealAgain'] })
    .click()
  await expect.element(message()).toHaveFocus()
  await message().fill('We removed the sign-in form.')
  await send().click()
  await expect.element(sentLine()).toHaveFocus()
  expect(network.calls).toHaveLength(1)
})
