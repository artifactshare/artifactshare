import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test } from 'vitest'
import { LocaleProvider } from '~/hooks/use-t'
import type { SkillPageDetails } from '~/services/skill/skill-page.server'
import { SkillPanelBody } from './skill-panel'

const SKILL: SkillPageDetails = {
  name: 'weekly-report',
  description: "Writes the weekly report from the team's notes.",
  version: 3,
  files: [
    { path: '/SKILL.md', script: null },
    { path: '/scripts/count_words.py', script: 'pure' },
    { path: '/scripts/fetch_rates.py', script: 'network' },
    { path: '/scripts/read_notes.sh', script: 'local' },
  ],
  defaultFor: [{ id: 'p1', name: 'Reports' }],
  myDefault: false,
}

function render(skill: SkillPageDetails) {
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <LocaleProvider locale="en">
          <SkillPanelBody skillId="s1" skill={skill} />
        </LocaleProvider>
      ),
    },
  ])
  return renderToStaticMarkup(<RouterProvider router={router} />)
}

function fileRows(html: string) {
  return [
    ...html.matchAll(/<li[^>]*><span[^>]*>([^<]+)<\/span>(.*?)<\/li>/gu),
  ].map(([, path, rest]) => ({
    path,
    badge: /<span data-slot="badge"[^>]*>([^<]+)</u.exec(rest ?? '')?.[1],
  }))
}

test('lists each file with where its script can run, and explains each place once', () => {
  const html = render(SKILL)

  expect(html).toContain('weekly-report')
  expect(html).toContain('v3')
  expect(html).toContain('Writes the weekly report from the team&#x27;s notes.')
  expect(fileRows(html)).toEqual([
    { path: 'SKILL.md', badge: undefined },
    { path: 'scripts/count_words.py', badge: 'Runs on the server' },
    { path: 'scripts/fetch_rates.py', badge: 'CLI only' },
    { path: 'scripts/read_notes.sh', badge: 'CLI only' },
  ])
  expect(html.split('Agents can run it on the server.')).toHaveLength(2)
  expect(
    html.split('It uses the network or local files, so it runs from the CLI.'),
  ).toHaveLength(2)
})

test('explains only the script places the skill uses', () => {
  const html = render({
    ...SKILL,
    files: [
      { path: '/SKILL.md', script: null },
      { path: '/scripts/count_words.py', script: 'pure' },
    ],
  })

  expect(html).toContain('Agents can run it on the server.')
  expect(html).not.toContain('CLI only')
  expect(html).not.toContain('so it runs from the CLI')
})

test('links the projects that use the skill as default, or says none do', () => {
  expect(render(SKILL)).toContain('href="/projects/p1"')
  expect(render(SKILL)).not.toContain('No project uses this skill')
  const none = render({ ...SKILL, defaultFor: [] })
  expect(none).toContain('No project uses this skill as its default.')
  expect(none).not.toContain('href="/projects/')
})

test('offers to make the skill my default, or to clear it when it already is', () => {
  const notMine = render(SKILL)
  const mine = render({ ...SKILL, myDefault: true })

  expect(notMine).toContain('>Use as my default</button>')
  expect(notMine).not.toContain('This is your default skill.')
  expect(mine).toContain('This is your default skill.')
  expect(mine).toContain('>Clear my default</button>')
})
