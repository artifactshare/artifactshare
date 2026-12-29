import { LocaleProvider } from '~/hooks/use-t'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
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
vi.mock('~/lib/auth-client', () => transport)
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useSearchParams: () => [new URLSearchParams('user_code=ABCD1234')],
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
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let container: HTMLDivElement | undefined
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove()
  vi.resetAllMocks()
})

async function render(clients: Array<{ id: string; name: string }>) {
  transport.deviceVerify.mockResolvedValue({ data: { status: 'pending' } })
  transport.loadDeviceAgentApproval.mockResolvedValue({
    preset: 'publisher',
    requestedName: 'Employee dashboard',
    clients,
  })
  transport.deviceApprove.mockResolvedValue({ data: {} })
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
  await expect.element(yes()).toBeVisible()
}

const button = (key: keyof typeof en) =>
  page.getByRole('button', { name: en[key], exact: true })
const yes = () => button('device.ask.yes')
const choice = (key: keyof typeof en) =>
  page.getByRole('radio', { name: en[key], exact: true })
const clientSelect = () =>
  page.getByRole('combobox', { name: en['device.publisher.client'] })

test('the first app is new without asking, and shows its name', async () => {
  await render([])
  await yes().click()
  await expect
    .element(page.getByText('Employee dashboard', { exact: true }))
    .toBeVisible()
  await expect
    .element(page.getByText(en['device.publisher.nameSource']))
    .toBeVisible()
  expect(container!.querySelector('[role="radio"]')).toBeNull()
  await button('device.approve').click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('ABCD1234', undefined, {
    mode: 'create-new',
  })
})

test('a name allowed before says which files it reaches and continues that client', async () => {
  await render([{ id: 'client1', name: 'Employee dashboard' }])
  await yes().click()
  const note = page.getByText(en['device.publisher.sameName'])
  await expect.element(note).toBeVisible()
  await expect.element(clientSelect()).not.toBeInTheDocument()
  const allow = button('device.approve.continue')
  expect(allow.element().getAttribute('aria-describedby')).toContain(
    note.element().id,
  )
  await allow.click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('ABCD1234', undefined, {
    mode: 'continue-existing',
    client_id: 'client1',
  })
})

test('a name allowed before can still continue another client', async () => {
  await render([
    { id: 'client1', name: 'Employee dashboard' },
    { id: 'client2', name: 'Other dashboard' },
  ])
  await yes().click()
  await clientSelect().click()
  await page.getByRole('option', { name: 'Other dashboard' }).click()
  await expect
    .element(page.getByText(en['device.publisher.sameName']))
    .not.toBeInTheDocument()
  await button('device.approve').click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('ABCD1234', undefined, {
    mode: 'continue-existing',
    client_id: 'client2',
  })
})

test('a refused approval keeps the client that was picked', async () => {
  await render([
    { id: 'client1', name: 'Employee dashboard' },
    { id: 'client2', name: 'Other dashboard' },
  ])
  await yes().click()
  await clientSelect().click()
  await page.getByRole('option', { name: 'Other dashboard' }).click()
  transport.deviceApprove.mockResolvedValueOnce({ error: { status: 400 } })
  await button('device.approve').click()
  await expect
    .element(page.getByRole('main').getByText(en['device.retry']).first())
    .toBeVisible()
  await button('device.approve').click()
  expect(transport.deviceApprove).toHaveBeenLastCalledWith(
    'ABCD1234',
    undefined,
    { mode: 'continue-existing', client_id: 'client2' },
  )
})

test('a refused approval asks again when the picked client is gone', async () => {
  const same = { id: 'client1', name: 'Employee dashboard' }
  const third = { id: 'client3', name: 'Third dashboard' }
  await render([same, { id: 'client2', name: 'Other dashboard' }, third])
  await yes().click()
  await clientSelect().click()
  await page.getByRole('option', { name: 'Other dashboard' }).click()
  transport.deviceApprove.mockResolvedValueOnce({ error: { status: 400 } })
  transport.loadDeviceAgentApproval.mockResolvedValue({
    preset: 'publisher',
    requestedName: 'Employee dashboard',
    clients: [same, third],
  })
  await button('device.approve').click()
  await expect
    .element(button('device.approve'))
    .toHaveAttribute('aria-disabled', 'true')
  expect(transport.deviceApprove).toHaveBeenCalledTimes(1)
})

test('a new name next to earlier clients has to be chosen', async () => {
  await render([{ id: 'client1', name: 'Other dashboard' }])
  await yes().click()
  await expect
    .element(button('device.approve'))
    .toHaveAttribute('aria-disabled', 'true')
  await button('device.approve').click({ force: true })
  const required = page.getByText(en['device.publisher.choiceRequired'])
  await expect.element(required).toBeVisible()
  await expect.element(choice('device.publisher.new')).toHaveFocus()
  await expect
    .element(page.getByRole('radiogroup'))
    .toHaveAttribute('aria-describedby', required.element().id)
  expect(transport.deviceApprove).not.toHaveBeenCalled()
  await choice('device.publisher.new').click()
  await button('device.approve').click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('ABCD1234', undefined, {
    mode: 'create-new',
  })
})

test('continuing under a new name needs the earlier client', async () => {
  await render([{ id: 'client1', name: 'Other dashboard' }])
  await yes().click()
  await choice('device.publisher.continue').click()
  await button('device.approve').click({ force: true })
  await expect.element(clientSelect()).toHaveFocus()
  const required = page.getByText(en['device.publisher.clientRequired'])
  await expect
    .element(clientSelect())
    .toHaveAttribute('aria-describedby', required.element().id)
  expect(transport.deviceApprove).not.toHaveBeenCalled()
  await clientSelect().click()
  await page.getByRole('option', { name: 'Other dashboard' }).click()
  await expect.element(required).not.toBeInTheDocument()
  transport.deviceApprove.mockReturnValue(new Promise(() => {}))
  await button('device.approve').click()
  expect(transport.deviceApprove).toHaveBeenCalledWith('ABCD1234', undefined, {
    mode: 'continue-existing',
    client_id: 'client1',
  })
  await expect.element(choice('device.publisher.new')).toBeDisabled()
  await expect.element(clientSelect()).toBeDisabled()
})

test('denial needs no choice', async () => {
  await render([{ id: 'client1', name: 'Other dashboard' }])
  await button('device.ask.no').click()
  expect(transport.deviceDeny).toHaveBeenCalledWith('ABCD1234')
})
