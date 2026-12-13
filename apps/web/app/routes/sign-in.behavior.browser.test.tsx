import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import SignIn from './sign-in'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ path: string; body: Record<string, unknown> }>,
    respond: (_path: string): Promise<Response> =>
      Promise.resolve(Response.json({ success: true })),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    const text = await request.text()
    state.calls.push({ path, body: text ? JSON.parse(text) : {} })
    return state.respond(path)
  }) as typeof fetch
  return state
})

const SEND = '/api/auth/email-otp/send-verification-otp'
const VERIFY = '/api/auth/sign-in/email-otp'

const wrongCode = () =>
  Promise.resolve(
    Response.json(
      { code: 'INVALID_OTP', message: 'Invalid OTP' },
      { status: 400 },
    ),
  )
const sent = () => Promise.resolve(Response.json({ success: true }))

let root: Root | undefined
beforeEach(() => {
  network.calls = []
  network.respond = (path) => (path === VERIFY ? wrongCode() : sent())
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function mount({ maintenance = false } = {}) {
  const router = createMemoryRouter(
    [
      {
        id: 'root',
        loader: () => ({ maintenance }),
        element: <Outlet />,
        children: [{ path: '/sign-in', element: <SignIn /> }],
      },
    ],
    {
      initialEntries: ['/sign-in?method=email'],
    },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
}

const calls = (path: string) =>
  network.calls.filter((call) => call.path === path)
const emailInput = () =>
  page.getByRole('textbox', { name: en['signin.email.placeholder'] })
const codeInput = () =>
  page.getByRole('textbox', { name: en['signin.otp.placeholder'] })
const button = (name: string) => page.getByRole('button', { name, exact: true })
const sendButton = () =>
  page.getByRole('button', { name: new RegExp(`^${en['signin.otp.send']}`) })

async function reachCodeStep(email = 'reader@example.com') {
  mount()
  await emailInput().fill(email)
  await sendButton().click()
  await expect.element(codeInput()).toHaveFocus()
}

function describedText(element: Element) {
  return element
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}
const announcement = (text: string) =>
  page.getByRole('status').filter({ hasText: text })

function respondTo(path: string, response: () => Promise<Response>) {
  network.respond = (requested) =>
    requested === path
      ? response()
      : requested === VERIFY
        ? wrongCode()
        : sent()
}

test('an invalid email is explained under the field without a request', async () => {
  mount()
  await emailInput().fill('not-an-email')
  await userEvent.keyboard('{Enter}')
  await expect.element(emailInput()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(emailInput().element())).toBe(en['signin.email.invalid'])
  await expect.element(emailInput()).toHaveFocus()
  await expect
    .element(announcement(en['signin.email.invalid']))
    .toBeInTheDocument()
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
  expect(calls(SEND)).toHaveLength(0)
})

test('sending shows its pending label and holds the form', async () => {
  respondTo(SEND, () => new Promise(() => {}))
  mount()
  await emailInput().fill('reader@example.com')
  await sendButton().click()
  await expect
    .element(page.getByRole('button', { name: /^Sending…/ }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(emailInput()).toHaveAttribute('readonly')
  await expect
    .element(button(en['signin.email.collapse']))
    .toHaveAttribute('aria-disabled', 'true')
  await userEvent.keyboard('{Enter}')
  expect(calls(SEND)).toHaveLength(1)
})

test.each(['123 456', '123-456', ' 12-34 56 ', '1234567890'])(
  'pasting %j keeps six digits',
  async (pasted) => {
    await reachCodeStep()
    await codeInput().fill(pasted)
    await expect.element(codeInput()).toHaveValue('123456')
  },
)

test('the sent-to hint describes the code field', async () => {
  await reachCodeStep()
  const hint = page.getByText(
    'We sent a code to reader@example.com. Enter it below.',
  )
  await expect.element(hint).toHaveAttribute('id', 'signin-code-hint')
  await expect
    .element(codeInput())
    .toHaveAttribute('aria-describedby', 'signin-code-hint')
  await expect.element(button(en['signin.otp.verify'])).toBeEnabled()
})

test('a short code is explained under the field without a request', async () => {
  await reachCodeStep()
  await codeInput().fill('123')
  await button(en['signin.otp.verify']).click()
  const error = page.getByText(en['signin.otp.incomplete'])
  await expect.element(error).toBeVisible()
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(codeInput())
    .toHaveAttribute(
      'aria-describedby',
      `signin-code-hint ${error.element().id}`,
    )
  await expect.element(codeInput()).toHaveFocus()
  expect(calls(VERIFY)).toHaveLength(0)
})

test('a wrong code focuses and selects the field', async () => {
  await reachCodeStep()
  await codeInput().fill('123456')
  await userEvent.keyboard('{Enter}')
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(codeInput().element())).toBe(
    `We sent a code to reader@example.com. Enter it below. ${en['signin.otp.invalid']}`,
  )
  await expect
    .element(announcement(en['signin.otp.invalid']))
    .toBeInTheDocument()
  await expect.element(codeInput()).toHaveFocus()
  const input = codeInput().element() as HTMLInputElement
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6])
  expect(calls(VERIFY)).toHaveLength(1)
})

test('too many attempts sends focus to Resend', async () => {
  respondTo(VERIFY, () =>
    Promise.resolve(
      Response.json(
        { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts' },
        { status: 403 },
      ),
    ),
  )
  await reachCodeStep()
  await codeInput().fill('123456')
  await button(en['signin.otp.verify']).click()
  const error = page.getByText(en['signin.otp.tooManyAttempts'])
  await expect.element(error).toBeVisible()
  await expect.element(button(en['signin.otp.resend'])).toHaveFocus()
  await expect
    .element(button(en['signin.otp.resend']))
    .toHaveAttribute('aria-describedby', error.element().id)
})

test('a rate limit asks the person to wait', async () => {
  respondTo(VERIFY, () =>
    Promise.resolve(
      Response.json({ message: 'Too many requests' }, { status: 429 }),
    ),
  )
  await reachCodeStep()
  await codeInput().fill('123456')
  await button(en['signin.otp.verify']).click()
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent(en['signin.error.rateLimited'])
  await expect.element(codeInput()).not.toHaveAttribute('aria-invalid')
})

test('verifying shows its pending label and ignores a second submit', async () => {
  respondTo(VERIFY, () => new Promise(() => {}))
  await reachCodeStep()
  await codeInput().fill('123456')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(button(en['signin.otp.verifying']))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(codeInput()).toHaveAttribute('readonly')
  await expect
    .element(button(en['signin.otp.resend']))
    .toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(button(en['signin.otp.changeEmail']))
    .toHaveAttribute('aria-disabled', 'true')
  await userEvent.keyboard('{Enter}')
  expect(calls(VERIFY)).toHaveLength(1)
})

test('Change email returns focus to the filled email field', async () => {
  await reachCodeStep()
  await button(en['signin.otp.changeEmail']).click()
  await expect.element(emailInput()).toHaveFocus()
  await expect.element(emailInput()).toHaveValue('reader@example.com')
})

test('Resend clears the code, says so, and returns to the field', async () => {
  await reachCodeStep()
  await codeInput().fill('123')
  await button(en['signin.otp.resend']).click()
  const hint = page.getByText('We sent a new code to reader@example.com.')
  await expect.element(hint).toBeVisible()
  await expect.element(codeInput()).toHaveValue('')
  await expect.element(codeInput()).toHaveFocus()
  expect(calls(SEND)).toHaveLength(2)
})

test('typing after an empty submit keeps every character', async () => {
  mount()
  await emailInput().click()
  await userEvent.keyboard('{Enter}')
  await expect.element(emailInput()).toHaveAttribute('aria-invalid', 'true')
  await userEvent.keyboard('me@example.com')
  await expect.element(emailInput()).toHaveValue('me@example.com')
  await expect.element(emailInput()).not.toHaveAttribute('aria-invalid')
})

test('typing after a short code keeps every digit', async () => {
  await reachCodeStep()
  await userEvent.keyboard('123{Enter}')
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  await userEvent.keyboard('456')
  await expect.element(codeInput()).toHaveValue('123456')
  expect(calls(VERIFY)).toHaveLength(0)
})

test('fixing the email clears the spoken problem', async () => {
  mount()
  await emailInput().fill('not-an-email')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(announcement(en['signin.email.invalid']))
    .toBeInTheDocument()
  await userEvent.keyboard('{End}x')
  await expect
    .element(announcement(en['signin.email.invalid']))
    .not.toBeInTheDocument()
})

test('maintenance explains itself above the form and holds Send', async () => {
  mount({ maintenance: true })
  const notice = page.getByText(en['lp.maintenanceAuth'])
  await expect.element(notice).toBeVisible()
  const form = document.getElementById('signin-email-form')!
  expect(
    notice.element().compareDocumentPosition(form) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await expect.element(sendButton()).toHaveAttribute('aria-disabled', 'true')
  expect((sendButton().element() as HTMLButtonElement).disabled).toBe(false)
  expect(describedText(sendButton().element())).toBe(en['lp.maintenanceAuth'])
  await emailInput().fill('reader@example.com')
  await userEvent.keyboard('{Enter}')
  await userEvent.tab()
  await expect.element(sendButton()).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await expect
    .element(announcement(en['lp.maintenanceAuth']))
    .toBeInTheDocument()
  expect(calls(SEND)).toHaveLength(0)
})

test('a locked code waits for Resend before Sign in works again', async () => {
  respondTo(VERIFY, () =>
    Promise.resolve(
      Response.json(
        { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts' },
        { status: 403 },
      ),
    ),
  )
  await reachCodeStep()
  await codeInput().fill('123456')
  await userEvent.keyboard('{Enter}')
  const error = page.getByText(en['signin.otp.tooManyAttempts'])
  await expect.element(error).toBeVisible()
  expect(en['signin.otp.tooManyAttempts']).toContain(en['signin.otp.resend'])
  await expect.element(codeInput()).toHaveAttribute('readonly')
  const signIn = button(en['signin.otp.verify'])
  await expect.element(signIn).toHaveAttribute('aria-disabled', 'true')
  expect(describedText(signIn.element())).toBe(en['signin.otp.tooManyAttempts'])
  await codeInput().click()
  await userEvent.keyboard('{Enter}')
  await expect.element(button(en['signin.otp.resend'])).toHaveFocus()
  expect(calls(VERIFY)).toHaveLength(1)
  respondTo(VERIFY, wrongCode)
  await button(en['signin.otp.resend']).click()
  await expect.element(codeInput()).toHaveFocus()
  await expect.element(codeInput()).not.toHaveAttribute('readonly')
  await expect.element(error).not.toBeInTheDocument()
  await expect.element(signIn).not.toHaveAttribute('aria-disabled')
  await userEvent.keyboard('654321{Enter}')
  await expect.poll(() => calls(VERIFY).length).toBe(2)
})

test('a resent code is read once, from the focused field', async () => {
  await reachCodeStep()
  await button(en['signin.otp.resend']).click()
  const resent = 'We sent a new code to reader@example.com.'
  await expect.element(codeInput()).toHaveFocus()
  await expect.poll(() => describedText(codeInput().element())).toBe(resent)
  await expect
    .element(page.getByRole('status').filter({ hasText: resent }))
    .not.toBeInTheDocument()
})

test('a resend while the field is focused is spoken from the status', async () => {
  await reachCodeStep()
  const resend = button(en['signin.otp.resend']).element() as HTMLElement
  resend.click()
  await expect.element(codeInput()).toHaveFocus()
  await expect
    .element(
      page
        .getByRole('status')
        .filter({ hasText: 'We sent a new code to reader@example.com.' }),
    )
    .toBeInTheDocument()
})
