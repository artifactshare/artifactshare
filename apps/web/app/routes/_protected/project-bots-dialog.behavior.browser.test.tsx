import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { bindI18n } from '~/lib/i18n'
import type { WorkspaceBotRow } from '~/modules/membership'
import { ProjectBotsDialog } from './+components/project-bots-dialog'
import '~/app.css'

const PROJECT = { id: 'p1', name: 'Release notes' }
const OWNER = { id: 'mgr', name: 'Mei Nakamura', email: 'mei@example.test' }
const OTHER = { id: 'other', name: 'Robin', email: 'robin@example.test' }

function bot(overrides: Partial<WorkspaceBotRow> = {}): WorkspaceBotRow {
  return {
    id: 'bot-mine',
    name: 'Nightly digest',
    email: 'nightly@bots.artifactshare.invalid',
    botStoppedAt: null,
    credentialLive: true,
    lastUsedAt: null,
    autoStopAt: null,
    cancelable: false,
    projectRoles: [
      { ...PROJECT, role: 'contributor', archived: false },
      { id: 'p2', name: 'Handbook', role: 'viewer', archived: false },
    ],
    ownership: { state: 'owned', owner: OWNER },
    viewerCanControl: true,
    ...overrides,
  }
}

let root: Root | undefined

const { t } = bindI18n('en')

const rowMenu = (name: string) =>
  page.getByRole('button', { name: t('team.bots.menu', { name }), exact: true })

const chooseAction = async (name: string, item: string) => {
  await rowMenu(name).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

const menuItemsFor = async (name: string) => {
  await rowMenu(name).click()
  const items = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('[role="menuitem"]')]
    if (found.length === 0) throw new Error('menu is not open')
    return found
  })
  const labels = items.map((item) => item.textContent?.trim())
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0),
  )
  return labels
}

async function renderDialog(bots: WorkspaceBotRow[]) {
  const submitted: unknown[] = []
  const router = createMemoryRouter(
    [
      {
        path: '/projects/p1/bots',
        element: (
          <ProjectBotsDialog
            open
            onOpenChange={() => {}}
            projectId={PROJECT.id}
            projectName={PROJECT.name}
            currentUser={OWNER}
            bots={{ list: bots, canCreate: true }}
          />
        ),
        action: async ({ request }) => {
          submitted.push(await request.json())
          return { ok: true, code: 'ok', intent: 'done' }
        },
      },
      {
        path: '/settings/recipients',
        loader: ({ request }: { request: Request }) => ({
          query: new URL(request.url).searchParams.get('q') ?? '',
          recipients: [OTHER],
          total: 1,
        }),
      },
    ],
    { initialEntries: ['/projects/p1/bots'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale="en">
        <RouterProvider router={router} />
      </LocaleProvider>,
    ),
  )
  return { submitted, dispose: () => router.dispose() }
}

async function teardown(dispose: () => void) {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  dispose()
}

test('the owner takes the bot out of this project and the other project keeps it', async () => {
  const { submitted, dispose } = await renderDialog([bot()])
  try {
    const row = page.getByTestId('project-bot')
    await expect.element(row).toBeVisible()
    expect(row.element().textContent).toContain('Nightly digest')
    expect(row.element().textContent).toContain(
      t('projectShareDefaults.role.contributor'),
    )
    // The row names the person answering for the bot, so a manager can see
    // why one bot offers the token and stop actions and another does not.
    expect(row.element().textContent).toContain(OWNER.name)

    await chooseAction('Nightly digest', t('team.bots.removeProject'))
    const dialog = page.getByRole('alertdialog')
    await expect.element(dialog).toBeVisible()
    expect(dialog.element().textContent).toContain(PROJECT.name)
    await dialog
      .getByRole('button', { name: t('team.bots.removeProjectConfirm.action') })
      .click()
    await vi.waitFor(() =>
      expect(submitted).toEqual([
        { intent: 'remove-project', botUserId: 'bot-mine' },
      ]),
    )
  } finally {
    await teardown(dispose)
  }
})

test('a manager who does not own the bot gets the remove action and neither token nor stop', async () => {
  const { dispose } = await renderDialog([
    bot({ viewerCanControl: false }),
    bot({ id: 'bot-ours', name: 'Weekly report' }),
  ])
  try {
    await expect.element(page.getByTestId('project-bot').first()).toBeVisible()
    expect(await menuItemsFor('Nightly digest')).toEqual([
      t('team.bots.removeProject'),
    ])
    expect(await menuItemsFor('Weekly report')).toEqual([
      t('team.bots.reissue'),
      t('team.bots.owner.change'),
      t('team.bots.removeProject'),
      t('team.bots.stop'),
    ])
  } finally {
    await teardown(dispose)
  }
})

test('the bot owner hands it over from the project dialog', async () => {
  const { submitted, dispose } = await renderDialog([bot()])
  try {
    await expect.element(page.getByTestId('project-bot')).toBeVisible()
    await chooseAction('Nightly digest', t('team.bots.owner.change'))
    const dialog = page.getByRole('alertdialog')
    await expect.element(dialog).toBeVisible()
    expect(dialog.element().textContent).toContain(
      t('team.bots.owner.changeConfirm.body'),
    )
    await dialog
      .getByRole('searchbox', { name: t('team.bots.owner.changeConfirm.pick') })
      .fill(OTHER.email)
    const pick = dialog.getByRole('radio', {
      name: new RegExp(`^${OTHER.name}`, 'u'),
    })
    await expect.element(pick).toBeVisible()
    await pick.click()
    await dialog
      .getByRole('button', {
        name: t('team.bots.owner.changeConfirm.action'),
        exact: true,
      })
      .click()
    await vi.waitFor(() =>
      expect(submitted).toEqual([
        {
          intent: 'transfer-owner',
          botUserId: 'bot-mine',
          ownerUserId: OTHER.id,
        },
      ]),
    )
  } finally {
    await teardown(dispose)
  }
})

test('creating from the project page asks for a name and a role and sends both', async () => {
  const { submitted, dispose } = await renderDialog([])
  try {
    await expect.element(page.getByText(t('project.bots.empty'))).toBeVisible()
    await page
      .getByRole('textbox', { name: t('team.bots.add.nameLabel') })
      .fill('Nightly digest')
    await page
      .getByRole('radio', { name: t('projectShareDefaults.role.viewer') })
      .click()
    await page
      .getByRole('button', { name: t('team.bots.add.submit'), exact: true })
      .click()
    await vi.waitFor(() =>
      expect(submitted).toEqual([
        { intent: 'create', name: 'Nightly digest', role: 'viewer' },
      ]),
    )
  } finally {
    await teardown(dispose)
  }
})
