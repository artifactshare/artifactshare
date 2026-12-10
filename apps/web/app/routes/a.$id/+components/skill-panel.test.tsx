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
    waiting: null,
    rolledBack: null,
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
  expect(following).toContain('New commits here on GitHub become new versions')
  expect(render(SKILL)).not.toContain('New commits here on GitHub')

  const stuck = render({
    ...SKILL,
    source: {
      ...source,
      problem: 'The repository has no files in that folder.',
    },
  })
  expect(stuck).toContain('The last check could not bring in the new commit.')
  expect(stuck).toContain('The repository has no files in that folder.')
  expect(stuck).toContain('New commits here on GitHub')
})

const NEXT = 'abcdef0123456789abcdef0123456789abcdef01'
const SOURCE = {
  label: 'github:artifactshare/skills/skills/dads@main',
  folderUrl: 'https://github.com/artifactshare/skills/tree/main/skills/dads',
  commit: COMMIT,
  commitUrl: `https://github.com/artifactshare/skills/tree/${COMMIT}/skills/dads`,
  checkedAt: '2026-01-01T00:00:00.000Z',
  problem: null,
  waiting: null,
  rolledBack: null,
}

test('a commit that changes scripts shows what it changes, and offers to bring it in only to someone who can update the skill', () => {
  const waiting = {
    commit: NEXT,
    changesUrl: `https://github.com/artifactshare/skills/compare/${COMMIT}...${NEXT}`,
    scripts: ['/scripts/bundle.mjs'],
    canBringIn: true,
  }
  const owner = render({ ...SKILL, source: { ...SOURCE, waiting } })
  const reader = render({
    ...SKILL,
    source: { ...SOURCE, waiting: { ...waiting, canBringIn: false } },
  })

  expect(owner).toContain(
    'Commit abcdef0 changes scripts and waits to be brought in',
  )
  expect(owner).toContain(`href="${waiting.changesUrl}"`)
  expect(owner).toContain('>scripts/bundle.mjs</li>')
  expect(owner).toContain('>Bring in this commit</button>')
  expect(reader).toContain('>scripts/bundle.mjs</li>')
  expect(reader).not.toContain('Bring in this commit')
  expect(reader).toContain(
    'The skill stays on its current version until someone who can update it brings the commit in.',
  )
})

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
