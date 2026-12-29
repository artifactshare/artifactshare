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
const yes = () =>
  page.getByRole('button', { name: en['device.ask.yes'], exact: true })
const no = () =>
  page.getByRole('button', { name: en['device.ask.no'], exact: true })
const deny = () =>
  page.getByRole('button', { name: en['device.deny'], exact: true })
const title = () => page.getByRole('heading', { level: 1 })
const codeInput = () =>
  page.getByRole('textbox', { name: en['device.code_label'] })
const status = () => page.getByRole('status')
const codeError = () =>
  document.getElementById('device-code-error')?.textContent ?? null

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
  if (body.agentApproval) {
    await expect
      .element(title())
      .toHaveTextContent(en['device.agent_project_unavailable.title'])
    await expect.element(yes()).not.toBeInTheDocument()
    expect(container!.textContent).not.toContain('UntrustedSentinel')
    return
  }
  await expect
    .element(page.getByText(en['device.approval_warning']))
    .toBeVisible()
  await expect.element(approve()).not.toBeInTheDocument()
  expect(container!.textContent).not.toContain('UntrustedSentinel')
  await yes().click()
  await expect
    .element(title())
    .toHaveTextContent(
      en[body.publisherApproval ? 'device.review.app' : 'device.review.cli'],
    )
  await expect.element(title()).toHaveFocus()
  await expect
    .element(
      page.getByText(
        en[
          body.publisherApproval ? 'device.can.app.own' : 'device.can.cli.all'
        ],
      ),
    )
    .toBeVisible()
  if (body.publisherApproval) {
    await expect
      .element(page.getByText('UntrustedSentinel', { exact: true }))
      .toBeVisible()
    await expect
      .element(page.getByText(en['device.publisher.nameSource']))
      .toBeVisible()
  } else {
    expect(container!.textContent).not.toContain('UntrustedSentinel')
  }
  await expect.element(approve()).not.toHaveAttribute('aria-disabled')
})

test('a typed code asks the same question as a link', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  await expect.element(title()).toHaveTextContent(en['device.ask.title'])
  await expect
    .element(page.getByText(en['device.approval_warning']))
    .toBeVisible()
  await yes().click()
  await approve().click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('AB12CD34', undefined)
})

test.each([
  {
    heading: 'device.agent_project_unavailable.title',
    body: {
      agentApproval: {
        preset: 'agent',
        projectSelector: 'Reports',
        fixedProject: null,
        fixedProjectError: true,
      },
    },
    verification: { data: { status: 'pending' } },
  },
  {
    heading: 'device.result.approved',
    body: {},
    verification: { data: { status: 'approved' } },
  },
] as const)(
  'a typed code that leaves the code field moves focus to $heading',
  async ({ heading, body, verification }) => {
    await render('', body, verification)
    await codeInput().fill('ab12cd34')
    await expect.element(title()).toHaveTextContent(en[heading])
    await expect.element(codeInput()).not.toBeInTheDocument()
    await expect.element(title()).toHaveFocus()
  },
)

test('an unusable project is announced when a link opens it', async () => {
  await render('user_code=AB12CD34', {
    agentApproval: {
      preset: 'agent',
      projectSelector: 'Reports',
      fixedProject: null,
      fixedProjectError: true,
    },
  })
  await expect
    .element(status())
    .toHaveTextContent(
      `${en['device.agent_project_unavailable.title']} ${en['device.agent_project_unavailable']}`,
    )
})

test('a check that recovers after the question returns to the review with focus', async () => {
  await render('user_code=AB12CD34')
  await yes().click()
  transport.deviceApprove.mockRejectedValueOnce(new Error('offline'))
  transport.deviceVerify.mockRejectedValueOnce(new Error('offline'))
  await approve().click()
  const retry = page.getByRole('button', {
    name: en['device.unavailable.retry'],
  })
  if (await retry.query()) await retry.click()
  await expect.element(title()).toHaveTextContent(en['device.review.cli'])
  await expect.element(approve()).toBeVisible()
  expect(document.activeElement).not.toBe(document.body)
})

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
  await expect.element(yes()).toBeVisible()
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

test('a verification link typed into the field asks the question', async () => {
  await render('')
  await codeInput().fill('https://app.example/device?user_code=ab12-cd34')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
  await expect.element(yes()).toBeVisible()
  expect(transport.deviceVerify).toHaveBeenCalledWith('AB12CD34')
})

