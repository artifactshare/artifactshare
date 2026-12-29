import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import en from '~/i18n/en.json'
import { SKILL_SHOWCASE_URLS } from './+lib/skill-starters'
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
    ownerName: 'Tanaka',
    audience: { kind: 'project', project: SALES },
    defaults: [{ kind: 'user' }, { kind: 'project', project: SALES }],
    madeCount: 2,
    recentUserCount: 4,
    official: null,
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
    maintainers: {
      owner: {
        id: 'u1',
        name: 'Tanaka',
        email: 'tanaka@example.com',
        kind: 'human',
      },
      maintainers: [
        {
          id: 'u2',
          name: 'Sato',
          email: 'sato@example.com',
          kind: 'human',
          addedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      canManage: true,
    },
    versions: {
      shown: [
        {
          id: 'ver3',
          number: 3,
          current: true,
          publishedAt: '2026-12-03T00:00:00.000Z',
          publishedBy: 'Tanaka',
          commit: null,
          sameAs: 1,
          sameAsCurrent: true,
        },
        {
          id: 'ver2',
          number: 2,
          current: false,
          publishedAt: '2026-12-02T00:00:00.000Z',
          publishedBy: 'Sato',
          commit: 'abcdef0123456789abcdef0123456789abcdef01',
          sameAs: null,
          sameAsCurrent: false,
        },
        {
          id: 'ver1',
          number: 1,
          current: false,
          publishedAt: '2026-12-01T00:00:00.000Z',
          publishedBy: 'Tanaka',
          commit: null,
          sameAs: null,
          sameAsCurrent: true,
        },
      ],
      total: 3,
    },
    copiedFrom: null,
    canCopy: false,
    canDelete: false,
    ownerSettings: null,
  },
  posted: null,
}

const OWNER_SETTINGS = {
  stored: { titleOverride: null, derivedTitle: 'Proposal' },
  availableVisibilities: ['private', 'project', 'workspace'],
  projectBaseVisibility: 'workspace',
  workspaceHd: 'example.com',
  grants: [],
  owner: {
    id: 'u1',
    email: 'tanaka@example.com',
    name: 'Tanaka',
    image: null,
    initial: 'T',
  },
} satisfies SkillDetailPageData['page']['ownerSettings']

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
  expect(html).toContain('In Sales, it is used without naming the skill')
  expect(html).toContain(
    'Where the project has no default, it is used without naming the skill',
  )
  expect(html.match(/Copy instruction/g)).toHaveLength(3)
  const row = (start: string) =>
    html.match(
      new RegExp(`<li[^>]*>(?:(?!</li>).)*${start}(?:(?!</li>).)*</li>`, 'su'),
    )?.[0] ?? ''
  expect(row('Use the Proposal skill')).not.toContain('text-muted-foreground')
  expect(row('In Sales')).toContain('text-muted-foreground')
})

const meta = (page: string) =>
  (
    page.match(
      /<p class="text-muted-foreground mt-2[^"]*">(.*?)<\/p>/su,
    )?.[1] ?? ''
  ).replace(/<[^>]+>/gu, '')

test('says in one line who posted it, its version, how many used it in the last 30 days, and that it has scripts', () => {
  expect(meta(render(DATA))).toMatch(
    /^Owner You · v3 · updated .+ · Used by 4 people in the last 30 days · Has scripts$/u,
  )
  const other = render({
    ...DATA,
    skill: {
      ...DATA.skill,
      mine: false,
      recentUserCount: 1,
      hasScripts: false,
    },
  })
  expect(meta(other)).toMatch(
    /^Owner Tanaka · v3 · updated .+ · Used by 1 person in the last 30 days$/u,
  )
  const orphan = render({
    ...DATA,
    skill: { ...DATA.skill, mine: false, ownerName: null },
  })
  expect(meta(orphan)).toMatch(/^v3 · /u)
})

test('keeps the skill name for developers, out of the header', () => {
  const html = render(DATA)
  expect(meta(html)).not.toContain('proposal')
  const details = html.slice(html.indexOf('<details'))
  expect(details).toMatch(/<code[^>]*>proposal<\/code>/u)
  const sameName = render({
    ...DATA,
    skill: { ...DATA.skill, title: 'proposal' },
  })
  expect(sameName.slice(sameName.indexOf('<details'))).not.toMatch(
    /<code[^>]*>proposal<\/code>/u,
  )
})

