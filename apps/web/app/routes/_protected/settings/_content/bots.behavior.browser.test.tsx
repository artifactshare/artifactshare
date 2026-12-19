import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { LocaleProvider } from '~/hooks/use-t'
import { waitForBrowserLayout } from '~/test/browser-layout'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { bindI18n } from '~/lib/i18n'
import { BotSection } from '../+components/bot-section'
import '~/app.css'
import { action as botAction, clientAction } from './bots'
import { settingsAdminGate } from '../+lib/settings-admin.server'
import { reproHoldAt } from '~/test/repro-hold'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
const services = vi.hoisted(() => ({
  removeBotProjectRole: vi.fn(),
  createWorkspaceBot: vi.fn(),
  stopWorkspaceBot: vi.fn(),
  cancelWorkspaceBot: vi.fn(),
  reissueWorkspaceBotCredential: vi.fn(),
}))
vi.mock('~/modules/membership', () => services)
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/lib/feature-flags.server', () => ({
  isFlagOn: () => true,
}))

const viewer = sessionUser({ id: 'admin', workspaceId: 'workspace' })
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function submitBot({
  request,
  params,
}: Pick<Parameters<typeof botAction>[0], 'request' | 'params'>) {
  // The admin gate admitted this admin; the gate has its own tests.
  const context = routeContext({ user: viewer })
  context.set(settingsAdminGate, 'allowed')
  const run = () =>
    botAction({
      request,
      params,
      context,
      url: new URL(request.url),
      pattern: '/settings/bots',
    })
  return holdAction ? holdAction().then(run) : run()
}

let holdAction: Awaited<ReturnType<typeof reproHoldAt>>
beforeAll(async () => {
  holdAction = await reproHoldAt('route-action')
})

const language = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ja' }))
afterEach(() => vi.restoreAllMocks())

const VIEWER = { id: 'admin1', name: 'Admin', email: 'admin@example.test' }

// Every bot action sits behind the row's one `…` menu, as on the members
// table, so a journey through them opens that menu first.
const rowMenu = (name: string, locale: 'en' | 'ja' = 'en') =>
  page.getByRole('button', {
    name: bindI18n(locale).t('team.bots.menu', { name }),
    exact: true,
  })
