import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { projectBotCreateFormSchema } from '~/lib/bot-form'
import { isFormSubmission } from '~/lib/form'
import { bindI18n } from '~/lib/i18n'
import type { Locale } from '~/i18n/messages'
import type { ProjectShareDefault } from '~/modules/organize'
import type { createWorkspaceBot, WorkspaceBotRow } from '~/modules/membership'
import {
  ProjectMembersDialog,
  type ProjectBots,
} from './+components/project-members-dialog'
import { submitBotCreate } from './+lib/bot-create.server'
import { clientAction } from './projects.$id.bots'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import '~/app.css'

const BOT_EMAIL = 'bot-fcl9n2qj@bots.artifactshare.invalid'
const BOT_NAME = 'Release notes'
const BOT_USER = {
  id: 'bot-1',
  name: BOT_NAME,
  image: null,
  kind: 'bot' as const,
}
const OWNER = { id: 'u-owner', name: 'Ren', email: 'ren@example.com' }

const BOT_GRANT: ProjectShareDefault = {
  id: 'd1',
  email: BOT_EMAIL,
  createdAt: '2026-12-01T00:00:00.000Z',
  role: 'contributor',
  invited: false,
  isExternal: false,
  outside: false,
  user: BOT_USER,
}

const SECOND_BOT_GRANT: ProjectShareDefault = {
  ...BOT_GRANT,
  id: 'd3',
  email: 'bot-7k2m4xqd@bots.artifactshare.invalid',
  user: { ...BOT_USER, id: 'bot-2', name: 'Changelog' },
}

const PERSON_GRANT: ProjectShareDefault = {
  id: 'd2',
  email: 'teammate@example.com',
  createdAt: '2026-12-01T00:00:00.000Z',
  role: 'manager',
  invited: false,
  isExternal: false,
  outside: false,
  user: { id: 'u-mate', name: 'Teammate', image: null, kind: 'human' },
}

function botRowData(overrides: Partial<WorkspaceBotRow> = {}): WorkspaceBotRow {
  return {
    id: 'bot-1',
    name: BOT_NAME,
    email: BOT_EMAIL,
    botStoppedAt: null,
    credentialLive: true,
    lastUsedAt: '2026-12-05T00:00:00.000Z',
    autoStopAt: null,
    cancelable: false,
    projectRoles: [
      { id: 'p1', name: 'Weekly report', role: 'contributor', archived: false },
      { id: 'p2', name: 'Design review', role: 'viewer', archived: false },
    ],
    ownership: { state: 'owned', owner: OWNER },
    viewerCanControl: true,
    ...overrides,
  }
}

let root: Root | undefined

type CreateBot = (bot: {
  name: string
  role: 'contributor' | 'viewer'
  idempotencyKey?: string
}) => Promise<Awaited<ReturnType<typeof createWorkspaceBot>>>

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function stubApi() {
  const saves: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (url.endsWith('/api/share-recipient-candidates')) {
        return Response.json({
          candidates: [
            { kind: 'bot', email: BOT_EMAIL, userId: 'bot-1', name: BOT_NAME },
          ],
        })
      }
      if (url.endsWith('/share-defaults') && body?.action === 'lookup') {
        return Response.json({
          entries: [{ email: BOT_EMAIL, user: BOT_USER, outside: false }],
        })
      }
      saves.push(body)
      return Response.json({ ok: true })
    }),
  )
  return saves
}