test('lists the files made with it, marking only those from an older version', () => {
  const html = render(DATA)
  expect(html).toContain('href="/a/a1"')
  expect(html).toContain('href="/a/a2"')
  expect(html).toContain('Made with v2')
  expect(html).not.toContain('Made with v3')
})

test('previews SKILL.md and opens it and every file on the skill side, never as a file page', () => {
  const html = render(DATA)
  expect(html).toContain('# Proposal')
  expect(html).toMatch(
    /<a[^>]*href="\/skills\/s1\/files\/SKILL\.md"[^>]*>.*Open SKILL\.md<\/a>/su,
  )
  expect(html).toMatch(
    /<a[^>]*href="\/skills\/s1\/files\/scripts\/check\.py"[^>]*>scripts\/check\.py<\/a>/u,
  )
  expect(html).not.toContain('href="/a/s1"')
  expect(html).toContain('Has scripts')
})

test('only the owner gets the audience change, and only owners and maintainers the more-actions menu', () => {
  const reader = render(DATA)
  expect(reader).not.toContain('aria-label="Change who can use it"')
  expect(reader).not.toContain('aria-label="More actions for this skill"')

  const owner = renderPage({ ownerSettings: OWNER_SETTINGS, canDelete: true })
  expect(owner).toMatch(
    /<button[^>]*aria-label="Change who can use it"[^>]*>Change<\/button>/u,
  )
  expect(owner).toContain('aria-label="More actions for this skill"')

  const maintainer = renderPage({ canDelete: true })
  expect(maintainer).not.toContain('aria-label="Change who can use it"')
  expect(maintainer).toContain('aria-label="More actions for this skill"')
})

