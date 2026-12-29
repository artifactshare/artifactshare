import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { describe, expect, test, vi } from 'vitest'
import type { SkillCatalogEntry } from '~/services/skill/skill-catalog.server'
import en from '~/i18n/en.json'
import {
  SKILL_STARTERS,
  skillStarter,
  type SkillStarterId,
} from '~/lib/skill-starters'
import { SKILL_SHOWCASE_URLS } from './+lib/skill-starters'
import type { OfficialSkill } from '~/services/skill/skill-official.server'
import type { SkillsPageData } from './+lib/skills.server'
import type { Route } from './+types/skills'
import SkillsPage from './skills'

vi.mock('cloudflare:workers', () => ({ env: {} }))

function entry(
  overrides: Partial<SkillCatalogEntry> & Pick<SkillCatalogEntry, 'id'>,
): SkillCatalogEntry {
  return {
    name: overrides.id,
    title: overrides.id,
    description: `${overrides.id} description`,
    visibility: 'workspace',
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    hasScripts: false,
    mine: false,
    ownerName: 'Sato',
    audience: { kind: 'workspace' },
    defaults: [],
    madeCount: 0,
    recentUserCount: 0,
    official: null,
    ...overrides,
  }
}

const SKILLS: SkillCatalogEntry[] = [
  entry({
    id: 'house',
    title: 'House HTML',
    defaults: [{ kind: 'workspace' }],
    madeCount: 3,
    recentUserCount: 4,
  }),
  entry({
    id: 'proposal',
    title: 'Proposal',
    audience: { kind: 'project', project: { id: 'p1', name: 'Sales' } },
    defaults: [{ kind: 'project', project: { id: 'p1', name: 'Sales' } }],
    hasScripts: true,
    mine: true,
  }),
  entry({
    id: 'glossary',
    title: 'Glossary',
    visibility: 'private',
    audience: { kind: 'only_owner', mine: true },
    mine: true,
  }),
]

function render(url: string, data: SkillsPageData) {
  const router = createMemoryRouter(
    [
      {
        path: '/skills',
        element: (
          <SkillsPage {...({ loaderData: data } as Route.ComponentProps)} />
        ),
      },
    ],
    { initialEntries: [url] },
  )
  return renderToStaticMarkup(
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>,
  )
}

const NOT_ADDED: OfficialSkill[] = SKILL_STARTERS.map((starter) => ({
  starter: starter.id,
  instance: null,
  myDefault: false,
}))

const withSkills: SkillsPageData = {
  setup: 'done',
  officials: NOT_ADDED,
  catalog: {
    skills: SKILLS,
    chain: {
      project: null,
      user: null,
      workspace: { id: 'house', name: 'house', title: 'House HTML' },
      effective: 'workspace',
    },
  },
}

const empty: SkillsPageData = {
  setup: 'done',
  officials: NOT_ADDED,
  catalog: {
    skills: [],
    chain: { project: null, user: null, workspace: null, effective: null },
  },
}

