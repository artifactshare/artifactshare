import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import '~/app.css'
import type { SkillPageDetails } from '~/services/skill/skill-page.server'
import { SkillVersionsSection } from './skill-versions'

const server = {
  versions: null as SkillPageDetails['versions'] | null,
  requests: [] as unknown[],
  refuse: false,
}

let root: Root | undefined
let router: ReturnType<typeof createMemoryRouter> | undefined

const v1 = {
  id: 'ver1',
  number: 1,
  current: false,
  publishedAt: '2026-12-01T00:00:00.000Z',
  publishedBy: 'Tanaka',
  commit: null,
  sameAs: null,
  sameAsCurrent: false,
}
const v2 = {
  ...v1,
  id: 'ver2',
  number: 2,
  current: true,
  publishedAt: '2026-12-02T00:00:00.000Z',
  sameAsCurrent: true,
}
const v3 = {
  ...v1,
  id: 'ver3',
  number: 3,
  current: true,
  publishedAt: '2026-12-03T00:00:00.000Z',
  sameAs: 1,
  sameAsCurrent: true,
}

function SkillPage({ follows }: { follows: boolean }) {
  const { versions } = useLoaderData<{
    versions: SkillPageDetails['versions']
  }>()
  return (
    <SkillVersionsSection
      skillId="s1"
      versions={versions}
      canRestore
      follows={follows}
    />
  )
}

function mount({ follows }: { follows: boolean }) {
  server.versions = { shown: [v2, v1], total: 2 }
  server.requests = []
  server.refuse = false
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input) !== '/api/cli/skills/s1/restore' ||
        init?.method !== 'POST'
      )
        throw new Error(`unexpected request: ${String(input)} ${init?.method}`)
      server.requests.push(JSON.parse(String(init.body)))
      if (server.refuse)
        return Response.json(
          { error: { code: 'skill_write_forbidden', message: 'refused' } },
          { status: 403 },
        )
      server.versions = {
        shown: [
          v3,
          { ...v2, current: false, sameAsCurrent: false },
          { ...v1, sameAsCurrent: true },
        ],
        total: 3,
      }
      return Response.json({
        id: 's1',
        name: 'proposal',
        url: 'https://artifactshare.test/a/s1',
        version_id: 'ver3',
        version_number: 3,
        folder_sha256: 'a'.repeat(64),
        restored_from: 1,
        changed: true,
        source: null,
        stopped_following: follows,
      })
    },
  )
  router = createMemoryRouter(
    [
      {
        path: '/skills/s1',
        loader: () => ({ versions: server.versions }),
        element: <SkillPage follows={follows} />,
      },
    ],
    { initialEntries: ['/skills/s1'] },
  )
  root = createRoot(document.body.appendChild(document.createElement('div')))
  root.render(<RouterProvider router={router} />)
}

afterEach(() => {
  root?.unmount()
  router?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('the confirmation says every AI reads the restored content next, then the list shows it as the new current version', async () => {
  mount({ follows: false })

  await page.getByRole('button', { name: 'Restore this version (v1)' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect.element(dialog.getByText('Restore v1?')).toBeVisible()
  await expect
    .element(
      dialog.getByText(
        "v1's files are posted again as a new version, v3. The current version stays in the history, so you can go back to it.",
      ),
    )
    .toBeVisible()
  await expect
    .element(
      dialog.getByText(
        "Every AI that uses this skill reads v1's content from its next request.",
      ),
    )
    .toBeVisible()
  await expect
    .element(dialog.getByText(/New commits from GitHub stop coming in/))
    .not.toBeInTheDocument()

  await dialog.getByRole('button', { name: 'Restore v1' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(server.requests).toEqual([{ version: 1 }])
  await expect.element(page.getByRole('link', { name: 'v3' })).toHaveFocus()
  await expect
    .element(page.getByRole('button', { name: 'Restore this version (v2)' }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Restore this version (v1)' }))
    .not.toBeInTheDocument()
})

test('for a skill that follows GitHub, the confirmation says following stops and how to resume', async () => {
  mount({ follows: true })

  await page.getByRole('button', { name: 'Restore this version (v1)' }).click()

  await expect
    .element(
      page
        .getByRole('alertdialog')
        .getByText(
          'New commits from GitHub stop coming in, and the skill stays on this version. To resume, choose “Follow new commits” under Source.',
        ),
    )
    .toBeVisible()
})

test('a refused restore keeps the dialog open and says who can restore', async () => {
  mount({ follows: false })
  server.refuse = true

  await page.getByRole('button', { name: 'Restore this version (v1)' }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Restore v1' }).click()

  await expect
    .element(
      dialog.getByText(
        "Only this skill's owner, maintainers, and workspace admins can restore it.",
      ),
    )
    .toBeVisible()
  await expect.element(dialog).toBeInTheDocument()
})
