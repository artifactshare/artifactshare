import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { bindI18n } from '~/lib/i18n'
import type { Locale } from '~/i18n/messages'
import type { ProjectShareDefault } from '~/modules/organize'
import type { WorkspaceBotRow } from '~/modules/membership'
import {
  ProjectMembersDialog,
  type ProjectBots,
} from './+components/project-members-dialog'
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
) {
  const router = createMemoryRouter([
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

test('the create link opens the create form in the same dialog and shows the token once', async () => {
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
    expect(
      page.getByRole('button', { name: t('team.bots.add.submit') }).element(),
    ).toBeDisabled()
  } finally {
    await teardown(dispose)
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