async function renderDialog(
  locale: Locale,
  defaults: ProjectShareDefault[] = [],
  bots: ProjectBots | null = null,
  createBot: CreateBot = vi.fn<CreateBot>(),
  confirm: (body: unknown) => Promise<unknown> = lostConnection,
) {
  const router = createMemoryRouter([
    {
      path: '/projects/:id/bots',
      action: throughClientAction(clientAction, async ({ request }) =>
        isFormSubmission(request)
          ? submitBotCreate(
              await request.formData(),
              projectBotCreateFormSchema,
              createBot,
            )
          : confirm(await request.json()),
      ),
    },
    {
      path: '/',
      element: (
        <ProjectMembersDialog
          open
          onOpenChange={() => {}}
          projectId="p1"
          projectName="Weekly report"
          canEdit
          viewerEmail="owner@example.com"
          workspaceHd="example.com"
          defaults={defaults}
          artifactCount={0}
          currentUser={{
            id: 'owner',
            name: 'Owner',
            email: 'owner@example.com',
          }}
          bots={bots}
        />
      ),
    },
  ])
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale={locale}>
        <RouterProvider router={router} />
      </LocaleProvider>,
    ),
  )
  return { router, dispose: () => router.dispose() }
}

function botRow() {
  return [...document.querySelectorAll('[role="dialog"] li')].find((row) =>
    row.textContent?.includes(BOT_NAME),
  )
}

async function teardown(dispose: () => void) {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  dispose()
}

test('a project manager picks a bot by name and gives it View only', async () => {
  const { t } = bindI18n('en')
  const saves = stubApi()
  const { dispose } = await renderDialog('en')
  try {
    await page
      .getByRole('combobox', {
        name: t('visibilityDialog.grants.inputPlaceholder'),
      })
      .fill('release')

    const option = page.getByRole('option', { name: new RegExp(BOT_NAME, 'u') })
    await expect.element(option).toBeVisible()
    expect(option.element().textContent).not.toContain('@')
    await option.click()

    await vi.waitFor(() => expect(botRow()).toBeDefined())
    const row = botRow()!
    expect(row.textContent).not.toContain('@')
    expect(row.textContent).toContain(t('badge.bot'))
    expect(
      page
        .getByRole('button', {
          name: t('visibilityDialog.grants.removeBotAria', { name: BOT_NAME }),
        })
        .element(),
    ).toBeDefined()

    const rolePicker = page
      .getByRole('combobox', { name: t('projectShareDefaults.role.ariaLabel') })
      .nth(1)
    await rolePicker.click()
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (element) => element.textContent,
    )
    expect(options).toEqual([
      t('projectShareDefaults.role.viewer'),
      t('projectShareDefaults.role.contributor'),
    ])
    await page
      .getByRole('option', {
        name: t('projectShareDefaults.role.viewer'),
        exact: true,
      })
      .click()

    await page.getByRole('button', { name: t('visibilityDialog.save') }).click()
    await vi.waitFor(() =>
      expect(saves).toEqual([
        { addEntries: [{ email: BOT_EMAIL, role: 'viewer' }] },
      ]),
    )
  } finally {
    await teardown(dispose)
  }
})

test('a bot already in the members list keeps its name and the two roles in Japanese', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [BOT_GRANT])
  try {
    await vi.waitFor(() => expect(botRow()).toBeDefined())
    const row = botRow()!
    expect(row.textContent).not.toContain('@')
    expect(row.textContent).toContain(t('badge.bot'))

    await page
      .getByRole('combobox', { name: t('projectShareDefaults.role.ariaLabel') })
      .nth(1)
      .click()
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (element) => element.textContent,
    )
    expect(options).toEqual([
      t('projectShareDefaults.role.viewer'),
      t('projectShareDefaults.role.contributor'),
    ])
    expect(options).not.toContain(t('projectShareDefaults.role.manager'))
  } finally {
    await teardown(dispose)
  }
})

