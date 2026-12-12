import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import '~/app.css'
import type { ProjectSkillChoice } from '~/services/skill/skill-defaults.server'
import {
  ProjectDefaultSkillDialog,
  ProjectSkillChain,
  type ProjectDefaultSkill,
} from './project-default-skill'

const server = {
  choices: [] as ProjectSkillChoice[],
  requests: [] as unknown[],
  refuse: false,
}

let root: Root | undefined
let router: ReturnType<typeof createMemoryRouter> | undefined

function ProjectPage() {
  const { choices } = useLoaderData<{ choices: ProjectSkillChoice[] }>()
  const [open, setOpen] = useState(true)
  return (
    <ProjectDefaultSkillDialog
      open={open}
      onOpenChange={setOpen}
      projectId="p1"
      current={null}
      choices={choices}
    />
  )
}

function mountDialog(choices: ProjectSkillChoice[]) {
  server.choices = choices
  server.requests = []
  server.refuse = false
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== '/api/cli/skills/default' || init?.method !== 'PUT')
        throw new Error(`unexpected request: ${String(input)} ${init?.method}`)
      server.requests.push(JSON.parse(String(init.body)))
      if (!server.refuse) return Response.json({ ok: true })
      return Response.json(
        {
          error: { code: 'skill-not-shared-with-project', message: 'refused' },
        },
        { status: 400 },
      )
    },
  )
  router = createMemoryRouter(
    [
      {
        path: '/projects/p1',
        loader: () => ({ choices: server.choices }),
        element: <ProjectPage />,
      },
    ],
    { initialEntries: ['/projects/p1'] },
  )
  root = createRoot(document.body.appendChild(document.createElement('div')))
  root.render(<RouterProvider router={router} />)
}

const weekly: ProjectSkillChoice = {
  id: 'weekly',
  name: 'weekly-report',
  title: 'weekly-report',
  description: 'Writes the weekly report.',
  membersCanOpen: true,
}
const style: ProjectSkillChoice = {
  id: 'style',
  name: 'team-style',
  title: 'team-style',
  description: 'House style for posts.',
  membersCanOpen: true,
}
const notes: ProjectSkillChoice = {
  id: 'notes',
  name: 'release-notes',
  title: 'release-notes',
  description: 'Only its owner can open it.',
  membersCanOpen: false,
}

afterEach(() => {
  root?.unmount()
  router?.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('a skill the members cannot open is offered disabled, with what to do about it', async () => {
  mountDialog([weekly, notes])

  await expect
    .element(page.getByRole('radio', { name: /release-notes/ }))
    .toBeDisabled()
  await expect
    .element(page.getByText("Project members can't open this skill"))
    .toBeVisible()
  await expect
    .element(page.getByText(/move it into this project or share it/))
    .toBeVisible()
  await expect
    .element(page.getByRole('radio', { name: /weekly-report/ }))
    .toBeEnabled()
})

test('saving a skill sets it for the project and closes the dialog', async () => {
  mountDialog([weekly, style])
  const save = page.getByRole('button', { name: 'Save' })
  await expect.element(save).toBeDisabled()

  await page.getByRole('radio', { name: /weekly-report/ }).click()
  await save.click()

  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
  expect(server.requests).toEqual([{ skill_id: 'weekly', project_id: 'p1' }])
})

test('a skill that turned private while the dialog was open is refused and then offered disabled', async () => {
  mountDialog([weekly, style])
  await page.getByRole('radio', { name: /team-style/ }).click()
  server.refuse = true
  server.choices = [weekly, { ...style, membersCanOpen: false }]

  await page.getByRole('button', { name: 'Save' }).click()

  await expect
    .element(page.getByText(/so it can't be the default/))
    .toBeVisible()
  await expect
    .element(page.getByRole('radio', { name: /team-style/ }))
    .toBeDisabled()
  await expect
    .element(page.getByRole('button', { name: 'Save' }))
    .toBeDisabled()
  await expect.element(page.getByRole('dialog')).toBeInTheDocument()
})

const proposal = { id: 'proposal', name: 'proposal', title: 'Proposal' }
const minutes = { id: 'minutes', name: 'minutes', title: 'Minutes' }
const house = { id: 'house', name: 'house', title: 'House HTML' }

function mountChain(skill: ProjectDefaultSkill, onChangeProject = () => {}) {
  router = createMemoryRouter(
    [
      {
        path: '/projects/p1',
        element: (
          <ProjectSkillChain skill={skill} onChangeProject={onChangeProject} />
        ),
      },
    ],
    { initialEntries: ['/projects/p1'] },
  )
  root = createRoot(document.body.appendChild(document.createElement('div')))
  root.render(<RouterProvider router={router} />)
}

test('a manager sees the project default applied, why the others are not, and can change it', async () => {
  const changed = vi.fn()
  mountChain(
    {
      chain: {
        project: proposal,
        user: minutes,
        workspace: house,
        effective: 'project',
      },
      choices: [weekly],
      canChangeWorkspace: false,
    },
    changed,
  )
  await page
    .getByRole('button', {
      name: /Default skill: Proposal \(this project's default\)/,
    })
    .click()
  const steps = page.getByRole('listitem')
  await expect
    .element(steps.nth(0).getByText('This skill is used'))
    .toBeVisible()
  await expect
    .element(
      steps.nth(1).getByText('Not used, because the project has a default'),
    )
    .toBeVisible()
  await expect
    .element(
      steps.nth(2).getByText('Not used, because the project has a default'),
    )
    .toBeVisible()
  await expect.element(page.getByText('Admins can change this')).toBeVisible()
  await expect
    .element(page.getByRole('link', { name: 'Skills' }))
    .toHaveAttribute('href', '/skills')

  await page.getByRole('button', { name: 'Change default skill' }).click()
  expect(changed).toHaveBeenCalledOnce()
})

test('a member sees their own default applied, and that only admins change the project default', async () => {
  mountChain({
    chain: {
      project: null,
      user: minutes,
      workspace: house,
      effective: 'user',
    },
    choices: null,
    canChangeWorkspace: false,
  })
  await page
    .getByRole('button', { name: /Default skill: Minutes \(your default\)/ })
    .click()
  const steps = page.getByRole('listitem')
  await expect.element(steps.nth(0).getByText('Not set')).toBeVisible()
  await expect
    .element(steps.nth(1).getByText('This skill is used'))
    .toBeVisible()
  await expect
    .element(steps.nth(2).getByText('Not used, because you have a default'))
    .toBeVisible()
  expect(
    page.getByRole('button', { name: 'Change default skill' }).elements(),
  ).toHaveLength(0)
  await expect
    .element(page.getByRole('link', { name: 'Change your default skill' }))
    .toHaveAttribute('href', '/settings/skills')
})

test('a workspace admin can reach the workspace default from the chain', async () => {
  mountChain({
    chain: {
      project: null,
      user: null,
      workspace: house,
      effective: 'workspace',
    },
    choices: null,
    canChangeWorkspace: true,
  })
  await page
    .getByRole('button', {
      name: /Default skill: House HTML \(workspace default\)/,
    })
    .click()
  await expect
    .element(
      page.getByRole('link', { name: 'Change the workspace default skill' }),
    )
    .toHaveAttribute('href', '/settings/workspace-skills')
})