test('a pasted verification link asks the question', async () => {
  await render('')
  await expect.element(page.getByText(en['device.sub'])).toBeVisible()
  await paste('https://other.example/device?user_code=ab12-cd34')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
  await yes().click()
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
  await codeInput().fill('')
  await userEvent.keyboard('ab12cd34x')
  await expect.element(codeInput()).toHaveValue('AB12-CD34')
})

test('a found code is announced', async () => {
  await render('user_code=AB12CD34')
  await expect.element(yes()).toBeVisible()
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
  await expect.element(yes()).toBeVisible()
  await expect.element(codeInput()).toHaveFocus()
  expect(transport.deviceVerify).toHaveBeenCalledTimes(2)
})

test('an expired code refused on approval says it expired', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceApprove.mockResolvedValue({
    error: { status: 400, error: 'expired_token' },
  })
  await yes().click()
  await approve().click()
  await expect.element(page.getByText(en['device.expired.title'])).toBeVisible()
  await expect
    .element(page.getByText(en['device.already_handled.title']))
    .not.toBeInTheDocument()
})

test('both answers hold the same way while denying', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceDeny.mockReturnValue(new Promise(() => {}))
  await no().click()
  const denying = page.getByRole('button', {
    name: en['device.denying'],
    exact: true,
  })
  await expect.element(denying).toHaveAttribute('aria-disabled', 'true')
  await expect.element(denying).toHaveFocus()
  await expect.element(status()).toHaveTextContent(en['device.denying'])
  await expect.element(codeInput()).toHaveAttribute('readonly')
  const held = [yes().element(), denying.element()].map((button) => {
    const style = getComputedStyle(button)
    return [style.pointerEvents, style.cursor, style.opacity]
  })
  expect(held[0]).toEqual(held[1])
  expect(held[0]![0]).not.toBe('none')
})

test('the answers line up with the text above them on a phone', async () => {
  await page.viewport(390, 844)
  try {
    await render('')
    await codeInput().fill('ab12cd34')
    await expect.element(yes()).toBeVisible()
    const warning = page.getByText(en['device.approval_warning']).element()
    expect(yes().element().getBoundingClientRect().left).toBeCloseTo(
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
    await expect.element(yes()).not.toBeInTheDocument()
  },
)

test('approval stays in place while deciding, then focuses the result', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  await yes().click()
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
  await approving.click({ force: true })
  expect(transport.deviceApprove).toHaveBeenCalledTimes(1)
  await act(async () => finish({ data: {} }))
  const result = page.getByRole('heading', {
    name: en['device.result.approved'],
  })
  await expect.element(result).toHaveFocus()
  expect(describedText(result.element())).toBe(
    `${en['device.result.approved.body']} ${en['device.can.revoke']}`,
  )
  await expect.element(status()).toBeEmptyDOMElement()
  await expect.element(codeInput()).not.toBeInTheDocument()
  await expect.element(approving).not.toBeInTheDocument()
})

test('a decision shows its result and can start over with another code', async () => {
  await render('user_code=AB12CD34')
  transport.deviceDeny.mockResolvedValue({ data: {} })
  await no().click()
  const result = page.getByRole('heading', { name: en['device.result.denied'] })
  await expect.element(result).toHaveFocus()
  await expect
    .element(page.getByText(en['device.result.denied.body']))
    .toBeVisible()
  await page.getByRole('button', { name: en['device.approveAnother'] }).click()
  await expect.element(result).not.toBeInTheDocument()
  await expect.element(codeInput()).toHaveValue('')
  await expect.element(codeInput()).toHaveFocus()
  await expect.element(codeInput()).not.toHaveAttribute('readonly')
  await expect.element(page.getByText(en['device.sub'])).toBeVisible()
  await userEvent.keyboard('ef56gh78')
  await expect.element(yes()).toBeVisible()
  expect(transport.deviceVerify).toHaveBeenLastCalledWith('EF56GH78')
})

test('a refused approval returns focus to the code field with the reason', async () => {
  await render('')
  await codeInput().fill('ab12cd34')
  transport.deviceApprove.mockResolvedValue({ error: { status: 403 } })
  await yes().click()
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

function describedText(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}