test('one list holds people and bots, counts them apart, and puts people first', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [BOT_GRANT, PERSON_GRANT], {
    list: [botRowData()],
    canCreate: true,
  })
  try {
    await vi.waitFor(() => expect(botRow()).toBeDefined())
    const names = [...document.querySelectorAll('[role="dialog"] li')].map(
      (row) => row.textContent,
    )
    expect(names[0]).toContain('Teammate')
    expect(names[1]).toContain(BOT_NAME)

    // One person and one bot, each with its own number and its own noun.
    expect(document.body.textContent).toContain(
      t('projectShareDefaults.withBots', {
        members: t('projectShareDefaults.countOne', { n: 1 }),
        bots: t('projectShareDefaults.botCountOne', { n: 1 }),
      }),
    )

    // The row carries what the deleted Bot dialog used to hold.
    const row = botRow()!
    expect(row.textContent).toContain(t('team.bots.status.active'))
    expect(row.textContent).toContain(`${t('team.bots.owner')}: ${OWNER.name}`)
    expect(row.textContent).toContain(t('team.bots.lastUsed'))
    expect(row.textContent).toContain(
      t('projectShareDefaults.bot.otherProjects', { count: 1 }),
    )
    // Removing it from this project is the same control as for a person.
    expect(
      row.querySelector(
        `[aria-label="${t('visibilityDialog.grants.removeBotAria', { name: BOT_NAME })}"]`,
      ),
    ).not.toBeNull()
  } finally {
    await teardown(dispose)
  }
})

test('the English count reads one person and two bots, not "1 people"', async () => {
  stubApi()
  // The literal English is the test: this count interpolated a number into a
  // plural noun, so one person and two bots read "1 people · 2 bots".
  const { dispose } = await renderDialog('en', [
    PERSON_GRANT,
    BOT_GRANT,
    SECOND_BOT_GRANT,
  ])
  try {
    const text = await vi.waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]')?.textContent
      expect(dialog).toContain('bots')
      return dialog!
    })
    expect(text).toContain('1 person \u00b7 2 bots')
    expect(text).not.toContain('1 people')
  } finally {
    await teardown(dispose)
  }
})

test('the owner reaches reissue, change owner and stop from the row menu', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [BOT_GRANT], {
    list: [botRowData()],
    canCreate: true,
  })
  try {
    await vi.waitFor(() => expect(botRow()).toBeDefined())
    await page
      .getByRole('button', { name: t('team.bots.menu', { name: BOT_NAME }) })
      .click()
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (element) => element.textContent,
    )
    expect(items).toEqual([
      t('team.bots.reissue'),
      t('team.bots.owner.change'),
      t('team.bots.stop'),
    ])
    expect(document.querySelector('[data-testid="bot-menu-note"]')).toBeNull()
  } finally {
    await teardown(dispose)
  }
})

test('when the connection drops while stopping a bot, the confirmation stays open and says so', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const asked: unknown[] = []
  const { dispose } = await renderDialog(
    'ja',
    [BOT_GRANT],
    { list: [botRowData()], canCreate: true },
    vi.fn<CreateBot>(),
    (body) => {
      asked.push(body)
      return lostConnection()
    },
  )
  try {
    await vi.waitFor(() => expect(botRow()).toBeDefined())
    await page
      .getByRole('button', { name: t('team.bots.menu', { name: BOT_NAME }) })
      .click()
    await page.getByRole('menuitem', { name: t('team.bots.stop') }).click()
    const confirmation = page.getByRole('alertdialog')
    await confirmation
      .getByRole('button', { name: t('team.bots.stopConfirm.action') })
      .click()
    await expect
      .element(confirmation.getByText(t('settings.submissionInterrupted')))
      .toBeVisible()
    await expect
      .element(
        confirmation.getByRole('button', {
          name: t('team.bots.stopConfirm.action'),
        }),
      )
      .not.toHaveAttribute('aria-disabled')
    expect(asked).toEqual([{ intent: 'stop', botUserId: 'bot-1' }])
    expect(document.querySelector('[data-screen-capture-error]')).toBeNull()
  } finally {
    await teardown(dispose)
  }
})

