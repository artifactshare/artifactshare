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
vi.mock('~/components/app/landing-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/components/app/landing-shell')>()),
  LandingShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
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
const codeError = () =>
  document.getElementById('device-code-error')?.textContent ?? null
const subtitle = () => page.getByText(/^(Enter the code|Check that the code)/)

async function paste(text: string) {
  const source = document.createElement('textarea')
  source.value = text
  document.body.appendChild(source)
  source.focus()
  source.select()
  await userEvent.copy()
  source.remove()
  await codeInput().click()
  await userEvent.paste()
}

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
  await expect.poll(codeError).toBe(en['device.code.incomplete'])
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(codeInput())
    .toHaveAttribute('aria-describedby', 'device-code-error')
  await expect.element(codeInput()).toHaveFocus()
  expect(transport.deviceVerify).not.toHaveBeenCalled()
  await codeInput().fill('ab12cd34')
  await expect.poll(codeError).toBeNull()
  await expect.element(approve()).toBeVisible()
})

test('Enter checks an unrecognised code again from the field', async () => {
  await render('', {}, { error: { status: 400, error: 'invalid_request' } })
  await codeInput().fill('ab12cd34')
  await expect.poll(codeError).toBe(en['device.code.notFound'])
  expect(transport.deviceVerify).toHaveBeenCalledTimes(1)
  await userEvent.keyboard('{Enter}')
  await expect.poll(() => transport.deviceVerify.mock.calls.length).toBe(2)
  await expect.poll(codeError).toBe(en['device.code.notFound'])
  await expect.element(codeInput()).toHaveFocus()
})

test('a verification link typed into the field asks to confirm its code', async () => {
  await render('')
  await codeInput().fill('https://app.example/device?user_code=ab12-cd34')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
  await expect.element(approve()).toBeVisible()
  expect(transport.deviceVerify).toHaveBeenCalledWith('AB12CD34')
  await expect.element(confirmation()).not.toBeChecked()
  await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
})

test('a pasted verification link asks to confirm its code', async () => {
  await render('')
  await expect.element(subtitle()).toHaveTextContent(en['device.sub'])
  await paste('https://other.example/device?user_code=ab12-cd34')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
  await expect.element(confirmation()).not.toBeChecked()
  await expect.element(approve()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(subtitle()).toHaveTextContent(en['device.subPrefilled'])
  await confirmation().click()
  await approve().click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
})

test('a pasted link without a code asks for the code instead', async () => {
  await render('')
  await paste('https://app.example/device')
  await expect.element(codeInput()).toHaveValue('')
  await expect.poll(codeError).toBe(en['device.code.incomplete'])
  await expect.element(codeInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(status()).toHaveTextContent(en['device.code.incomplete'])
  expect(transport.deviceVerify).not.toHaveBeenCalled()
  await userEvent.keyboard('a')
  await expect.poll(codeError).toBeNull()
})

test('a labelled paste keeps the code, and typing past eight keeps the first eight', async () => {
  await render('')
  await paste('Code: GEJT8JFA')
  await expect.element(codeInput()).toHaveValue('GEJT-8JFA')
  expect(transport.deviceVerify).toHaveBeenCalledWith('GEJT8JFA')
  await expect.element(confirmation()).not.toBeInTheDocument()
  await codeInput().fill('')
  await userEvent.keyboard('ab12cd34x')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
})

test('a prefilled code gets its own subtitle', async () => {
  await render('user_code=AB12CD34')
  await expect.element(subtitle()).toHaveTextContent(en['device.subPrefilled'])
})

test('a found code is announced', async () => {
  await render('user_code=AB12CD34')
  await expect.element(approve()).toBeVisible()
  await expect.element(status()).toHaveTextContent(en['device.ready'])
})

test('editing a code that was not found clears the problem without flagging its length', async () => {
  await render('', {}, { error: { status: 404 } })
  await codeInput().fill('ab12cd34')
  await expect.poll(codeError).toBe(en['device.code.notFound'])
  await userEvent.keyboard('{Enter}')
  await expect.poll(() => transport.deviceVerify.mock.calls.length).toBe(2)
  await expect.poll(codeError).toBe(en['device.code.notFound'])
  await userEvent.keyboard('{Backspace}')
  await expect.element(codeInput()).toHaveValue('AB12-CD3')
  await expect.poll(codeError).toBeNull()
  await expect.element(status()).toHaveTextContent('')
  await expect.element(codeInput()).not.toHaveAttribute('aria-invalid')
  await userEvent.keyboard('{Enter}')
  await expect.poll(codeError).toBe(en['device.code.incomplete'])
})

test('a code that is not found is spoken once, from the status', async () => {
  await render('', {}, { error: { status: 404 } })
  await codeInput().fill('ab12cd34')
  await expect.poll(codeError).toBe(en['device.code.notFound'])
  await expect.element(status()).toHaveTextContent(en['device.code.notFound'])
  expect(container!.querySelector('[role="alert"]')).toBeNull()
})

test('a check that could not finish can be tried again', async () => {
  await render('user_code=AB12CD34', {}, { error: { status: 500 } })
  const retry = page.getByRole('button', {
    name: en['device.unavailable.retry'],
  })
  await expect.element(retry).toBeVisible()
  transport.deviceVerify.mockResolvedValue({ data: { status: 'pending' } })
  await retry.click()
  await expect.element(approve()).toBeVisible()
  await expect.element(codeInput()).toHaveFocus()
  expect(transport.deviceVerify).toHaveBeenCalledTimes(2)
})

test('an expired code refused on approval says it expired', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceApprove.mockResolvedValue({
    error: { status: 400, error: 'expired_token' },
  })
  await approve().click()
  await expect.element(page.getByText(en['device.expired.title'])).toBeVisible()
  await expect
    .element(page.getByText(en['device.already_handled.title']))
    .not.toBeInTheDocument()
})

test('Approve and Deny hold the same way while deciding', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceDeny.mockReturnValue(new Promise(() => {}))
  await deny().click()
  const denying = page.getByRole('button', {
    name: en['device.denying'],
    exact: true,
  })
  await expect.element(denying).toHaveAttribute('aria-disabled', 'true')
  const held = [approve().element(), denying.element()].map((button) => {
    const style = getComputedStyle(button)
    return [style.pointerEvents, style.cursor, style.opacity]
  })
  expect(held[0]).toEqual(held[1])
  expect(held[0]![0]).not.toBe('none')
})

