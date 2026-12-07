import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { bindI18n } from '~/lib/i18n'
import type { Locale } from '~/i18n/messages'
import type { ProjectShareDefault } from '~/modules/organize'
import { ProjectAudienceDialog } from './project-audience-dialog'
import '~/app.css'

const BOT_EMAIL = 'bot-fcl9n2qj@bots.artifactshare.invalid'
const BOT_NAME = 'Release notes'
const BOT_USER = {
  id: 'bot-1',
  name: BOT_NAME,
  image: null,
  kind: 'bot' as const,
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
) {
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <ProjectAudienceDialog
          open
          onOpenChange={() => {}}
          projectId="p1"
          canEdit
          viewerEmail="owner@example.com"
          workspaceHd="example.com"
          defaults={defaults}
          artifactCount={0}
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
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    dispose()
  }
})

test('a bot already in the members list keeps its name and the two roles in Japanese', async () => {
  const { t } = bindI18n('ja')
  stubApi()
  const { dispose } = await renderDialog('ja', [
    {
      id: 'd1',
      email: BOT_EMAIL,
      createdAt: '2026-12-01T00:00:00.000Z',
      role: 'contributor',
      invited: false,
      isExternal: false,
      outside: false,
      user: BOT_USER,
    },
  ])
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
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    dispose()
  }
})