const chooseAction = async (
  name: string,
  item: string,
  locale: 'en' | 'ja' = 'en',
) => {
  await rowMenu(name, locale).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

const bot = {
  id: 'reports',
  name: 'Reporting bot',
  email: 'reports@bots.artifactshare.invalid',
  botStoppedAt: null,
  credentialLive: true,
  lastUsedAt: null,
  autoStopAt: null,
  cancelable: false,
  projectRoles: [
    { id: 'a', name: 'Reports', role: 'contributor' as const, archived: false },
    { id: 'b', name: 'Management', role: 'viewer' as const, archived: false },
  ],
  ownership: { state: 'owned' as const, owner: VIEWER },
  viewerCanControl: true,
}

test('lists every project with its role and removes the bot from one of them', async () => {
  await page.viewport(390, 400)
  const saved: unknown[] = []
  let release: (() => void) | undefined
  services.removeBotProjectRole.mockImplementation((_db, _user, input) => {
    saved.push({ intent: 'remove-project', ...input })
    if (saved.length === 1) return { kind: 'not-found' }
    return new Promise((resolve) => {
      release = () => resolve({ kind: 'ok' })
    })
  })
  const router = createMemoryRouter(
    [
      {
        path: '/settings/bots',
        element: (
          <BotSection
            bots={[
              {
                ...bot,
                projectRoles: [
                  ...bot.projectRoles,
                  {
                    id: 'c',
                    name: 'Archived',
                    role: 'contributor' as const,
                    archived: true,
                  },
                ],
              },
            ]}
            canCreate={false}
            currentUser={VIEWER}
          />
        ),
        action: submitBot,
      },
    ],
    { initialEntries: ['/settings/bots'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale={language.locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const tableContainer = container.querySelector<HTMLElement>(
      '[data-slot="table-container"]',
    )!
    expect(tableContainer.scrollWidth).toBeLessThanOrEqual(
      tableContainer.clientWidth,
    )
    await expect
      .element(page.getByText('Projects:', { exact: true }))
      .toBeVisible()
    const rows = page.getByTestId('bot-project')
    await expect
      .element(rows.nth(0))
      .toHaveTextContent('ReportsCan postRemove from project')
    await expect
      .element(rows.nth(1))
      .toHaveTextContent('ManagementView onlyRemove from project')
    await expect
      .element(rows.nth(2))
      .toHaveTextContent('ArchivedCan post \u00b7 ArchivedRemove from project')
    expect(rows.nth(2).element().getAttribute('data-archived')).toBe('true')
    const remove = page.getByRole('button', {
      name: 'Remove Reporting bot from Management',
      exact: true,
    })
    const bounds = remove.element().getBoundingClientRect()
    expect(bounds.left).toBeGreaterThanOrEqual(0)
    expect(bounds.right).toBeLessThanOrEqual(390)
    await remove.click()
    const dialog = page.getByRole('alertdialog')
    await expect.element(dialog).toBeVisible()
    await expect
      .element(
        dialog.getByText('Remove Reporting bot from Management?', {
          exact: true,
        }),
      )
      .toBeVisible()
    const confirm = dialog.getByRole('button', {
      name: 'Remove from project',
      exact: true,
    })
    expect(confirm.element().className).toContain('bg-destructive')
    await confirm.click()
    await expect.element(dialog.getByRole('alert')).toBeVisible()
    await confirm.click()
    await expect
      .element(dialog.getByRole('button', { name: 'Removing…', exact: true }))
      .toBeDisabled()
    await act(async () => release!())
    await expect.element(dialog).not.toBeInTheDocument()
    await expect
      .element(page.getByRole('status'))
      .toHaveTextContent('Removed Reporting bot from Management.')
    expect(document.activeElement?.id).toBe('bot-row-reports')
    expect(saved).toEqual(
      [1, 2].map(() => ({
        intent: 'remove-project',
        botUserId: 'reports',
        projectId: 'b',
      })),
    )
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
    await page.viewport(1280, 800)
  }
})

test('creation picks one project and recovers from candidate failure and empty candidates', async () => {
  const candidate = {
    id: 'b',
    name: 'Management',
    baseVisibility: 'private',
    updatedAt: '2026-01-01',
  }
  vi.spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(
      Response.json({ projects: [], preferredProject: null, nextCursor: null }),
    )
    .mockResolvedValue(
      Response.json({
        projects: [candidate],
        preferredProject: candidate,
        nextCursor: null,
      }),
    )
  await page.viewport(390, 400)
  const saved: unknown[] = []
  services.createWorkspaceBot.mockImplementation((_db, _user, input) => {
    saved.push({ intent: 'create', ...input })
    return {
      kind: 'ok',
      token: 'synthetic-test-token',
      email: bot.email,
      botUserId: bot.id,
    }
  })
  const router = createMemoryRouter(
    [
      {
        path: '/settings/bots',
        element: <BotSection bots={[]} canCreate currentUser={VIEWER} />,
        action: submitBot,
      },
    ],
    { initialEntries: ['/settings/bots'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale={language.locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    await page
      .getByRole('button', { name: 'Create a bot', exact: true })
      .click()
    const dialog = page.getByRole('dialog')
    await expect.element(dialog).toBeVisible()
    expect(dialog.element().getBoundingClientRect().height).toBeLessThanOrEqual(
      400,
    )
    expect(container.scrollWidth).toBeLessThanOrEqual(390)
    await expect.element(dialog.getByRole('alert')).toBeVisible()
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect
      .element(dialog.getByText('No projects yet', { exact: true }))
      .toBeVisible()
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect
      .element(
        dialog.getByRole('group', { name: 'First project', exact: true }),
      )
      .toBeVisible()
    for (const width of [390, 1280]) {
      await page.viewport(width, 800)
      const element = dialog.element() as HTMLElement
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth)
      const hint = dialog
        .getByText(
          "The bot joins the project you choose below as Can post. Add it to more projects from each project's members.",
          { exact: true },
        )
        .element()
      expect(getComputedStyle(hint).whiteSpace).toBe('normal')
      expect(hint.scrollWidth).toBeLessThanOrEqual(hint.clientWidth)
    }
    await dialog.getByRole('button', { name: /^Management/ }).click()
    await dialog
      .getByRole('textbox', { name: 'Bot name', exact: true })
      .fill('Reports')
    await dialog
      .getByRole('button', { name: 'Create bot', exact: true })
      .click()
    await vi.waitFor(() =>
      expect(saved).toEqual([
        {
          intent: 'create',
          name: 'Reports',
          projectId: 'b',
          idempotencyKey: expect.stringMatching(UUID),
          businessBotLimit: true,
        },
      ]),
    )
    await expect
      .element(page.getByText('synthetic-test-token', { exact: true }))
      .toBeVisible()
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
    await page.viewport(1280, 800)
  }
})

// Browser witness: Radix automatic dismissal and alert geometry cannot be
// established by a service or static-markup test.
test.each([
  ['stop', 'Stop bot', 'Stop bot', 'en'],
  ['stop', 'bot を停止', 'bot を停止', 'ja'],
  ['cancel', 'Cancel creation', 'Cancel creation', 'en'],
  ['cancel', '作成を取り消す', '作成を取り消す', 'ja'],
  ['reissue', 'Reissue token', 'Reissue', 'en'],
] as const)(
  '%s keeps pending and failed confirmation visible on mobile, then retries',
  async (intent, triggerLabel, actionLabel, locale) => {
    language.locale = locale
    await page.viewport(390, 844)
    let finished = false
    const submissions: ((result: { kind: string; token?: string }) => void)[] =
      []
    const service = {
      stop: services.stopWorkspaceBot,
      cancel: services.cancelWorkspaceBot,
      reissue: services.reissueWorkspaceBotCredential,
    }[intent]
    service.mockImplementation((_db, _user, id) => {
      expect(id).toBe(bot.id)
      return new Promise((resolve) => submissions.push(resolve))
    })
    const router = createMemoryRouter(
      [
        {
          path: '/settings/bots',
          loader: () => ({
            bots: [
              ...(finished && intent === 'cancel'
                ? []
                : [
                    {
                      ...bot,
                      botStoppedAt:
                        finished && intent === 'stop' ? '2026-01-01' : null,
                      cancelable: true,
                    },
                  ]),
              { ...bot, id: 'other', name: 'Other bot', cancelable: true },
            ],
          }),
          Component: () => (
            <BotSection
              bots={useLoaderData().bots}
              canCreate={false}
              currentUser={VIEWER}
            />
          ),
          action: submitBot,
        },
      ],
      { initialEntries: ['/settings/bots'] },
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <LocaleProvider locale={language.locale}>
            <RouterProvider router={router} />
          </LocaleProvider>,
        ),
      )
      const trigger = rowMenu('Reporting bot', locale)
      const status = container.querySelector(
        '[data-bot-result], [role="status"]',
      )!
      expect(status.textContent).toBe('')
      const observations: {
        text: string | null
        hidden: boolean
        dialog: boolean
      }[] = []
      const observer = new MutationObserver(() =>
        observations.push({
          text: status.textContent,
          hidden: Boolean(status.closest('[aria-hidden="true"],[inert]')),
          dialog: Boolean(document.querySelector('[role="alertdialog"]')),
        }),
      )
      observer.observe(status, {
        subtree: true,
        characterData: true,
        childList: true,
      })
      const dialog = page.getByRole('alertdialog')
      await chooseAction('Reporting bot', triggerLabel, locale)
      await expect.element(dialog).toBeVisible()
      await vi.waitFor(() =>
        expect(dialog.element().contains(document.activeElement)).toBe(true),
      )
      await userEvent.keyboard('{Escape}')
      await expect.element(dialog).not.toBeInTheDocument()
      await expect.element(trigger).toHaveFocus()
      await chooseAction('Reporting bot', triggerLabel, locale)
      await expect.element(dialog).toBeVisible()
      const confirm = dialog.getByRole('button', {
        name: actionLabel,
        exact: true,
      })
      if (intent !== 'reissue')
        expect(confirm.element().className).toContain('bg-destructive')
      if (intent === 'cancel')
        await expect
          .element(
            dialog.getByRole('button', {
              name: bindI18n(locale).t('team.bots.keep'),
              exact: true,
            }),
          )
          .toBeVisible()
      await confirm.click()
      const busyAction = dialog.getByRole('button', {
        name: bindI18n(locale).t(`team.bots.${intent}Confirm.pending`),
        exact: true,
      })
      await expect.element(busyAction).toBeDisabled()
      await expect.element(busyAction).toHaveAttribute('aria-busy', 'true')
      // Capture readiness must identify the action, not both disabled buttons.
      expect(
        dialog
          .element()
          .querySelectorAll('[data-slot="alert-dialog-action"]:disabled'),
      ).toHaveLength(1)
      await expect.element(dialog).toBeVisible()
      await vi.waitFor(() => expect(submissions).toHaveLength(1))
      const disabledConfirm = busyAction.element()
      if (!(disabledConfirm instanceof HTMLButtonElement))
        throw new Error('Expected confirmation button')
      disabledConfirm.click()
      expect(submissions).toHaveLength(1)
      expect(status.textContent).toBe('')
      const scroll = window.scrollY
      await act(async () => submissions[0]!({ kind: 'forbidden' }))
      const alert = dialog.getByRole('alert')
      await expect.element(alert).toBeVisible()
      await waitForBrowserLayout()
      const bounds = alert.element().getBoundingClientRect()
      expect(bounds.top).toBeGreaterThanOrEqual(0)
      expect(bounds.bottom).toBeLessThanOrEqual(844)
      expect(bounds.left).toBeGreaterThanOrEqual(0)
      expect(bounds.right).toBeLessThanOrEqual(390)
      expect(window.scrollY).toBe(scroll)
      await confirm.click()
      await expect.element(busyAction).toBeDisabled()
      // Capture readiness must identify the action, not both disabled buttons.
      expect(
        dialog
          .element()
          .querySelectorAll('[data-slot="alert-dialog-action"]:disabled'),
      ).toHaveLength(1)
      await expect.element(dialog.getByRole('alert')).not.toBeInTheDocument()
      await vi.waitFor(() => expect(submissions).toHaveLength(2))
      finished = true
      await act(async () =>
        submissions[1]!({
          kind: 'ok',
          ...(intent === 'reissue'
            ? { token: 'synthetic-reissued-token' }
            : {}),
        }),
      )
      await expect.element(dialog).not.toBeInTheDocument()
      if (intent !== 'reissue') {
        const text =
          locale === 'ja'
            ? intent === 'stop'
              ? '「Reporting bot」を停止しました。'
              : '「Reporting bot」の作成を取り消しました。'
            : intent === 'stop'
              ? 'Stopped Reporting bot.'
              : 'Canceled creation of Reporting bot.'
        await expect.element(page.getByRole('status')).toHaveTextContent(text)
        expect(status.isConnected).toBe(true)
        expect(observations).toEqual([{ text, hidden: false, dialog: false }])
        expect(document.activeElement?.id).toBe(
          intent === 'stop' ? 'bot-row-reports' : 'bots-heading',
        )
      }
      if (intent === 'stop') {
        await chooseAction(
          'Other bot',
          bindI18n(locale).t('team.bots.reissue'),
          locale,
        )
        await expect.element(dialog).toBeVisible()
        expect(status.textContent).toBe('')
        await userEvent.keyboard('{Escape}')
        await expect.element(dialog).not.toBeInTheDocument()
      }
      if (intent === 'reissue') {
        await expect
          .element(page.getByTestId('bot-token'))
          .toHaveTextContent('synthetic-reissued-token')
        expect(
          document.querySelectorAll('[data-testid="bot-token"]'),
        ).toHaveLength(1)
        const command = page
          .getByRole('dialog')
          .element()
          .querySelector('p code')
        expect(command).not.toBeNull()
        expect(command?.textContent).toBe(
          `printf '%s' "$TOKEN" | npx --yes @artifactshare/cli profiles import-token --profile bot`,
        )
        if (!command) throw new Error('Missing token import command')
        expect(getComputedStyle(command).whiteSpace).toBe('normal')
        expect(command.scrollWidth).toBeLessThanOrEqual(command.clientWidth)
        for (const paragraph of page
          .getByRole('dialog')
          .element()
          .querySelectorAll('p')) {
          expect(getComputedStyle(paragraph).textOverflow).not.toBe('ellipsis')
        }
        const tokenDialog = page.getByRole('dialog')
        const token = page.getByTestId('bot-token')
        const panel = tokenDialog.element()
        const close = tokenDialog.getByRole('button', {
          name: 'Close',
          exact: true,
        })
        const checkbox = tokenDialog.getByRole('checkbox')
        await waitForBrowserLayout()
        await Promise.all(
          panel.getAnimations().map((animation) => animation.finished),
        )
        expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(0)
        expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(844)
        await page.viewport(844, 390)
        await waitForBrowserLayout()
        await vi.waitFor(() => {
          const rect = panel.getBoundingClientRect()
          expect(rect.top).toBeGreaterThanOrEqual(0)
          expect(rect.bottom).toBeLessThanOrEqual(390)
        })
        const panelBounds = panel.getBoundingClientRect()
        expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight)
        for (const text of [
          'Bot token',
          bindI18n('en').t('team.bots.token.body'),
        ]) {
          const rect = tokenDialog
            .getByText(text, { exact: true })
            .element()
            .getBoundingClientRect()
          expect(rect.top).toBeGreaterThanOrEqual(panelBounds.top)
          expect(rect.bottom).toBeLessThanOrEqual(panelBounds.bottom)
        }
        expect(panel.querySelector('[data-slot="dialog-close"]')).toBeNull()
        await expect.element(close).toBeDisabled()
        await userEvent.keyboard('{Escape}')
        await waitForBrowserLayout()
        await expect.element(token).toBeVisible()
        await expect.element(tokenDialog).toBeVisible()
        const overlay = document.querySelector('[data-slot="dialog-overlay"]')!
        await userEvent.click(overlay, { position: { x: 5, y: 5 } })
        await waitForBrowserLayout()
        await expect.element(token).toBeVisible()
        await expect.element(tokenDialog).toBeVisible()
        panel.scrollTop = panel.scrollHeight
        await waitForBrowserLayout()
        for (const element of [command, checkbox.element(), close.element()]) {
          const rect = element.getBoundingClientRect()
          expect(rect.top).toBeGreaterThanOrEqual(panelBounds.top)
          expect(rect.bottom).toBeLessThanOrEqual(panelBounds.bottom)
        }
        expect(observations).toEqual([])
        await checkbox.click()
        const footerClose = page.elementLocator(
          panel.querySelector('[data-slot="dialog-footer"] button')!,
        )
        await expect.element(footerClose).toBeEnabled()
        await footerClose.click()
        await expect.element(tokenDialog).not.toBeInTheDocument()
        await expect.element(token).not.toBeInTheDocument()
        await vi.waitFor(() =>
          expect(observations).toEqual([
            {
              text: bindI18n(locale).t('team.status.ok'),
              hidden: false,
              dialog: false,
            },
          ]),
        )
        expect(document.activeElement?.id).toBe('bot-menu-reports')
      }
      observer.disconnect()
      await chooseAction('Other bot', triggerLabel, locale)
      await expect.element(page.getByRole('alertdialog')).toBeVisible()
      await expect
        .element(page.getByRole('alertdialog').getByRole('alert'))
        .not.toBeInTheDocument()
    } finally {
      await act(async () => root.unmount())
      router.dispose()
      container.remove()
      language.locale = 'en'
      await page.viewport(1280, 800)
    }
  },
)

const reportsProject = {
  id: 'reports',
  name: 'Reports',
  baseVisibility: 'private',
  updatedAt: '2026-01-01',
}

async function renderCreate({
  locale = 'en',
  preferred = true,
  serverAction = submitBot,
}: {
  locale?: 'en' | 'ja'
  preferred?: boolean
  serverAction?: typeof submitBot
} = {}) {
  language.locale = locale
  services.createWorkspaceBot.mockClear()
  const projects = preferred
    ? [reportsProject]
    : [reportsProject, { ...reportsProject, id: 'other', name: 'Other' }]
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      projects,
      preferredProject: preferred ? reportsProject : null,
      nextCursor: null,
    }),
  )
  const router = createMemoryRouter(
    [
      {
        path: '/settings/bots',
        element: <BotSection bots={[]} canCreate currentUser={VIEWER} />,
        action: throughClientAction(clientAction, serverAction),
      },
    ],
    { initialEntries: ['/settings/bots'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      <LocaleProvider locale={locale}>
        <RouterProvider router={router} />
      </LocaleProvider>,
    ),
  )
  const { t } = bindI18n(locale)
  const opener = page.getByRole('button', {
    name: t('team.bots.add'),
    exact: true,
  })
  const dialog = page.getByRole('dialog', { name: t('team.bots.add.title') })
  const name = dialog.getByRole('textbox', {
    name: t('team.bots.add.nameLabel'),
  })
  const submit = dialog.getByRole('button', {
    name: t('team.bots.add.submit'),
    exact: true,
  })
  const open = async () => {
    await opener.click()
    await expect.element(name).toBeVisible()
    if (preferred)
      await expect
        .element(dialog.getByRole('button', { name: /Reports/ }))
        .toHaveAttribute('aria-pressed', 'true')
  }
  return {
    t,
    container,
    opener,
    dialog,
    name,
    submit,
    open,
    cleanup: async () => {
      await act(async () => root.unmount())
      router.dispose()
      container.remove()
      language.locale = 'en'
    },
  }
}

test.each(['en', 'ja'] as const)(
  'a blank name is caught in the dialog: no request, focus on the name, and the message in the reader language (%s)',
  async (locale) => {
    const view = await renderCreate({ locale })
    try {
      const { t, dialog, name, submit } = view
      await view.open()
      const required = `${t('team.bots.add.nameRequired')} ${t('team.bots.add.nameHint')}`
      await submit.click()
      await expect.element(name).toHaveFocus()
      await expect.element(name).toHaveAttribute('aria-invalid', 'true')
      await expect.element(name).toHaveAccessibleDescription(required)

      await name.fill('   ')
      await submit.click()
      await expect.element(name).toHaveFocus()
      await expect.element(name).toHaveAccessibleDescription(required)
      expect(dialog.element().querySelectorAll('[role="alert"]')).toHaveLength(
        0,
      )
      expect(services.createWorkspaceBot).not.toHaveBeenCalled()

      await name.fill('Weekly reports')
      await expect.element(name).not.toHaveAttribute('aria-invalid')
      await expect
        .element(name)
        .toHaveAccessibleDescription(t('team.bots.add.nameHint'))
    } finally {
      await view.cleanup()
    }
  },
)

test('Enter sends the name, and a name an active bot already uses is marked on the name until it changes', async () => {
  services.createWorkspaceBot.mockResolvedValue({ kind: 'bot-name-taken' })
  const view = await renderCreate()
  try {
    const { t, dialog, name } = view
    await view.open()
    await name.fill('Reports')
    await userEvent.keyboard('{Enter}')
    await expect.element(name).toHaveFocus()
    await expect.element(name).toHaveAttribute('aria-invalid', 'true')
    await expect
      .element(name)
      .toHaveAccessibleDescription(
        `${t('team.bots.error.bot-name-taken')} ${t('team.bots.add.nameHint')}`,
      )
    expect(dialog.element().querySelectorAll('[role="alert"]')).toHaveLength(0)
    expect(services.createWorkspaceBot).toHaveBeenCalledTimes(1)
    expect(services.createWorkspaceBot).toHaveBeenLastCalledWith(
      {},
      { id: viewer.id, workspaceId: viewer.workspaceId },
      {
        name: 'Reports',
        projectId: 'reports',
        idempotencyKey: expect.stringMatching(UUID),
        businessBotLimit: true,
      },
    )

    await userEvent.keyboard(' 2')
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    await expect
      .element(dialog.getByText(t('team.bots.error.bot-name-taken')))
      .not.toBeInTheDocument()
  } finally {
    await view.cleanup()
  }
})

test('when the connection drops while creating, the dialog keeps the name and project and says the bot may exist', async () => {
  const view = await renderCreate({ serverAction: lostConnection })
  try {
    const { t, dialog, name, submit } = view
    await view.open()
    await name.fill('Weekly reports')
    await submit.click()
    await expectKeptWithProblem({
      field: name,
      value: 'Weekly reports',
      submit,
      message: t('settings.createInterrupted'),
    })
    await expect.element(dialog).toBeVisible()
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    await expect
      .element(dialog.getByRole('button', { name: /Reports/ }))
      .toHaveAttribute('aria-pressed', 'true')
  } finally {
    await view.cleanup()
  }
})

test.each(['en', 'ja'] as const)(
  'a create whose answer was lost says on the retry that the bot exists, shows no token, and reissues one (%s)',
  async (locale) => {
    const made = new Set<string>()
    services.createWorkspaceBot.mockImplementation(
      async (_db, _actor, input: { idempotencyKey?: string }) => {
        const key = String(input.idempotencyKey)
        if (made.has(key))
          return {
            kind: 'already-created',
            botUserId: bot.id,
            name: 'Weekly reports',
            email: bot.email,
            projects: [
              { name: 'Launch notes', role: 'viewer' },
              { name: 'Reports', role: 'contributor' },
            ],
          }
        made.add(key)
        return {
          kind: 'ok',
          token: 'synthetic-lost-token',
          email: bot.email,
          botUserId: bot.id,
        }
      },
    )
    services.reissueWorkspaceBotCredential.mockResolvedValue({
      kind: 'ok',
      token: 'synthetic-reissued-token',
    })
    let answered = 0
    const view = await renderCreate({
      locale,
      serverAction: async (args) => {
        const answer = await submitBot(args)
        answered += 1
        return answered === 1 ? lostConnection() : answer
      },
    })
    try {
      const { t, name, submit } = view
      await view.open()
      await name.fill('Weekly reports')
      await submit.click()
      await expectKeptWithProblem({
        field: name,
        value: 'Weekly reports',
        submit,
        message: t('settings.createInterrupted'),
      })

      await submit.click()
      const existing = page.getByRole('dialog', {
        name: t('team.bots.add.existing.title', { name: 'Weekly reports' }),
      })
      await expect.element(existing).toBeVisible()
      const where = (project: string, role: 'viewer' | 'contributor') =>
        t('team.bots.add.existing.project', {
          project,
          role: t(`projectShareDefaults.role.${role}`),
        })
      await expect.element(existing).toHaveAccessibleDescription(
        t('team.bots.add.existing.bodyIn', {
          projects: new Intl.ListFormat(locale).format([
            where('Launch notes', 'viewer'),
            where('Reports', 'contributor'),
          ]),
        }),
      )
      await expect.element(view.dialog).not.toBeInTheDocument()
      expect(document.body.textContent).not.toContain('synthetic-lost-token')
      const keys = services.createWorkspaceBot.mock.calls.map(
        ([, , input]) => (input as { idempotencyKey?: string }).idempotencyKey,
      )
      expect(keys).toHaveLength(2)
      expect(keys[0]).toMatch(UUID)
      expect(keys[1]).toBe(keys[0])

      await existing
        .getByRole('button', { name: t('team.bots.reissue'), exact: true })
        .click()
      const confirm = page.getByRole('alertdialog')
      await expect.element(confirm).toBeVisible()
      await expect.element(existing).not.toBeInTheDocument()
      await confirm
        .getByRole('button', {
          name: t('team.bots.reissueConfirm.action'),
          exact: true,
        })
        .click()
      await expect
        .element(page.getByTestId('bot-token'))
        .toHaveTextContent('synthetic-reissued-token')
      expect(services.reissueWorkspaceBotCredential).toHaveBeenCalledWith(
        {},
        { id: viewer.id, workspaceId: viewer.workspaceId },
        bot.id,
      )
    } finally {
      await view.cleanup()
    }
  },
)

test('closing the note that the bot exists returns focus to the opener', async () => {
  services.createWorkspaceBot.mockResolvedValue({
    kind: 'already-created',
    botUserId: bot.id,
    name: 'Weekly reports',
    email: bot.email,
    projects: [],
  })
  const view = await renderCreate()
  try {
    const { t, name, submit, opener } = view
    await view.open()
    await name.fill('Weekly reports')
    await submit.click()
    const existing = page.getByRole('dialog', {
      name: t('team.bots.add.existing.title', { name: 'Weekly reports' }),
    })
    await expect.element(existing).toBeVisible()
    await expect
      .element(existing)
      .toHaveAccessibleDescription(t('team.bots.add.existing.body'))
    await existing
      .getByRole('button', { name: t('common.close'), exact: true })
      .first()
      .click()
    await expect.element(existing).not.toBeInTheDocument()
    await expect.element(opener).toHaveFocus()
  } finally {
    await view.cleanup()
  }
})

test('while the bot is being created the dialog holds, then the token shows once and focus returns to the opener', async () => {
  let release: () => void = () => {}
  services.createWorkspaceBot.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            kind: 'ok',
            token: 'synthetic-test-token',
            email: bot.email,
            botUserId: bot.id,
          })
      }),
  )
  const view = await renderCreate()
  try {
    const { t, container, dialog, name, opener } = view
    await view.open()
    await name.fill('  Reports ')
    await view.submit.click()
    const pending = dialog.getByRole('button', {
      name: t('team.bots.add.creating'),
      exact: true,
    })
    await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
    await expect.element(pending).toHaveFocus()
    expect(pending.element().closest('form')?.getAttribute('aria-busy')).toBe(
      'true',
    )
    await expect.element(name).toHaveAttribute('readonly')
    const cancel = dialog.getByRole('button', {
      name: t('confirm.cancel'),
      exact: true,
    })
    await expect.element(cancel).toHaveAttribute('aria-disabled', 'true')
    await expect
      .element(dialog.getByRole('button', { name: 'Close', exact: true }))
      .toHaveAttribute('aria-disabled', 'true')

    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Escape}')
    cancel.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect.element(dialog).toBeVisible()
    expect(services.createWorkspaceBot).toHaveBeenCalledTimes(1)

    release()
    const tokenDialog = page.getByRole('dialog', {
      name: t('team.bots.token.title'),
    })
    await expect
      .element(tokenDialog.getByText('synthetic-test-token', { exact: true }))
      .toBeVisible()
    await expect.element(dialog).not.toBeInTheDocument()
    expect(services.createWorkspaceBot).toHaveBeenCalledTimes(1)
    await tokenDialog
      .getByRole('checkbox', { name: t('team.bots.token.confirm') })
      .click()
    await tokenDialog
      .getByRole('button', { name: t('team.bots.token.close') })
      .first()
      .click()
    await expect.element(tokenDialog).not.toBeInTheDocument()
    await expect.element(opener).toHaveFocus()
    const created = t('team.bots.add.success', { name: 'Reports' })
    await expect.element(page.getByText(created, { exact: true })).toBeVisible()
    expect(
      container.querySelector('[data-bot-result="create"]')?.textContent,
    ).toBe(created)
  } finally {
    await view.cleanup()
  }
})