test('shows who can use it and the default controls of the skill panel', () => {
  const html = render(DATA)
  expect(html).toContain('Members of Sales')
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

test('leaves the settings page to the skills list and the settings menu', () => {
  expect(render(DATA)).not.toContain('href="/settings/skills"')
})

const COMMIT = '0769e3eb068db5f4f9460b4f60bf03f25bb68d39'
const NEXT = 'abcdef0123456789abcdef0123456789abcdef01'
const SOURCE = {
  label: 'github:artifactshare/skills/skills/dads@main',
  name: {
    repository: 'artifactshare/skills',
    path: 'skills/dads',
    ref: 'main',
    commit: false,
  },
  folderUrl: 'https://github.com/artifactshare/skills/tree/main/skills/dads',
  commit: COMMIT,
  commitUrl: `https://github.com/artifactshare/skills/tree/${COMMIT}/skills/dads`,
  checkedAt: '2026-01-01T00:00:00.000Z',
  problem: null,
  rolledBack: null,
  follows: true,
  newer: null,
}

function renderPage(page: Partial<SkillDetailPageData['page']>) {
  return render({ ...DATA, page: { ...DATA.page, ...page } })
}

test('shows the GitHub folder the skill follows and the commit it is on', () => {
  const following = renderPage({ source: SOURCE })

  expect(following).toContain(`href="${SOURCE.folderUrl}"`)
  expect(following).toContain(
    'github:artifactshare/skills/skills/dads@main</a>',
  )
  expect(following).toContain(`href="${SOURCE.commitUrl}"`)
  expect(following).toContain('Using commit 0769e3e')
  expect(following).toContain('Updating automatically')
  expect(render(DATA)).not.toContain('Updating automatically')

  const stuck = renderPage({
    source: {
      ...SOURCE,
      problem: 'folder-not-found',
    },
  })
  expect(stuck).toContain(
    'The new commit has no files in this skill&#x27;s folder.',
  )
})

test('says when the skill went back to the version before a commit whose scripts failed', () => {
  const html = renderPage({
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
  const editor = renderPage({ canChangeSource: true, source: pinned })
  const reader = renderPage({ source: pinned })

  expect(editor).toContain('Pinned to the current version')
  expect(editor).toContain('Newer commit abcdef0 is available')
  expect(editor).toContain('Update to this commit')
  expect(editor).toMatch(
    /<button[^>]*>(?:(?!<\/button>).)*Update automatically/,
  )
  expect(reader).toContain(
    'Its owner, maintainers, and workspace admins can update it.',
  )
  expect(reader).not.toContain('Update to this commit')
})

test('says when no project uses the skill as its default', () => {
  const rows = (html: string) =>
    html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  expect(rows(renderPage({ defaultFor: [] }))).toContain('Projects None')
  expect(rows(render(DATA))).toContain('Projects Sales')
})

test('offers to make the skill my default when it is not', () => {
  const notMine = renderPage({ myDefault: false })
  expect(notMine).toMatch(/>Use as my default<\/span>.*<\/button>/u)
  expect(notMine).not.toContain('This is your default skill.')
})

test('shows the workspace default only for a skill shared with the workspace, and its button only to admins', () => {
  const admin = renderPage({
    workspaceDefault: { canChange: true, isDefault: false },
  })
  const member = renderPage({
    workspaceDefault: { canChange: false, isDefault: true },
  })

  expect(renderPage({ workspaceDefault: null })).not.toContain(
    'Workspace default',
  )
  expect(admin).toContain('Use for the workspace')
  expect(member).toMatch(/This is the workspace(?:'|&#x27;)s default skill\./)
  expect(member).not.toContain('Clear workspace default')
})

test('after a post from the dialog, says whether it made the skill, added a version, switched the source, or found the same files', () => {
  expect(render(DATA)).not.toMatch(/role="status"[^>]*tabindex="-1"/u)
  const notice = (posted: SkillDetailPageData['posted']) => {
    const html = render({
      ...DATA,
      posted,
      page: { ...DATA.page, source: SOURCE },
    })
    expect(html).toMatch(/role="status"[^>]*tabindex="-1"/u)
    return html
  }
  expect(notice({ kind: 'created' })).toContain('Posted proposal.')
  expect(notice({ kind: 'version', number: 3 })).toContain(
    'Posted v3 of proposal at the same URL.',
  )
  expect(notice({ kind: 'same' })).toContain(
    'proposal already had these files, so no new version was added.',
  )
  expect(notice({ kind: 'source' })).toContain(
    'proposal now updates from artifactshare/skills › skills/dads · main. Files unchanged, still v3.',
  )
})

test('shows who can update the skill, and lets the owner add and remove maintainers', () => {
  const owner = renderPage({ canChangeSource: true })
  const text = owner.replace(/<[^>]+>/g, ' ')
  expect(owner).toContain('Who can update it')
  expect(text.replace(/\s+/g, ' ')).toContain('Owner You')
  expect(text.replace(/\s+/g, ' ')).not.toContain('Owner Tanaka')
  expect(text).toContain('Sato')
  expect(owner).toContain('Add a maintainer')
  expect(owner).toContain('aria-label="Remove Sato as a maintainer"')
  expect(text).not.toContain('ask the owner to add you')
})

test('a member who cannot update the skill sees who can', () => {
  const member = render({
    ...DATA,
    skill: { ...DATA.skill, mine: false },
    page: {
      ...DATA.page,
      canChangeSource: false,
      maintainers: { ...DATA.page.maintainers!, canManage: false },
    },
  })
  const text = member.replace(/<[^>]+>/g, ' ')
  expect(text.replace(/\s+/g, ' ')).toContain('Owner Tanaka')
  expect(text).toContain('Sato')
  expect(member).not.toContain('Add a maintainer')
  expect(member).not.toContain('Remove Sato as a maintainer')
})

test('lists the versions newest first, each opening its own files, and says which ones share files', () => {
  const html = render(DATA)
  const text = html.replace(/<[^>]+>/g, ' ')
  expect(html).toContain('>Versions<')
  const links = [
    ...html.matchAll(/href="(\/skills\/s1\/files\/SKILL\.md[^"]*)"[^>]*>v\d/g),
  ].map((match) => match[1])
  expect(links).toEqual([
    '/skills/s1/files/SKILL.md',
    '/skills/s1/files/SKILL.md?version=2',
    '/skills/s1/files/SKILL.md?version=1',
  ])
  expect(text).toContain('Current')
  expect(text).toContain('Same files as v1')
  expect(text).toContain('Commit abcdef0')
  expect(text).toContain('Same files as the current version')
  expect(text).not.toContain('Showing the newest')
})

test('offers to restore only to those who can update the skill, and only versions whose files differ from the current one', () => {
  const editor = renderPage({ canChangeSource: true })
  const restoreLabels = [
    ...editor.matchAll(
      /<button[^>]*>(?:(?!<\/button>).)*Restore v(\d)<\/button>/gsu,
    ),
  ].map((match) => match[1])
  expect(restoreLabels).toEqual(['2'])
  expect(render(DATA)).not.toMatch(/Restore v\d/u)
})

test('with more versions than shown, points to the CLI for older ones', () => {
  const html = renderPage({ versions: { ...DATA.page.versions, total: 14 } })
  expect(html).toContain(
    'Showing the newest 3 versions. To restore an older one, use skill restore in the CLI.',
  )
})

test('offers to make your own copy only when the page allows it', () => {
  const viewer = renderPage({ canCopy: true })
  expect(viewer).toMatch(/id="skill-copy"[^>]*>.*Make my own copy</)
  expect(render(DATA)).not.toContain('Make my own copy')
})

test('a copy names its origin, linking to it only when the viewer can open it', () => {
  const linked = renderPage({
    copiedFrom: { id: 'src1', name: 'proposal-team', number: 4 },
  })
  expect(linked).toMatch(/Copied from <a [^>]*href="\/skills\/src1"/)
  expect(linked.replace(/<[^>]+>/g, '')).toContain(
    'Copied from proposal-team v4',
  )

  const plain = renderPage({
    copiedFrom: { id: null, name: 'proposal-team', number: 4 },
  })
  expect(plain.replace(/<[^>]+>/g, '')).toContain(
    'Copied from proposal-team v4',
  )
  expect(plain).not.toContain('href="/skills/src1"')
  expect(render(DATA)).not.toContain('Copied from')
})

test('leaves out the usage count while nobody has used it yet', () => {
  const unused = render({
    ...DATA,
    skill: { ...DATA.skill, recentUserCount: 0 },
  })
  expect(meta(unused)).not.toContain('Used by')
})

test('says GitHub is not answering without telling the reader to fix anything', () => {
  const html = renderPage({
    source: { ...SOURCE, problem: 'github-unreachable' },
  })
  expect(html).toContain('GitHub has not answered for several checks in a row.')
  expect(html).not.toContain('Updates stopped')
})

test('an official skill shows its title, description and examples in the language of the page, not those of its SKILL.md', () => {
  const html = render({
    ...DATA,
    skill: {
      ...DATA.skill,
      name: 'carbon',
      title: 'carbon — SKILL.md heading',
      description: 'Frontmatter description from SKILL.md.',
      official: 'carbon',
    },
  })
  expect(html).toContain('>Carbon Design System</h1>')
  expect(html).toContain(
    en['skills.starter.carbon.body'].replaceAll("'", '&#x27;'),
  )
  expect(html).toContain('Use the Carbon Design System skill to make')
  expect(html).not.toContain('Frontmatter description from SKILL.md.')
  expect(html).not.toContain('SKILL.md heading</')
  expect(html).toContain(`href="${SKILL_SHOWCASE_URLS.carbon.en}"`)
  expect(render(DATA)).not.toContain('See examples')
})

test('an official skill carries the official mark by its title, and its meta says Artifact Share provides it rather than naming the member who added it', () => {
  const official = {
    ...DATA,
    skill: { ...DATA.skill, official: 'carbon' as const },
  }
  const following = render({
    ...official,
    page: { ...official.page, source: SOURCE },
  })
  expect(following).toMatch(
    /<h1[^>]*>Carbon Design System<\/h1><span data-slot="badge"[^>]*>Official<\/span>/u,
  )
  expect(meta(following)).toMatch(
    /^Provided by Artifact Share · Updates automatically from the official source · v3 · /u,
  )
  expect(meta(following)).not.toContain('Owner')

  const pinned = render({
    ...official,
    page: { ...official.page, source: { ...SOURCE, follows: false } },
  })
  expect(meta(pinned)).toMatch(/^Provided by Artifact Share · v3 · /u)

  const personal = render(DATA)
  expect(personal).not.toContain('>Official</span>')
  expect(meta(personal)).toMatch(/^Owner You · /u)
})