test('a manager who does not own the bot is told who to ask instead of getting a short menu', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [BOT_GRANT], {
    list: [botRowData({ viewerCanControl: false })],
    canCreate: true,
  })
  try {
    await vi.waitFor(() => expect(botRow()).toBeDefined())
    await page
      .getByRole('button', { name: t('team.bots.menu', { name: BOT_NAME }) })
      .click()
    const note = await vi.waitUntil(() =>
      document.querySelector('[data-testid="bot-menu-note"]'),
    )
    expect(note.textContent).toBe(
      t('projectShareDefaults.bot.askOwner', { owner: OWNER.name }),
    )
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0)
    // The owner is readable without opening the menu, too.
    expect(botRow()!.textContent).toContain(
      `${t('team.bots.owner')}: ${OWNER.name}`,
    )
  } finally {
    await teardown(dispose)
  }
})

test('the create link opens the create form in the same dialog with Can post chosen', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [], {
    list: [],
    canCreate: true,
  })
  try {
    await page.getByRole('button', { name: t('team.bots.add') }).click()
    await expect
      .element(page.getByLabelText(t('team.bots.add.nameLabel')))
      .toBeVisible()
    const roles = [...document.querySelectorAll('[role="radio"]')].map(
      (element) => element.parentElement?.textContent,
    )
    expect(roles).toEqual([
      t('projectShareDefaults.role.contributor'),
      t('projectShareDefaults.role.viewer'),
    ])
    await expect
      .element(
        page.getByRole('radio', {
          name: t('projectShareDefaults.role.contributor'),
        }),
      )
      .toBeChecked()
  } finally {
    await teardown(dispose)
  }
})

async function renderCreate(
  locale: Locale,
  createBot: CreateBot,
  confirm?: (body: unknown) => Promise<unknown>,
) {
  stubApi()
  const { dispose } = await renderDialog(
    locale,
    [],
    { list: [], canCreate: true },
    createBot,
    confirm,
  )
  const { t } = bindI18n(locale)
  const members = page.getByRole('dialog', {
    name: t('projectShareDefaults.title'),
  })
  const opener = members.getByRole('button', {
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
  }
  const expectFocusBackOnOpener = async () => {
    await expect.element(dialog).not.toBeInTheDocument()
    await expect.element(opener).toHaveFocus()
    await expect.element(members).toBeVisible()
  }
  return {
    t,
    dialog,
    name,
    submit,
    open,
    expectFocusBackOnOpener,
    dispose,
  }
}

test('a blank bot name is caught in the dialog: no request, focus on the name, and the message in Japanese', async () => {
  const createBot = vi.fn<CreateBot>()
  const view = await renderCreate('ja', createBot)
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
    expect(dialog.element().querySelectorAll('[role="alert"]')).toHaveLength(0)
    expect(createBot).not.toHaveBeenCalled()

    await name.fill('週次レポート')
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    await expect
      .element(name)
      .toHaveAccessibleDescription(t('team.bots.add.nameHint'))
  } finally {
    await teardown(view.dispose)
  }
})

test('Enter sends the name and role, and a name an active bot already uses is marked on the name until it changes', async () => {
  const createBot = vi
    .fn<CreateBot>()
    .mockResolvedValue({ kind: 'bot-name-taken' })
  const view = await renderCreate('en', createBot)
  try {
    const { t, dialog, name } = view
    await view.open()
    await dialog
      .getByRole('radio', { name: t('projectShareDefaults.role.viewer') })
      .click()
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
    expect(createBot).toHaveBeenCalledTimes(1)
    expect(createBot).toHaveBeenLastCalledWith({
      name: 'Reports',
      role: 'viewer',
      idempotencyKey: expect.stringMatching(UUID),
    })

    await userEvent.keyboard(' 2')
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    await expect
      .element(dialog.getByText(t('team.bots.error.bot-name-taken')))
      .not.toBeInTheDocument()
  } finally {
    await teardown(view.dispose)
  }
})