test('two clicks on Create bot in the same moment create one bot and show its token', async () => {
  const held: Array<() => void> = []
  const release = () => held.forEach((resolve) => resolve())
  services.createWorkspaceBot.mockImplementation(
    () =>
      new Promise((resolve) => {
        held.push(() =>
          resolve({
            kind: 'ok',
            token: 'synthetic-test-token',
            email: bot.email,
            botUserId: bot.id,
          }),
        )
      }),
  )
  const view = await renderCreate()
  try {
    const { t, dialog, name, submit } = view
    await view.open()
    await name.fill('Reports')
    const button = submit.element()
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect
      .element(
        dialog.getByRole('button', {
          name: t('team.bots.add.creating'),
          exact: true,
        }),
      )
      .toHaveAttribute('aria-disabled', 'true')
    await vi.waitFor(() =>
      expect(services.createWorkspaceBot).toHaveBeenCalled(),
    )
    release()
    await expect
      .element(
        page
          .getByRole('dialog', { name: t('team.bots.token.title') })
          .getByText('synthetic-test-token', { exact: true }),
      )
      .toBeVisible()
    expect(services.createWorkspaceBot).toHaveBeenCalledTimes(1)
  } finally {
    await view.cleanup()
  }
})

test('while the bot is being created, the projects read as unavailable, keep keyboard focus, and the chosen one stays', async () => {
  const held: Array<() => void> = []
  services.createWorkspaceBot.mockImplementation(
    () =>
      new Promise((resolve) => {
        held.push(() =>
          resolve({
            kind: 'ok',
            token: 'synthetic-test-token',
            email: bot.email,
            botUserId: bot.id,
          }),
        )
      }),
  )
  const view = await renderCreate({ preferred: false })
  try {
    const { t, dialog, name, submit } = view
    await view.open()
    const reports = dialog.getByRole('button', { name: /Reports/ })
    const other = dialog.getByRole('button', { name: /Other/ })
    await other.click()
    await name.fill('Reports')
    await submit.click()
    await expect
      .element(
        dialog.getByRole('button', {
          name: t('team.bots.add.creating'),
          exact: true,
        }),
      )
      .toHaveAttribute('aria-disabled', 'true')
    await expect.element(reports).toHaveAttribute('aria-disabled', 'true')
    await expect.element(other).toHaveAttribute('aria-disabled', 'true')

    other.element().focus()
    await userEvent.keyboard('{ArrowUp}')
    await expect.element(reports).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect.element(reports).toHaveAttribute('aria-pressed', 'false')
    await expect.element(other).toHaveAttribute('aria-pressed', 'true')

    held.forEach((resolve) => resolve())
    await expect
      .element(
        page
          .getByRole('dialog', { name: t('team.bots.token.title') })
          .getByText('synthetic-test-token', { exact: true }),
      )
      .toBeVisible()
    expect(services.createWorkspaceBot).toHaveBeenLastCalledWith(
      {},
      { id: viewer.id, workspaceId: viewer.workspaceId },
      {
        name: 'Reports',
        projectId: 'other',
        idempotencyKey: expect.stringMatching(UUID),
        businessBotLimit: true,
      },
    )
  } finally {
    await view.cleanup()
  }
})

