import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { bindI18n } from '~/lib/i18n'
import type { WorkspaceBotRow } from '~/modules/membership'
import { ProjectBotsDialog } from './+components/project-bots-dialog'
import '~/app.css'

const PROJECT = { id: 'p1', name: 'Release notes' }
const OWNER = { id: 'mgr', name: 'Mei Nakamura', email: 'mei@example.test' }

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
            bots={{ list: bots, canCreate: true }}
          />
        ),
        action: async ({ request }) => {
          submitted.push(await request.json())
          return { ok: true, code: 'ok', intent: 'done' }
        },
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
  const { t } = bindI18n('en')
  const { submitted, dispose } = await renderDialog([bot()])
  try {
    const row = page.getByTestId('project-bot')
    await expect.element(row).toBeVisible()
    expect(row.element().textContent).toContain('Nightly digest')
    expect(row.element().textContent).toContain(
      t('projectShareDefaults.role.contributor'),
    )

    await page
      .getByRole('button', {
        name: t('team.bots.removeProjectLabel', {
          name: 'Nightly digest',
          project: PROJECT.name,
        }),
      })
      .click()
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
  const { t } = bindI18n('en')
  const { dispose } = await renderDialog([
    bot({ viewerCanControl: false }),
    bot({ id: 'bot-ours', name: 'Weekly report' }),
  ])
  try {
    const rows = page.getByTestId('project-bot')
    await expect.element(rows.first()).toBeVisible()
    const theirs = rows.first().element()
    expect(theirs.textContent).toContain('Nightly digest')
    expect(
      [...theirs.querySelectorAll('button')].map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual([t('team.bots.removeProject')])

    const ours = rows.nth(1).element()
    expect(
      [...ours.querySelectorAll('button')].map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual([
      t('team.bots.removeProject'),
      t('team.bots.reissue'),
      t('team.bots.stop'),
    ])
  } finally {
    await teardown(dispose)
  }
})

test('creating from the project page asks for a name and a role and sends both', async () => {
  const { t } = bindI18n('en')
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