test('when the connection drops while creating, the dialog keeps the name and role and says the bot may exist', async () => {
  const view = await renderCreate('ja', lostConnection)
  try {
    const { t, dialog, name, submit } = view
    await view.open()
    const viewer = dialog.getByRole('radio', {
      name: t('projectShareDefaults.role.viewer'),
    })
    await viewer.click()
    await name.fill('リリースノート')
    await submit.click()
    await expectKeptWithProblem({
      field: name,
      value: 'リリースノート',
      submit,
      message: t('settings.createInterrupted'),
    })
    await expect.element(viewer).toBeChecked()
    await expect.element(dialog).toBeVisible()
    await expect.element(name).not.toHaveAttribute('aria-invalid')
  } finally {
    await teardown(view.dispose)
  }
})

test.each(['en', 'ja'] as const)(
  'a create whose answer was lost says on the retry that the bot exists, shows no token, and reissues one (%s)',
  async (locale) => {
    const made = new Set<string>()
    let answered = 0
    const createBot = vi.fn<CreateBot>(async ({ name, idempotencyKey }) => {
      const key = String(idempotencyKey)
      const replay = made.has(key)
      made.add(key)
      answered += 1
      if (answered === 1) return lostConnection()
      return replay
        ? {
            kind: 'already-created',
            botUserId: 'bot-1',
            name,
            email: BOT_EMAIL,
            projects: [{ name: 'Launch notes', role: 'viewer' }],
          }
        : {
            kind: 'ok',
            token: 'synthetic-lost-token',
            email: BOT_EMAIL,
            botUserId: 'bot-1',
          }
    })
    const asked: unknown[] = []
    const view = await renderCreate(locale, createBot, async (body) => {
      asked.push(body)
      return {
        ok: true,
        code: 'ok',
        intent: 'reissue',
        token: 'synthetic-reissued-token',
      }
    })
    try {
      const { t, dialog, name, submit } = view
      await view.open()
      await name.fill(BOT_NAME)
      await submit.click()
      await expectKeptWithProblem({
        field: name,
        value: BOT_NAME,
        submit,
        message: t('settings.createInterrupted'),
      })

      await submit.click()
      const existing = page.getByRole('dialog', {
        name: t('team.bots.add.existing.title', { name: BOT_NAME }),
      })
      await expect.element(existing).toHaveAccessibleDescription(
        t('team.bots.add.existing.bodyIn', {
          projects: t('team.bots.add.existing.project', {
            project: 'Launch notes',
            role: t('projectShareDefaults.role.viewer'),
          }),
        }),
      )
      await expect.element(dialog).not.toBeInTheDocument()
      expect(document.body.textContent).not.toContain('synthetic-lost-token')
      const keys = createBot.mock.calls.map(([bot]) => bot.idempotencyKey)
      expect(keys).toEqual([expect.stringMatching(UUID), keys[0]])

      await existing
        .getByRole('button', { name: t('team.bots.reissue'), exact: true })
        .click()
      const confirmation = page.getByRole('alertdialog')
      await expect.element(existing).not.toBeInTheDocument()
      await confirmation
        .getByRole('button', {
          name: t('team.bots.reissueConfirm.action'),
          exact: true,
        })
        .click()
      await expect
        .element(page.getByTestId('bot-token'))
        .toHaveTextContent('synthetic-reissued-token')
      expect(asked).toEqual([{ intent: 'reissue', botUserId: 'bot-1' }])
    } finally {
      await teardown(view.dispose)
    }
  },
)

test('closing the note that the bot exists returns focus to the create link in the members dialog', async () => {
  const createBot = vi.fn<CreateBot>().mockResolvedValue({
    kind: 'already-created',
    botUserId: 'bot-1',
    name: BOT_NAME,
    email: BOT_EMAIL,
    projects: [],
  })
  const view = await renderCreate('ja', createBot)
  try {
    const { t, name, submit } = view
    await view.open()
    await name.fill(BOT_NAME)
    await submit.click()
    const existing = page.getByRole('dialog', {
      name: t('team.bots.add.existing.title', { name: BOT_NAME }),
    })
    await expect.element(existing).toBeVisible()
    await existing
      .getByRole('button', { name: t('common.close'), exact: true })
      .first()
      .click()
    await expect.element(existing).not.toBeInTheDocument()
    await view.expectFocusBackOnOpener()
  } finally {
    await teardown(view.dispose)
  }
})

