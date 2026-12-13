import { LocaleProvider } from '~/hooks/use-t'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import '~/app.css'
import en from '~/i18n/en.json'
import Device from './device'

const transport = vi.hoisted(() => ({
  deviceVerify: vi.fn(),
  deviceApprove: vi.fn(),
  deviceDeny: vi.fn(),
  loadDeviceAgentApproval: vi.fn(),
  signInToCurrentPage: vi.fn(),
}))
vi.mock('~/lib/auth-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/auth-client')>()),
  deviceVerify: transport.deviceVerify,
  deviceApprove: transport.deviceApprove,
  deviceDeny: transport.deviceDeny,
  signInToCurrentPage: transport.signInToCurrentPage,
}))
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useSearchParams: () => [deviceParams],
}))
vi.mock('~/components/app/public-footer', () => ({ PublicFooter: () => null }))
vi.mock('~/components/app/focused-flow-brand', () => ({
  FocusedFlowBrand: () => null,
}))
vi.mock('~/components/app/landing-shell', () => ({
  LandingShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
  LandingHero: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
let deviceParams = new URLSearchParams()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

async function render(
  query: string,
  body: unknown = {},
  verification: unknown = { data: { status: 'pending' } },
) {
  deviceParams = new URLSearchParams(query)
  transport.deviceVerify.mockResolvedValue(verification)
  transport.deviceApprove.mockResolvedValue({ data: {} })
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => Response.json(body)),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <LocaleProvider locale="en">
        <Device
          {...({
            loaderData: { signedIn: true, agentApproval: null },
          } as Parameters<typeof Device>[0])}
        />
      </LocaleProvider>,
    ),
  )
}

const approve = () =>
  page.getByRole('button', { name: en['device.approve'], exact: true })
const confirmation = () =>
  page.getByRole('checkbox', { name: en['device.code_confirmation'] })
const deny = () =>
  page.getByRole('button', { name: en['device.deny'], exact: true })
const codeInput = () =>
  page.getByRole('textbox', { name: en['device.code_label'] })
const status = () => page.getByRole('status')

test.each([
  { agentApproval: null, publisherApproval: null },
  {},
  {
    agentApproval: {
      preset: 'agent',
      deviceName: 'UntrustedSentinel',
      projectSelector: 'Reports',
      fixedProject: null,
      fixedProjectError: true,
    },
  },
  {
    publisherApproval: {
      preset: 'publisher',
      requestedName: 'UntrustedSentinel',
      clients: [],
    },
  },
])('server approval envelope determines disclosure: %j', async (body) => {
  await render(
    'user_code=AB12CD34&preset=agent&device_name=UntrustedSentinel',
    body,
  )
  await expect
    .element(page.getByText(en['device.approval_warning']))
    .toBeVisible()
  if (body.agentApproval || body.publisherApproval) {
    await expect
      .element(page.getByText(en['device.unrestricted_disclosure']))
      .not.toBeInTheDocument()
  } else {
    await expect
      .element(page.getByText(en['device.unrestricted_disclosure']))
      .toBeVisible()
  }
  if (body.publisherApproval) {
    await expect
      .element(page.getByText('UntrustedSentinel', { exact: true }))
      .toBeVisible()
    expect(container!.querySelector('blockquote')?.textContent).toBe(
      'UntrustedSentinel',
    )
    await expect
      .element(page.getByText(en['device.publisher.nameSource']))
      .toBeVisible()
  } else {
    expect(container!.textContent).not.toContain('UntrustedSentinel')
  }
  await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
  if (body.agentApproval) {
    await expect.element(confirmation()).not.toBeInTheDocument()
    return
  }
  await expect.element(confirmation()).not.toBeChecked()
  await confirmation().click()
  await expect.element(approve()).not.toHaveAttribute('aria-disabled')
  await confirmation().click()
  await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
})

test('manual code entry approves without a checkbox', async () => {
  await render('')
  await page
    .getByRole('textbox', { name: en['device.code_label'] })
    .fill('ab12cd34')
  await expect
    .element(page.getByText(en['device.approval_warning']))
    .toBeVisible()
  await expect
    .element(page.getByText(en['device.unrestricted_disclosure']))
    .toBeVisible()
  await expect.element(confirmation()).not.toBeInTheDocument()
  await approve().click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
})

test('editing a checked prefill uses the new code without retaining confirmation', async () => {
  await render('user_code=AB12CD34')
  await confirmation().click()
  await page
    .getByRole('textbox', { name: en['device.code_label'] })
    .fill('EF56GH78')
  await expect.element(confirmation()).not.toBeInTheDocument()
  await expect.element(approve()).not.toHaveAttribute('aria-disabled')
  await approve().click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('EF56GH78', undefined)
})

