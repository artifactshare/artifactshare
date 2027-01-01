import { parseSubmission, report } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  expectCentredBeside,
  expectReadAndStackedInOrder,
  waitForBrowserLayout,
} from '~/test/browser-layout'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import { MenuTabBar } from '~/routes/_home/+components/menu-tab-bar'
import type { ApiTokenListItem } from '~/services/api-tokens.server'
import ApiTokensPage from './+components/ai-tools-page'
import { clientAction } from './_content/tokens'
import '~/app.css'

const REQUIRED = 'トークンの名前を入力してください。'
const TOO_LONG = 'トークン名は 100 文字以内にしてください。'
const CREATE_INTERRUPTED =
  '通信が途切れたため、トークンが発行されている可能性があります。もう一度試しても、二重には発行されません。発行済みだった場合は、失効させて新しく発行する手順を表示します。'
const EXISTING_BODY =
  '通信が途切れたため、このトークンの値は表示できません。失効させてから、新しく発行してください。'
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

let root: Root | undefined
afterEach(async () => {
  root?.unmount()
  document.body.replaceChildren()
  await page.viewport(414, 896)
})

const families = Array.from({ length: 6 }, (_, index) => ({
  familyId: `session-${index}0000000`,
  deviceName: `Workstation ${index}`,
  publisherClientName: null,
  preset: 'unrestricted' as const,
  createdAt: '2026-01-01T00:00:00Z',
  lastUsedAt: null,
  expiresAt: '2099-01-01T00:00:00Z',
}))

function TokensPage({ tabBar }: { tabBar: boolean }) {
  const loaded = useLoaderData<{ tokens: ApiTokenListItem[] }>()
  return (
    <TooltipProvider>
      <ApiTokensPage
        loaderData={{
          tokens: loaded.tokens,
          mcpConnections: [],
          appSignIns: [],
          cliFamilies: families,
          createdToken: null,
        }}
      />
      {tabBar ? <MenuTabBar workspaceName="Workspace" /> : null}
    </TooltipProvider>
  )
}

async function mount(
  respond: (form: FormData) => Promise<unknown>,
  refresh: () => Promise<void> = async () => {},
  {
    tabBar = false,
    tokens = () => [],
  }: { tabBar?: boolean; tokens?: () => ApiTokenListItem[] } = {},
) {
  const posted: FormData[] = []
  const router = createMemoryRouter(
    [
      {
        path: '/settings/tokens',
        element: <TokensPage tabBar={tabBar} />,
        loader: async () => {
          await refresh()
          return { tokens: [...tokens()] }
        },
        action: throughClientAction(clientAction, async ({ request }) => {
          const form = await request.formData()
          posted.push(form)
          return respond(form)
        }),
      },
    ],
    { initialEntries: ['/settings/tokens'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale="ja">
        <RouterProvider router={router} />
      </LocaleProvider>,
    ),
  )
  return posted
}

function created(form: FormData) {
  return data({
    ok: true,
    code: 'created',
    intent: 'create',
    name: String(form.get('name')).trim(),
    token: 'as_browser_test_secret',
    result: report(parseSubmission(form), { reset: true }),
  })
}

const nameInput = () => page.getByRole('textbox', { name: '名前' })
const createButton = () =>
  page.getByRole('button', { name: '発行', exact: true })
const reveal = (name: string) =>
  page.getByRole('heading', { name: `トークンを発行しました: ${name}` })

test('a blank name is checked on the page and focus goes to the name with its message', async () => {
  const posted = await mount(async (form) => created(form))
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)

  await nameInput().fill('  ')
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(0)

  await userEvent.keyboard('Deploy')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(REQUIRED)).not.toBeInTheDocument()
})

test('on a phone, the message sits between the name and Create, in reading order and on screen', async () => {
  await page.viewport(390, 844)
  await mount(async (form) => created(form))
  await createButton().click()
  await expect.element(page.getByText(REQUIRED)).toBeVisible()
  await waitForBrowserLayout()
  expectReadAndStackedInOrder(
    nameInput().element(),
    page.getByText(REQUIRED).element(),
    createButton().element(),
  )
})

test('on a wide screen, Create stays centred beside the name and keeps its colour while the message appears under the name', async () => {
  await page.viewport(1280, 800)
  await mount(async (form) => created(form))
  createButton().element().scrollIntoView({ block: 'center' })
  await waitForBrowserLayout()
  const before = createButton().element().getBoundingClientRect()
  const colour = getComputedStyle(createButton().element()).color
  await createButton().click()
  await expect.element(page.getByText(REQUIRED)).toBeVisible()
  await userEvent.unhover(createButton())
  await waitForBrowserLayout()
  const create = createButton().element().getBoundingClientRect()
  expect(create.top).toBe(before.top)
  expectCentredBeside(nameInput().element(), createButton().element())
  expectReadAndStackedInOrder(
    nameInput().element(),
    page.getByText(REQUIRED).element(),
  )
  expect(
    page.getByText(REQUIRED).element().getBoundingClientRect().right,
  ).toBeLessThanOrEqual(create.left)
  expect(getComputedStyle(createButton().element()).color).toBe(colour)
})