test('while the bot is being created the dialog holds, then the token shows once and focus returns to the create link in the members dialog', async () => {
  let release: () => void = () => {}
  const createBot = vi.fn<CreateBot>(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            kind: 'ok',
            token: 'synthetic-test-token',
            email: BOT_EMAIL,
            botUserId: 'bot-1',
          })
      }),
  )
  const view = await renderCreate('ja', createBot)
  try {
    const { t, dialog, name } = view
    await view.open()
    await name.fill('  Release notes ')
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
    await expect
      .element(
        dialog.getByRole('radio', {
          name: t('projectShareDefaults.role.viewer'),
        }),
      )
      .toBeDisabled()
    const cancel = dialog.getByRole('button', {
      name: t('confirm.cancel'),
      exact: true,
    })
    await expect.element(cancel).toHaveAttribute('aria-disabled', 'true')
    const close = dialog.getByRole('button', {
      name: t('common.close'),
      exact: true,
    })
    await expect.element(close).toHaveAttribute('aria-disabled', 'true')

    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Escape}')
    cancel.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    close.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect.element(dialog).toBeVisible()
    expect(createBot).toHaveBeenCalledTimes(1)
    expect(createBot).toHaveBeenLastCalledWith({
      name: 'Release notes',
      role: 'contributor',
      idempotencyKey: expect.stringMatching(UUID),
    })

    release()
    const tokenDialog = page.getByRole('dialog', {
      name: t('team.bots.token.title'),
    })
    await expect
      .element(tokenDialog.getByText('synthetic-test-token', { exact: true }))
      .toBeVisible()
    await expect.element(dialog).not.toBeInTheDocument()
    await tokenDialog
      .getByRole('checkbox', { name: t('team.bots.token.confirm') })
      .click()
    await tokenDialog
      .getByRole('button', { name: t('team.bots.token.close') })
      .first()
      .click()
    await expect.element(tokenDialog).not.toBeInTheDocument()
    await view.expectFocusBackOnOpener()
    expect(createBot).toHaveBeenCalledTimes(1)
  } finally {
    await teardown(view.dispose)
  }
})

test('Escape and Cancel return focus to the create link in the members dialog, and opening again shows a clean form', async () => {
  const createBot = vi
    .fn<CreateBot>()
    .mockResolvedValue({ kind: 'bot-limit-reached' })
  const view = await renderCreate('en', createBot)
  try {
    const { t, dialog, name, submit } = view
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
    await view.expectFocusBackOnOpener()

    await view.open()
    await expect.element(name).toHaveValue('')
    await expect.element(name).not.toHaveAttribute('aria-invalid')
    expect(dialog.element().querySelectorAll('[role="alert"]')).toHaveLength(0)

    await dialog
      .getByRole('button', { name: t('confirm.cancel'), exact: true })
      .click()
    await view.expectFocusBackOnOpener()
  } finally {
    await teardown(view.dispose)
  }
})

test('the bots guide is one click from the members dialog, in the reader locale', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [BOT_GRANT], {
    list: [botRowData()],
    canCreate: false,
  })
  try {
    const guide = page.getByRole('link', {
      name: t('projectShareDefaults.bot.guide'),
    })
    await expect.element(guide).toBeVisible()
    expect(guide.element().getAttribute('href')).toBe('/ja/guides/bots')
  } finally {
    await teardown(dispose)
  }
})

test('a workspace without bots is not offered the bots guide', async () => {
  const { t } = bindI18n('en')
  stubApi()
  const { dispose } = await renderDialog('en', [PERSON_GRANT], null)
  try {
    await expect
      .element(
        page.getByRole('heading', { name: t('projectShareDefaults.title') }),
      )
      .toBeVisible()
    expect(document.querySelector(`a[href="/guides/bots"]`)).toBeNull()
  } finally {
    await teardown(dispose)
  }
})