describe('/skills', () => {
  test('shows how to connect an AI first, then a request to paste that names the default skill', () => {
    const connect = render('/skills', { ...withSkills, setup: 'connect' })
    expect(connect).toContain(en['skills.setup.connect.title'])
    expect(connect.indexOf(en['skills.setup.connect.title'])).toBeLessThan(
      connect.indexOf(en['skills.official.title']),
    )
    expect(connect).toContain(en['home.ai.addToClaude'])
    const ready = render('/skills', { ...withSkills, setup: 'try' })
    expect(ready).toContain('Read the “House HTML” skill')
    expect(ready).not.toContain(en['home.ai.addToClaude'])
    expect(render('/skills', { ...empty, setup: 'try' })).toContain(
      'Read the “Fluent 2 Design System” skill',
    )
    expect(render('/skills', withSkills)).not.toContain(
      en['skills.setup.try.title'],
    )
  })

  test('marks the default the AI uses in the order, next to the link to change yours', () => {
    const html = render('/skills', withSkills)
    expect(html).toMatch(
      /aria-current="true"[^>]*>(?:(?!<\/li>).)*Workspace default(?:(?!<\/li>).)*House HTML/s,
    )
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html).toContain('href="/skills/about"')
    expect(html).toMatch(/href="\/settings\/skills"[^>]*>Change your default</)
  })

  test('lists each skill with who can use it, where it is the default and the files made', () => {
    const html = render('/skills', withSkills)
    for (const skill of SKILLS) {
      expect(html).toContain(`href="/skills/${skill.id}"`)
    }
    expect(html).toContain('Members of Sales')
    expect(html).toContain('Default for Sales')
    expect(html).toContain('Only me')
    expect(html).toContain('Has scripts')
    expect(html).toContain('3 files')
    expect(html).toContain('All 3')
    expect(html).toContain('Defaults 2')
    expect(html).toContain('Posted by me 2')
  })

  test('shows who posted each skill and how many people used it in the last 30 days', () => {
    const html = render('/skills', withSkills)
    const text = html.replace(/<[^>]+>/gu, ' ')
    expect(html).toContain(en['skills.col.users'])
    expect(html).toContain('4 people')
    expect(html).toContain('0 people')
    expect(text.match(/\bSato\b/g)).toHaveLength(2)
    expect(text.match(/\bYou\b/g)).toHaveLength(4)

    const owner = (ownerName: string | null) =>
      render('/skills', {
        ...withSkills,
        catalog: {
          ...withSkills.catalog,
          skills: [entry({ id: 'orphan', ownerName })],
        },
      })
    const emptyOwnerLine =
      /<span class="text-muted-foreground text-xs"><\/span>/
    expect(owner('Sato')).toContain('>Sato</span>')
    expect(owner(null)).not.toMatch(emptyOwnerLine)
    expect(owner(null)).not.toContain('>Sato</span>')
  })

  test('leaves the default cell empty for a skill that is not a default anywhere', () => {
    const chain = {
      project: null,
      user: { id: 'mine', name: 'mine', title: 'Mine' },
      workspace: { id: 'house', name: 'house', title: 'House HTML' },
      effective: 'user' as const,
    }
    const text = (data: SkillsPageData['catalog']) =>
      render('/skills', { ...withSkills, catalog: data }).replace(
        /<[^>]+>/gu,
        ' ',
      )
    const skills = [entry({ id: 'plain', defaults: [] })]
    expect(text({ chain, skills })).not.toMatch(/\bNone\b/)
    const blocks = (defaults: SkillCatalogEntry['defaults']) =>
      render('/skills', {
        ...withSkills,
        catalog: { chain, skills: [entry({ id: 'plain', defaults })] },
      }).match(/<dl[^>]*>.*?<\/dl>/su)?.[0] ?? ''
    expect(blocks([])).not.toContain('>Default<')
    expect(blocks([{ kind: 'workspace' }])).toContain('>Default<')
    expect(text({ chain: { ...chain, user: null }, skills })).toMatch(
      /\bNone\b/,
    )
  })

  test('names an official skill in the default order by its title in the language of the page', () => {
    const html = render('/skills', {
      ...withSkills,
      catalog: {
        skills: SKILLS,
        chain: {
          project: null,
          user: {
            id: 'official-carbon',
            name: 'carbon',
            title: 'carbon — SKILL.md heading',
            official: 'carbon',
          },
          workspace: null,
          effective: 'user',
        },
      },
    })
    expect(html).toMatch(
      /aria-current="true"[^>]*>(?:(?!<\/li>).)*Carbon Design System/s,
    )
    expect(html).not.toContain('SKILL.md heading')
  })

  test('marks an official skill in the default order as official, and leaves a skill of the workspace unmarked', () => {
    const html = render('/skills', {
      ...withSkills,
      catalog: {
        skills: SKILLS,
        chain: {
          project: null,
          user: {
            id: 'official-carbon',
            name: 'carbon',
            title: 'carbon',
            official: 'carbon',
          },
          workspace: { id: 'house', name: 'house', title: 'House HTML' },
          effective: 'user',
        },
      },
    })
    const steps = html.slice(
      html.indexOf(`<ol aria-label="${en['skills.chain.label']}"`),
      html.indexOf('</ol>'),
    )
    const [, project, user, workspace] = steps.split('<li')
    expect(user).toMatch(
      /Carbon Design System<\/strong><span data-slot="badge"[^>]*>Official<\/span>/u,
    )
    expect(project).not.toContain('Official')
    expect(workspace).toContain('House HTML')
    expect(workspace).not.toContain('Official')
  })

  test('the filters and the search narrow the list from the URL', () => {
    const mine = render('/skills?show=mine', withSkills)
    expect(mine).not.toContain('href="/skills/house"')
    expect(mine).toContain('href="/skills/proposal"')
    expect(mine).toMatch(/aria-current="page"[^>]*>Posted by me 2/)

    const searched = render('/skills?show=mine&q=gloss', withSkills)
    expect(searched).toContain('href="/skills/glossary"')
    expect(searched).not.toContain('href="/skills/proposal"')
    expect(searched).toContain('name="show" value="mine"')

    expect(render('/skills?q=nothing', withSkills)).toContain(
      'No skills match.',
    )
  })

  test('with no skills of its own, shows the official skills as already there and points to posting', () => {
    const html = render('/skills', empty)
    expect(html).toContain(en['skills.definition'])
    expect(html).toContain('href="/skills/about"')
    expect(html).toContain(en['skills.official.title'])
    expect(html).toContain(en['skills.workspace.title'])
    expect(html).toContain(en['skills.workspace.empty'])
    expect(html).not.toContain('Workspace default')
    expect(html).not.toContain(en['skills.about.steps.title'])
    for (const starter of SKILL_STARTERS) {
      expect(html).toMatch(
        new RegExp(
          `href="/skills/official/${starter.id}"[^>]*>${en[starter.title]}<`,
        ),
      )
      expect(html).toContain(`href="${SKILL_SHOWCASE_URLS[starter.id].en}"`)
    }
    expect(html).not.toContain('use-official-skill')
    expect(html.match(/\(opens in a new tab\)/g)).toHaveLength(
      SKILL_STARTERS.length,
    )
    expect(html).not.toContain('Copy and post')
  })

  test('each official skill opens its own page, the workspace’s skill once there is one, and marks the member’s default', () => {
    const html = render('/skills', {
      ...withSkills,
      officials: [
        {
          starter: 'carbon',
          instance: { id: 'c1', name: 'carbon', title: 'Carbon here' },
          myDefault: true,
        },
        {
          starter: 'fluent',
          instance: { id: 'f1', name: 'fluent', title: 'Fluent here' },
          myDefault: false,
        },
        { starter: 'dads', instance: null, myDefault: false },
      ],
    })
    const row = (id: SkillStarterId) =>
      html.match(
        new RegExp(
          `<li[^>]*>(?:(?!</li>).)*${en[skillStarter(id).title]}.*?</li>`,
          's',
        ),
      )?.[0] ?? ''
    expect(row('carbon')).toContain('Your default')
    expect(row('carbon')).toMatch(
      /href="\/skills\/c1"[^>]*>Carbon Design System</,
    )
    expect(row('fluent')).not.toContain('Your default')
    expect(row('fluent')).toMatch(/href="\/skills\/f1"[^>]*>Fluent 2/)
    expect(row('dads')).toContain('href="/skills/official/dads"')
    for (const id of ['carbon', 'fluent', 'dads'] as const)
      expect(row(id)).not.toContain('<button')
  })

  test('offers to post a skill from the header, with or without skills', () => {
    for (const data of [empty, withSkills]) {
      const html = render('/skills', data)
      expect(html).toMatch(
        /<button[^>]*>(?:(?!<\/button>).)*Post a skill<\/button>/s,
      )
      expect(html).not.toContain('role="dialog"')
    }
  })
})
