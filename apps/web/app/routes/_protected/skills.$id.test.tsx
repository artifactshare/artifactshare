import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import type { SkillDetailPageData } from './+lib/skills.server'
import type { Route } from './+types/skills.$id'
import SkillDetailPage from './skills.$id'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const SALES = { id: 'p1', name: 'Sales' }

const DATA: SkillDetailPageData = {
  skill: {
    id: 's1',
    name: 'proposal',
    title: 'Proposal',
    description: 'Problem, plan, cost and schedule, in that order.',
    visibility: 'project',
    version: 3,
    updatedAt: '2026-12-01T00:00:00.000Z',
    hasScripts: true,
    mine: true,
    audience: { kind: 'project', project: SALES },
    defaults: [{ kind: 'user' }, { kind: 'project', project: SALES }],
    madeCount: 2,
  },
  chain: {
    project: null,
    user: { id: 's1', name: 'proposal', title: 'Proposal' },
    workspace: null,
    effective: 'user',
  },
  asks: [
    { kind: 'named' },
    { kind: 'project', project: SALES },
    { kind: 'fallback' },
  ],
  made: [
    {
      id: 'a1',
      title: 'Plan for A',
      visibility: 'project',
      madeAt: '2026-12-02T00:00:00.000Z',
      madeBy: 'Sato',
      skillVersion: 3,
    },
    {
      id: 'a2',
      title: 'Plan for B',
      visibility: 'project',
      madeAt: '2026-11-02T00:00:00.000Z',
      madeBy: null,
      skillVersion: 2,
    },
  ],
  skillMd: { text: '# Proposal\n1. Problem first.', truncated: true },
  page: {
    name: 'proposal',
    description: 'Problem, plan, cost and schedule, in that order.',
    version: 3,
    files: [
      { path: '/SKILL.md', script: false },
      { path: '/scripts/check.py', script: true },
    ],
    defaultFor: [SALES],
    myDefault: true,
    workspaceDefault: { canChange: false, isDefault: false },
    canChangeSource: false,
    source: null,
  },
}

function render(data: SkillDetailPageData) {
  const router = createMemoryRouter(
    [
      {
        path: '/skills/:id',
        element: (
          <SkillDetailPage
            {...({ loaderData: data } as Route.ComponentProps)}
          />
        ),
      },
    ],
    { initialEntries: ['/skills/s1'] },
  )
  return renderToStaticMarkup(
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>,
  )
}

test('shows how to tell the AI, one line for each place the skill applies', () => {
  const html = render(DATA)
  expect(html).toContain('Use the Proposal skill to make … as HTML')
  expect(html).toContain('When you post to “Sales”, this alone uses this skill')
  expect(html).toContain(
    'When the project you post to has no default, or you post outside a project',
  )
  expect(html.match(/Copy instruction/g)).toHaveLength(3)
})

test('lists the files made with it, marking only those from an older version', () => {
  const html = render(DATA)
  expect(html).toContain('href="/a/a1"')
  expect(html).toContain('href="/a/a2"')
  expect(html).toContain('Made with v2')
  expect(html).not.toContain('Made with v3')
  expect(html).toContain('Only files you can open are listed.')
})

test('previews SKILL.md, links to the full skill and flags scripts', () => {
  const html = render(DATA)
  expect(html).toContain('# Proposal')
  expect(html).toContain('The rest is in the full skill.')
  expect(html).toContain('href="/a/s1"')
  expect(html).toContain('scripts/check.py')
  expect(html).toContain('Has scripts')
})

test('shows who can use it and the default controls of the skill panel', () => {
  const html = render(DATA)
  expect(html).toContain('Members of “Sales”')
  expect(html).toContain('href="/projects/p1"')
  expect(html).toContain('Clear my default')
  expect(html.replace(/<[^>]+>/g, '')).toContain(
    'npx --yes @artifactshare/cli skill show proposal',
  )
})

test('with no openable files made, says so', () => {
  const html = render({ ...DATA, made: [], skillMd: null })
  expect(html).toContain(
    'None of the files you can open were made with this skill yet.',
  )
})

test('points to the settings page for your own default and each destination', () => {
  const html = render(DATA)
  expect(html).toMatch(
    /href="\/settings\/skills"[^>]*>See your default and the skill used for each destination</,
  )
})