test('Approve and Deny line up with the text above them on a phone', async () => {
  await page.viewport(390, 844)
  try {
    await render('')
    await codeInput().fill('ab12cd34')
    await expect.element(approve()).toBeVisible()
    const warning = page.getByText(en['device.approval_warning']).element()
    expect(approve().element().getBoundingClientRect().left).toBeCloseTo(
      warning.getBoundingClientRect().left,
      0,
    )
  } finally {
    await page.viewport(1280, 720)
  }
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
    invalid: false,
  },
  {
    verification: { data: { status: 'used' } },
    message: en['device.already_handled.body'],
    describedBy: 'device-code-alert',
    invalid: false,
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
    const described = () => document.getElementById(describedBy)
    await expect.poll(() => described()?.textContent).toContain(message)
    expect(described()!.checkVisibility()).toBe(true)
    await expect.element(status()).toMatchTextContent(message)
    expect(container!.querySelector('[role="alert"]')).toBeNull()
    await expect
      .element(codeInput())
      .toHaveAttribute('aria-describedby', describedBy)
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
  const result = page.getByRole('heading', {
    name: en['device.result.approved'],
  })
  await expect.element(result).toHaveFocus()
  expect(describedText(result.element())).toBe(en['device.result.body'])
  await expect.element(status()).toBeEmptyDOMElement()
  await expect.element(codeInput()).toHaveAttribute('readonly')
  await expect.element(approving).not.toBeInTheDocument()
})

test('deciding holds the confirmation', async () => {
  await render('user_code=AB12CD34')
  await confirmation().click()
  transport.deviceApprove.mockReturnValue(new Promise(() => {}))
  await approve().click()
  await expect
    .element(page.getByRole('button', { name: en['device.approving'] }))
    .toBeVisible()
  await expect.element(confirmation()).toBeDisabled()
  await expect.element(confirmation()).toBeChecked()
})

test('a decision shows its result and can start over with another code', async () => {
  await render('user_code=AB12CD34')
  transport.deviceDeny.mockResolvedValue({ data: {} })
  await deny().click()
  const result = page.getByRole('heading', { name: en['device.result.denied'] })
  await expect.element(result).toHaveFocus()
  await expect.element(page.getByText(en['device.result.body'])).toBeVisible()
  await page.getByRole('button', { name: en['device.approveAnother'] }).click()
  await expect.element(result).not.toBeInTheDocument()
  await expect.element(codeInput()).toHaveValue('')
  await expect.element(codeInput()).toHaveFocus()
  await expect.element(codeInput()).not.toHaveAttribute('readonly')
  await expect.element(subtitle()).toHaveTextContent(en['device.sub'])
  await userEvent.keyboard('ef56gh78')
  await expect.element(approve()).toBeVisible()
  await expect.element(confirmation()).not.toBeInTheDocument()
  expect(transport.deviceVerify).toHaveBeenLastCalledWith('EF56GH78')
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
    .element(page.getByText(en['device.already_handled.body']))
    .toBeVisible()
  await expect.element(codeInput()).toHaveFocus()
  await expect.element(status()).toBeEmptyDOMElement()
  await expect
    .element(codeInput())
    .toHaveAttribute('aria-describedby', 'device-code-alert')
})

test('a held approval explains the confirmation it needs', async () => {
  await render('user_code=AB12CD34')
  await expect.element(confirmation()).not.toBeChecked()
  const required = en['device.code_confirmation_required']
  await expect.element(page.getByText(required)).not.toBeInTheDocument()
  await approve().click({ force: true })
  await expect.element(confirmation()).toHaveFocus()
  const error = page.getByText(required)
  await expect.element(error).toBeVisible()
  await expect.element(confirmation()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(confirmation().element())).toBe(required)
  expect(describedText(approve().element())).toContain(required)
  expect(transport.deviceApprove).not.toHaveBeenCalled()
  await confirmation().click()
  await expect.element(error).not.toBeInTheDocument()
  expect(describedText(approve().element())).not.toContain(required)
})

function describedText(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}