test('on a short phone, a name reached by keyboard right above the bottom tab bar keeps room for its message', async () => {
  await page.viewport(390, 667)
  await mount(async (form) => created(form), undefined, { tabBar: true })
  const bar = page.getByRole('navigation').element().getBoundingClientRect()
  window.scrollBy(
    0,
    nameInput().element().getBoundingClientRect().bottom - bar.top,
  )
  createButton().element().focus({ preventScroll: true })
  await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
  await expect.element(nameInput()).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await expect.element(page.getByText(REQUIRED)).toBeVisible()
  await waitForBrowserLayout()
  expect(
    page.getByText(REQUIRED).element().getBoundingClientRect().bottom,
  ).toBeLessThanOrEqual(bar.top)
})

test('a name the server refuses is marked on the name field, and changing it clears the mark', async () => {
  const posted = await mount(async (form) =>
    data(
      {
        intent: 'create',
        result: report<TKey[]>(parseSubmission(form), {
          error: { fieldErrors: { name: ['team.tokens.nameTooLong'] } },
        }),
      },
      { status: 400 },
    ),
  )
  await nameInput().fill('Deploy')
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(TOO_LONG)
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('intent')).toBe('create')
  expect(posted[0]?.get('name')).toBe('Deploy')

  await userEvent.keyboard('s')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(TOO_LONG)).not.toBeInTheDocument()
})

test('when the connection drops while creating, the name stays, the problem says to check first, and the list is not reloaded', async () => {
  let refreshed = 0
  const posted = await mount(lostConnection, async () => {
    refreshed += 1
  })
  await expect.element(nameInput()).toBeVisible()
  const loadedOnOpen = refreshed
  await nameInput().fill('Deploy')
  await createButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Deploy',
    submit: createButton(),
    message: CREATE_INTERRUPTED,
  })
  expect(posted).toHaveLength(1)
  expect(refreshed).toBe(loadedOnOpen)
})

test('while the token is being created, the button keeps focus and names the wait, and one request goes out', async () => {
  let release: () => void = () => {}
  const posted = await mount(async (form) => {
    await new Promise<void>((resolve) => (release = resolve))
    return created(form)
  })
  await nameInput().fill('Deploy')
  await createButton().click()
  const pending = page.getByRole('button', { name: '発行しています…' })
  await expect.element(pending).toHaveFocus()
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(nameInput()).toHaveAttribute('readonly')
  await userEvent.keyboard('{Enter}')
  pending.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect.poll(() => posted.length).toBe(1)

  release()
  await expect.element(reveal('Deploy')).toBeVisible()
  expect(posted).toHaveLength(1)
})

test('on a phone, focus moves to the new token and brings it into view, with no second notice', async () => {
  await page.viewport(390, 600)
  let holdRefresh = false
  let releaseRefresh: () => void = () => {}
  await mount(
    async (form) => created(form),
    async () => {
      if (holdRefresh)
        await new Promise<void>((resolve) => (releaseRefresh = resolve))
    },
  )
  holdRefresh = true
  await nameInput().fill(' Deploy ')
  createButton().element().scrollIntoView({ block: 'end' })
  await userEvent.keyboard('{Enter}')
  await expect.element(nameInput()).toHaveValue('')
  releaseRefresh()
  await expect.element(reveal('Deploy')).toHaveFocus()
  expect(getComputedStyle(reveal('Deploy').element()).outlineWidth).toBe('0px')
  await expect
    .element(reveal('Deploy'))
    .toHaveAccessibleDescription(
      '今すぐコピーしてください。この画面を閉じると二度と表示できません。',
    )
  const copy = page.getByRole('button', { name: 'コピー' })
  const bounds = copy.element().getBoundingClientRect()
  expect(bounds.top).toBeGreaterThanOrEqual(0)
  expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight)
  await expect.element(nameInput()).toHaveValue('')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(REQUIRED)).not.toBeInTheDocument()
  expect(document.querySelector('[data-settings-status]')).toBeNull()

  await nameInput().fill('Nightly')
  await expect.element(page.getByText('as_browser_test_secret')).toBeVisible()
})

function mountLostFirstAnswer(tokens: ApiTokenListItem[] = []) {
  const made = new Map<string, { id: string; name: string }>()
  const posted = mount(
    async (form) => {
      if (form.get('intent') === 'revoke') {
        tokens.splice(0)
        return data({ ok: true, code: 'revoked', intent: 'revoke' })
      }
      const key = String(form.get('idempotencyKey'))
      const first = made.get(key)
      if (first)
        return data({
          ok: true,
          code: 'already-created',
          intent: 'create',
          ...first,
          result: report(parseSubmission(form)),
        })
      const token = { id: 'token-1', name: String(form.get('name')).trim() }
      made.set(key, token)
      tokens.push({
        ...token,
        createdAt: '2026-12-13T00:00:00Z',
        lastUsedAt: null,
        expiresAt: null,
      })
      return lostConnection()
    },
    undefined,
    { tokens: () => tokens },
  )
  return { tokens, posted }
}