test.each(['ab12-cd3', 'AB12CD34'])(
  'completing or reformatting query prefill %s still requires confirmation',
  async (prefill) => {
    await render(`user_code=${prefill}`)
    if (prefill === 'AB12CD34') {
      await confirmation().click()
      await expect.element(approve()).not.toHaveAttribute('aria-disabled')
    }
    await page
      .getByRole('textbox', { name: en['device.code_label'] })
      .fill('ab12cd34')
    await expect.element(confirmation()).not.toBeChecked()
    await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
    expect(transport.deviceApprove).not.toHaveBeenCalled()
    await confirmation().click()
    await expect.element(approve()).not.toHaveAttribute('aria-disabled')
    await approve().click()
    expect(transport.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
  },
)

test('comparison code stays large on desktop', async () => {
  await page.viewport(1024, 768)
  try {
    await render('user_code=AB12CD34')
    const input = container!.querySelector<HTMLInputElement>('#device-code')!
    expect(getComputedStyle(input).fontSize).toBe('24px')
  } finally {
    await page.viewport(1280, 720)
  }
})

test('opening without a code focuses the empty field without an alert', async () => {
  await render('')
  await expect.element(codeInput()).toHaveFocus()
  await expect.element(codeInput()).not.toHaveAttribute('aria-invalid')
  expect(container!.querySelector('[role="alert"]')).toBeNull()
  expect(transport.deviceVerify).not.toHaveBeenCalled()
})

test('Enter with a short code explains the length without verifying', async () => {
  await render('')
  await codeInput().fill('ab12')
  await userEvent.keyboard('{Enter}')
  const error = page.getByText(en['device.code.incomplete'])
  await expect.element(error).toHaveAttribute('id', 'device-code-error')
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(codeInput())
    .toHaveAttribute('aria-describedby', 'device-code-error')
  await expect.element(codeInput()).toHaveFocus()
  expect(transport.deviceVerify).not.toHaveBeenCalled()
  await codeInput().fill('ab12cd34')
  await expect.element(error).not.toBeInTheDocument()
  await expect.element(approve()).toBeVisible()
})

test('Enter checks an unrecognised code again from the field', async () => {
  await render('', {}, { error: { status: 400, error: 'invalid_request' } })
  await codeInput().fill('ab12cd34')
  await expect.element(page.getByText(en['device.code.notFound'])).toBeVisible()
  expect(transport.deviceVerify).toHaveBeenCalledTimes(1)
  await userEvent.keyboard('{Enter}')
  await expect.poll(() => transport.deviceVerify.mock.calls.length).toBe(2)
  await expect.element(page.getByText(en['device.code.notFound'])).toBeVisible()
  await expect.element(codeInput()).toHaveFocus()
})

test('pasting the verification link keeps only its code', async () => {
  await render('')
  await codeInput().fill('https://app.example/device?user_code=ab12-cd34')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
  await expect.element(approve()).toBeVisible()
  expect(transport.deviceVerify).toHaveBeenCalledWith('AB12CD34')
})

test.each([
  {
    verification: { error: { status: 400, error: 'invalid_request' } },
    message: en['device.code.notFound'],
    describedBy: 'device-code-error',
    invalid: true,
  },
  {
    verification: { error: { status: 404 } },
    message: en['device.code.notFound'],
    describedBy: 'device-code-error',
    invalid: true,
  },
  {
    verification: { error: { status: 400, error: 'expired_token' } },
    message: en['device.expired.body'],
    describedBy: 'device-code-alert',
    invalid: true,
  },
  {
    verification: { data: { status: 'used' } },
    message: en['device.already_handled.body'],
    describedBy: 'device-code-alert',
    invalid: true,
  },
  {
    verification: { error: { status: 500 } },
    message: en['device.unavailable.body'],
    describedBy: 'device-code-alert',
    invalid: false,
  },
])(
  'verification problem $verification is tied to the code field',
  async ({ verification, message, describedBy, invalid }) => {
    await render('user_code=AB12CD34', {}, verification)
    await expect.element(page.getByRole('alert')).toMatchTextContent(message)
    await expect
      .element(codeInput())
      .toHaveAttribute('aria-describedby', describedBy)
    expect(document.getElementById(describedBy)?.textContent).toContain(message)
    if (invalid) {
      await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
    } else {
      await expect.element(codeInput()).not.toHaveAttribute('aria-invalid')
    }
    await expect.element(approve()).not.toBeInTheDocument()
  },
)

test('approval stays in place while deciding, then focuses the result', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  let finish!: (response: unknown) => void
  transport.deviceApprove.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await approve().click()
  const approving = page.getByRole('button', {
    name: en['device.approving'],
    exact: true,
  })
  await expect.element(approving).toHaveFocus()
  await expect.element(approving).toHaveAttribute('aria-disabled', 'true')
  await expect.element(deny()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(status()).toHaveTextContent(en['device.approving'])
  await expect.element(codeInput()).toHaveAttribute('readonly')
  await approving.click({ force: true })
  expect(transport.deviceApprove).toHaveBeenCalledTimes(1)
  await act(async () => finish({ data: {} }))
  await expect.element(status()).toHaveTextContent(en['device.approved'])
  await expect.element(status()).toHaveFocus()
  await expect.element(codeInput()).toHaveAttribute('readonly')
  await expect.element(approving).not.toBeInTheDocument()
})

test('denial shows its own pending label', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceDeny.mockReturnValue(new Promise(() => {}))
  await deny().click()
  const denying = page.getByRole('button', {
    name: en['device.denying'],
    exact: true,
  })
  await expect.element(denying).toHaveFocus()
  await expect.element(status()).toHaveTextContent(en['device.denying'])
  await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
})

test('a refused approval returns focus to the code field with the reason', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceApprove.mockResolvedValue({ error: { status: 403 } })
  await approve().click()
  await expect
    .element(page.getByRole('alert'))
    .toMatchTextContent(en['device.already_handled.body'])
  await expect.element(codeInput()).toHaveFocus()
  await expect
    .element(codeInput())
    .toHaveAttribute('aria-describedby', 'device-code-alert')
})

test('a held approval moves focus to the confirmation it needs', async () => {
  await render('user_code=AB12CD34')
  await expect.element(confirmation()).not.toBeChecked()
  await approve().click({ force: true })
  await expect.element(confirmation()).toHaveFocus()
  expect(transport.deviceApprove).not.toHaveBeenCalled()
})