test('closing returns focus to the opener, and opening again shows a clean form', async () => {
  services.createWorkspaceBot.mockResolvedValue({ kind: 'bot-limit-reached' })
  const view = await renderCreate()
  try {
    const { t, dialog, name, opener, submit } = view
    await view.open()
    await name.fill('Reports')
    await submit.click()
    const refusal = dialog.getByRole('alert')
    await expect
      .element(refusal)
      .toHaveTextContent(t('team.bots.error.bot-limit-reached'))
    await expect.element(submit).toHaveFocus()
    await name.fill('Reports 2')
    await expect.element(refusal).not.toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await expect.element(dialog).not.toBeInTheDocument()
    await expect.element(opener).toHaveFocus()

    await view.open()
    await expect.element(name).toHaveValue('')
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    expect(dialog.element().querySelectorAll('[role="alert"]')).toHaveLength(0)

    await dialog
      .getByRole('button', { name: t('confirm.cancel'), exact: true })
      .click()
    await expect.element(dialog).not.toBeInTheDocument()
    await expect.element(opener).toHaveFocus()
  } finally {
    await view.cleanup()
  }
})

test('with no project chosen, or one the server refuses, the project picker carries the error and takes focus', async () => {
  services.createWorkspaceBot.mockResolvedValue({
    kind: 'bot-destination-invalid',
  })
  const view = await renderCreate({ preferred: false })
  try {
    const { t, dialog, name, submit } = view
    await view.open()
    const picker = dialog.getByRole('group', {
      name: t('team.bots.add.projectLabel'),
    })
    await expect.element(picker).toBeVisible()
    await name.fill('Reports')
    await submit.click()
    await vi.waitFor(() =>
      expect(picker.element().contains(document.activeElement)).toBe(true),
    )
    await expect
      .element(picker)
      .toHaveAccessibleDescription(t('team.bots.add.projectRequired'))
    expect(services.createWorkspaceBot).not.toHaveBeenCalled()

    await picker.getByRole('button', { name: /Other/ }).click()
    await expect.element(picker).not.toHaveAccessibleDescription()
    await submit.click()
    await expect
      .element(picker)
      .toHaveAccessibleDescription(t('team.bots.error.bot-destination-invalid'))
    await vi.waitFor(() =>
      expect(picker.element().contains(document.activeElement)).toBe(true),
    )
    expect(services.createWorkspaceBot).toHaveBeenLastCalledWith(
      {},
      { id: viewer.id, workspaceId: viewer.workspaceId },
      {
        name: 'Reports',
        projectId: 'other',
        idempotencyKey: expect.stringMatching(UUID),
        businessBotLimit: true,
      },
    )
  } finally {
    await view.cleanup()
  }
})

test('stop returns focus to the Bots heading when revalidation removes the row', async () => {
  let bots = [bot]
  services.stopWorkspaceBot.mockImplementation(() => {
    bots = []
    return { kind: 'ok' }
  })
  const router = createMemoryRouter(
    [
      {
        path: '/settings/bots',
        loader: () => bots,
        Component: () => (
          <BotSection
            bots={useLoaderData<typeof bots>()}
            canCreate={false}
            currentUser={VIEWER}
          />
        ),
        action: submitBot,
      },
    ],
    { initialEntries: ['/settings/bots'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale={language.locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    await chooseAction('Reporting bot', 'Stop bot')
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Stop bot', exact: true })
      .click()
    await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument()
    await expect.element(page.getByTestId('bot-row')).not.toBeInTheDocument()
    await expect
      .element(page.getByRole('heading', { name: 'Bots', exact: true }))
      .toHaveFocus()
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