const existingHeading = (name: string) =>
  page.getByRole('heading', { name: `トークンは発行済みです: ${name}` })
const panelRevoke = () =>
  page.getByRole('button', { name: 'このトークンを失効させる', exact: true })
const rowRevoke = (name: string) =>
  page.getByRole('button', { name: `失効 ${name}`, exact: true })

const RESTART = '「Deploy」を失効させました。新しく発行してください。'
const REVOKED = '「Deploy」を失効させました。'

async function expectAnnounced(text: string) {
  const notice = page.getByText(text, { exact: true })
  await expect.element(notice).toBeVisible()
  expect(notice.element().closest('[role="status"]')).not.toBeNull()
}

async function revokeFromPanel(name: string) {
  await panelRevoke().click()
  const confirm = page.getByRole('alertdialog')
  await expect.element(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '失効', exact: true }).click()
  await expect.element(confirm).not.toBeInTheDocument()
  await expect.element(existingHeading(name)).not.toBeInTheDocument()
}

test('a create whose answer was lost says on the retry that the token exists, and revoking it there brings back the name with focus and says to make a new one', async () => {
  const { tokens, posted: whenPosted } = mountLostFirstAnswer()
  const posted = await whenPosted
  await nameInput().fill('Deploy')
  await createButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Deploy',
    submit: createButton(),
    message: CREATE_INTERRUPTED,
  })

  await createButton().click()
  const existing = existingHeading('Deploy')
  await expect.element(existing).toHaveFocus()
  await expect.element(existing).toHaveAccessibleDescription(EXISTING_BODY)
  expect(posted).toHaveLength(2)
  expect(posted[0]?.get('idempotencyKey')).toMatch(UUID)
  expect(posted[1]?.get('idempotencyKey')).toBe(
    posted[0]?.get('idempotencyKey'),
  )
  expect(tokens).toHaveLength(1)
  await expect
    .element(page.getByRole('table').getByText('Deploy', { exact: true }))
    .toBeVisible()
  await expect
    .element(page.getByText(CREATE_INTERRUPTED))
    .not.toBeInTheDocument()
  expect(panelRevoke().elements()).toHaveLength(1)
  expect(rowRevoke('Deploy').elements()).toHaveLength(1)

  await nameInput().clear()
  await revokeFromPanel('Deploy')
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveValue('Deploy')
  await expectAnnounced(RESTART)
  await expect
    .element(page.getByText(REVOKED, { exact: true }))
    .not.toBeInTheDocument()
  await expect.element(rowRevoke('Deploy')).not.toBeInTheDocument()

  await createButton().click()
  await expect
    .poll(() => posted.filter((form) => form.get('intent') === 'create').length)
    .toBe(3)
  const creates = posted.filter((form) => form.get('intent') === 'create')
  expect(creates[2]?.get('name')).toBe('Deploy')
  expect(creates[2]?.get('idempotencyKey')).toMatch(UUID)
  expect(creates[2]?.get('idempotencyKey')).not.toBe(
    creates[0]?.get('idempotencyKey'),
  )
})

test('a retry under a new name keeps what was typed, names the token the first try made, and keeps the new name after revoking it', async () => {
  const { posted: whenPosted } = mountLostFirstAnswer()
  const posted = await whenPosted
  await nameInput().fill('Deploy')
  await createButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Deploy',
    submit: createButton(),
    message: CREATE_INTERRUPTED,
  })

  await nameInput().fill('Deploy v2')
  await createButton().click()
  await expect.element(existingHeading('Deploy')).toHaveFocus()
  expect(posted[1]?.get('name')).toBe('Deploy v2')
  await expect.element(nameInput()).toHaveValue('Deploy v2')

  await revokeFromPanel('Deploy')
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveValue('Deploy v2')
  await expectAnnounced(RESTART)
})

test('revoking a listed token names it, and leaves the name field alone', async () => {
  const { posted } = mountLostFirstAnswer([
    {
      id: 'token-1',
      name: 'Deploy',
      createdAt: '2026-12-13T00:00:00Z',
      lastUsedAt: null,
      expiresAt: null,
    },
  ])
  await posted
  await nameInput().fill('Nightly')

  await rowRevoke('Deploy').click()
  const confirm = page.getByRole('alertdialog')
  await confirm.getByRole('button', { name: '失効', exact: true }).click()
  await expect.element(confirm).not.toBeInTheDocument()
  await expectAnnounced(REVOKED)
  await expect.element(page.getByText(RESTART)).not.toBeInTheDocument()
  await expect.element(nameInput()).toHaveValue('Nightly')
  await expect.element(nameInput()).not.toHaveFocus()
})
