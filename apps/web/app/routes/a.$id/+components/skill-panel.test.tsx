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
    { path: '/SKILL.md', script: false },
    { path: '/scripts/count_words.py', script: true },
    { path: '/scripts/fetch_rates.py', script: true },
  ],
  defaultFor: [{ id: 'p1', name: 'Reports' }],
  myDefault: false,
  workspaceDefault: null,
  canChangeSource: false,
  source: null,
}

const COMMIT = '0769e3eb068db5f4f9460b4f60bf03f25bb68d39'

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

test('marks the scripts and says once where agents run them', () => {
  const html = render(SKILL)

  expect(html).toContain('weekly-report')
  expect(html).toContain('v3')
  expect(html).toContain('Writes the weekly report from the team&#x27;s notes.')
  expect(fileRows(html)).toEqual([
    { path: 'SKILL.md', badge: undefined },
    { path: 'scripts/count_words.py', badge: 'Script' },
    { path: 'scripts/fetch_rates.py', badge: 'Script' },
  ])
  expect(html.split('Agents run scripts on the server first.')).toHaveLength(2)
})

test('says nothing about scripts when the skill has none', () => {
  const html = render({
    ...SKILL,
    files: [{ path: '/SKILL.md', script: false }],
  })

  expect(html).not.toContain('Script')
  expect(html).not.toContain('Agents run scripts')
})

test('shows the GitHub folder the skill follows and the commit it is on', () => {
  const source = {
    label: 'github:artifactshare/skills/skills/dads@main',
    folderUrl: 'https://github.com/artifactshare/skills/tree/main/skills/dads',
    commit: COMMIT,
    commitUrl: `https://github.com/artifactshare/skills/tree/${COMMIT}/skills/dads`,
    checkedAt: '2026-01-01T00:00:00.000Z',
    problem: null,
    rolledBack: null,
    follows: true,
    newer: null,
  }
  const following = render({ ...SKILL, source })

  expect(following).toContain(
    `href="${source.folderUrl}" target="_blank" rel="noreferrer" class="text-link`,
  )
  expect(following).toContain(
    'github:artifactshare/skills/skills/dads@main</a>',
  )
  expect(following).toContain(`href="${source.commitUrl}"`)
  expect(following).toContain('Using commit 0769e3e')
  expect(following).toContain('New commits become new versions automatically')
  expect(render(SKILL)).not.toContain('New commits become new versions')

  const stuck = render({
    ...SKILL,
    source: {
      ...source,
      problem: 'The repository has no files in that folder.',
    },
  })
  expect(stuck).toContain('The last check could not bring in the new commit.')
  expect(stuck).toContain('The repository has no files in that folder.')
  expect(stuck).toContain('New commits become new versions')
})

const NEXT = 'abcdef0123456789abcdef0123456789abcdef01'
const SOURCE = {
  label: 'github:artifactshare/skills/skills/dads@main',
  folderUrl: 'https://github.com/artifactshare/skills/tree/main/skills/dads',
  commit: COMMIT,
  commitUrl: `https://github.com/artifactshare/skills/tree/${COMMIT}/skills/dads`,
  checkedAt: '2026-01-01T00:00:00.000Z',
  problem: null,
  rolledBack: null,
  follows: true,
  newer: null,
}

test('says when the skill went back to the version before a commit whose scripts failed', () => {
  const html = render({
    ...SKILL,
    source: {
      ...SOURCE,
      rolledBack: {
        commit: NEXT,
        commitUrl: `https://github.com/artifactshare/skills/commit/${NEXT}`,
      },
    },
  })

  expect(html).toContain('Went back to the previous version')
  expect(html).toContain(
    'Scripts failed far more often in the version from commit abcdef0 than in the one before it.',
  )
  expect(html).toContain(
    `href="https://github.com/artifactshare/skills/commit/${NEXT}"`,
  )
  expect(html).not.toContain('The last check could not bring in')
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

test('a pinned skill with a newer commit offers the update to those who can change it, and tells others who can', () => {
  const pinned = {
    ...SOURCE,
    follows: false,
    newer: {
      commit: NEXT,
      compareUrl: `https://github.com/artifactshare/skills/compare/${COMMIT}...${NEXT}`,
    },
  }
  const editor = render({ ...SKILL, canChangeSource: true, source: pinned })
  const reader = render({ ...SKILL, source: pinned })

  expect(editor).toContain('Pinned to the current version')
  expect(editor).toContain('Newer commit abcdef0 is available')
  expect(editor).toContain('Update to this commit')
  expect(editor).toContain('Follow new commits')
  expect(reader).toContain('Members who can edit this skill can update it.')
  expect(reader).not.toContain('Update to this commit')
})

test('shows the workspace default only for a skill shared with the workspace, and its button only to admins', () => {
  const admin = render({
    ...SKILL,
    workspaceDefault: { canChange: true, isDefault: false },
  })
  const member = render({
    ...SKILL,
    workspaceDefault: { canChange: false, isDefault: true },
  })

  expect(render(SKILL)).not.toContain('Workspace default')
  expect(admin).toContain('Use for the workspace')
  expect(member).toMatch(/This is the workspace(?:'|&#x27;)s default skill\./)
  expect(member).not.toContain('Clear workspace default')
})
