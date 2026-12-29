import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { botSessionUser, sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub, type FakeGitHubRepository } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({ bucket: null as R2Bucket | null }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      DEV_FLAGS: 'skills',
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { createWorkspaceBot } from '~/modules/membership'
import {
  deleteShareableAllowingProjectManager,
  updateShareableMetadata,
} from '~/modules/organize'
import { createVersion, uploadShareable } from '~/modules/publish'
import { action as publishAction } from '~/routes/api.cli.skills'
import { action as changeSourceAction } from '~/routes/api.cli.skills.$id'
import { action as shareableAction } from '~/routes/api.shareables.$id'
import { followSkillSources } from './skill-source.server'

const AT = '2026-01-01T00:00:00.000Z'
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const THIRD = '3'.repeat(40)
const OWNER_NAME = 'Olivia Owner'
const SKILL_MD = (body: string) =>
  `---\nname: notes\ndescription: Notes.\n---\n# ${body}\n`

const person = (id: string, name = id) =>
  sessionUser({
    id,
    email: `${id}@example.com`,
    name,
    hd: 'example.com',
    selfUploadEnabled: true,
  })

const people = {
  owner: person('owner', OWNER_NAME),
  maintainer: person('maintainer'),
  admin: person('admin'),
  member: person('member'),
  writer: person('writer'),
  manager: person('manager'),
  removed: person('removed'),
}
type PersonRole = keyof typeof people

type Outcome = 'allowed' | 'skill_write_forbidden' | 'not-found'

const HUMANS: ReadonlyArray<[PersonRole, Outcome]> = [
  ['owner', 'allowed'],
  ['maintainer', 'allowed'],
  ['admin', 'allowed'],
  ['member', 'skill_write_forbidden'],
  ['writer', 'skill_write_forbidden'],
  ['removed', 'not-found'],
]

type Bot = {
  user: SessionUser
  agent: Extract<CliAuthority, { kind: 'agent' }>
}
let db: Kysely<DB>
let repository: FakeGitHubRepository
let bots: Record<'owner' | 'maintainer' | 'neither', Bot>

beforeEach(async () => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  repository = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST },
    commits: {
      [FIRST]: [{ path: 'skills/notes/SKILL.md', content: SKILL_MD('v1') }],
    },
  }
  vi.stubGlobal('fetch', fakeGitHub({ 'acme/skills': repository }).fetcher)
  const roles: Record<PersonRole, string> = {
    owner: 'member',
    maintainer: 'member',
    admin: 'admin',
    member: 'member',
    writer: 'member',
    manager: 'member',
    removed: 'member',
  }
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, plan, self_upload_enabled, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', 'team', 1, '${AT}');
    ${Object.entries(people)
      .map(
        ([role, user]) => `
      INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
        VALUES ('${user.id}', '${user.email}', 1, '${user.name}', '${AT}', '${AT}', 'ws1');
      INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
        VALUES ('ws1', '${user.id}', '${roles[role as PersonRole]}',
          '${role === 'removed' ? 'removed' : 'active'}', '${AT}', '${AT}');
      INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
        VALUES ('inbox-${user.id}', 'ws1', 'inbox', '${user.id}', '${user.id}', 'Files', '${AT}', '${AT}');`,
      )
      .join('\n')}
    INSERT INTO artifact_containers (
      id, workspace_id, kind, created_by_id, name, base_visibility,
      workspace_default_role, created_at, updated_at
    ) VALUES ('p', 'ws1', 'project', 'admin', 'Team', 'workspace', 'viewer', '${AT}', '${AT}');
    INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('p-owner', 'p', 'owner@example.com', 'contributor', '${AT}', '${AT}'),
             ('p-writer', 'p', 'writer@example.com', 'contributor', '${AT}', '${AT}'),
             ('p-manager', 'p', 'manager@example.com', 'manager', '${AT}', '${AT}');
  `)
  const makeBot = async (name: string): Promise<Bot> => {
    const made = await createWorkspaceBot(db, people.admin, {
      name,
      projectId: 'p',
    })
    if (made.kind !== 'ok') throw new Error(made.kind)
    const family = await db
      .selectFrom('cli_family_authorities')
      .selectAll()
      .where('user_id', '=', made.botUserId)
      .executeTakeFirstOrThrow()
    return {
      user: botSessionUser({
        id: made.botUserId,
        email: made.email,
        name,
        hd: 'example.com',
        selfUploadEnabled: true,
      }),
      agent: {
        kind: 'agent',
        familyId: family.family_id,
        workspaceId: 'ws1',
        projectId: 'p',
        projectNameSnapshot: 'Team',
        agentProfileId: family.agent_profile_id!,
        ordinaryBot: true,
      },
    }
  }
  bots = {
    owner: await makeBot('Owner bot'),
    maintainer: await makeBot('Maintainer bot'),
    neither: await makeBot('Other bot'),
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

type As = { user: SessionUser; cliAuthority: CliAuthority | null }
const asPerson = (role: PersonRole): As => ({
  user: people[role],
  cliAuthority: null,
})
const asBot = (bot: Bot): As => ({ user: bot.user, cliAuthority: bot.agent })

function publish(
  fields: Record<string, string>,
  as: As,
  folder: Record<string, string> = { 'SKILL.md': SKILL_MD('v1') },
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const [path, content] of Object.entries(folder))
    form.append('file', new File([content], path))
  return publishAction({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: {},
  } as never)
}

async function published(response: Response) {
  expect(response.status).toBe(200)
  return SkillPublishResponseSchema.parse(await response.json())
}

function sql<T>(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params) as T[]
}

function versionCount(id: string) {
  return sql<{ n: number }>(
    'SELECT COUNT(*) AS n FROM versions WHERE shareable_id = ?',
    id,
  )[0]!.n
}

function addMaintainers(skillId: string) {
  for (const userId of [
    people.maintainer.id,
    people.removed.id,
    bots.maintainer.user.id,
  ])
    sqliteRef
      .current!.prepare(
        'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
      )
      .run(skillId, userId, people.owner.id, AT)
}

async function ownerSkill(
  visibility: 'workspace' | 'project',
  fields: Record<string, string> = { container_id: 'p' },
) {
  const skill = await published(
    await publish(fields, asPerson('owner'), { 'SKILL.md': SKILL_MD('v1') }),
  )
  sqliteRef
    .current!.prepare('UPDATE shareables SET visibility = ? WHERE id = ?')
    .run(visibility, skill.id)
  addMaintainers(skill.id)
  return skill.id
}

async function expectOutcome(response: Response, outcome: Outcome) {
  if (outcome === 'allowed') {
    expect(response.status).toBeLessThan(300)
    return
  }
  const body = ApiErrorResponseSchema.parse(await response.json())
  if (outcome === 'not-found') {
    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
    return
  }
  expect(response.status).toBe(403)
  expect(body.error).toMatchObject({
    code: 'skill_write_forbidden',
    details: { owner_name: OWNER_NAME },
  })
  expect(body.error.message).toContain(`Ask ${OWNER_NAME}`)
  expect(body.error.message).toContain('maintainer')
}

describe.each(['workspace', 'project'] as const)(
  'adding a version to a skill shared with %s',
  (visibility) => {
    test.each(HUMANS)('by the %s: %s', async (role, outcome) => {
      const skillId = await ownerSkill(visibility)

      const response = await publish({ skill_id: skillId }, asPerson(role), {
        'SKILL.md': SKILL_MD('v2'),
      })

      await expectOutcome(response, outcome)
      expect(versionCount(skillId)).toBe(outcome === 'allowed' ? 2 : 1)
    })

    test.each([
      ['maintainer', 'allowed'],
      ['neither', 'skill_write_forbidden'],
    ] as const)('by a bot that is %s: %s', async (which, outcome) => {
      const skillId = await ownerSkill(visibility)

      const response = await publish(
        { skill_id: skillId },
        asBot(bots[which]),
        { 'SKILL.md': SKILL_MD('v2') },
      )

      if (outcome === 'allowed') expect(response.status).toBe(200)
      else await expectOutcome(response, outcome)
      expect(versionCount(skillId)).toBe(outcome === 'allowed' ? 2 : 1)
    })
  },
)

test('a bot adds a version to the skill it owns, and others cannot unless they maintain it', async () => {
  const theirs = await published(
    await publish({ container_id: 'p' }, asBot(bots.owner)),
  )

  const own = await publish({ skill_id: theirs.id }, asBot(bots.owner), {
    'SKILL.md': SKILL_MD('v2'),
  })
  const other = await publish({ skill_id: theirs.id }, asBot(bots.neither), {
    'SKILL.md': SKILL_MD('v3'),
  })
  const member = await publish({ skill_id: theirs.id }, asPerson('writer'), {
    'SKILL.md': SKILL_MD('v3'),
  })

  expect(own.status).toBe(200)
  expect(ApiErrorResponseSchema.parse(await other.json()).error).toMatchObject({
    code: 'skill_write_forbidden',
    details: { owner_name: 'Owner bot' },
  })
  expect(ApiErrorResponseSchema.parse(await member.json()).error.code).toBe(
    'skill_write_forbidden',
  )
  expect(versionCount(theirs.id)).toBe(2)
})

test('publishing the same name as someone else makes your own skill and leaves theirs alone', async () => {
  const skillId = await ownerSkill('workspace')

  const mine = await published(
    await publish({ container_id: 'p' }, asPerson('writer'), {
      'SKILL.md': SKILL_MD('mine'),
    }),
  )

  expect(mine).toMatchObject({ created: true, version_number: 1 })
  expect(mine.id).not.toBe(skillId)
  expect(versionCount(skillId)).toBe(1)
})

describe('following a GitHub source', () => {
  async function followedSkill() {
    const skill = await published(
      await publish(
        { container_id: 'p', source: 'github:acme/skills/skills/notes' },
        asPerson('owner'),
        {},
      ),
    )
    sqliteRef
      .current!.prepare(
        "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
      )
      .run(skill.id)
    addMaintainers(skill.id)
    repository.commits[SECOND] = [
      { path: 'skills/notes/SKILL.md', content: SKILL_MD('v2') },
    ]
    repository.head = SECOND
    repository.refs['refs/heads/main'] = SECOND
    return skill.id
  }

  const authors = (skillId: string) =>
    sql<{ created_by_id: string }>(
      'SELECT created_by_id FROM versions WHERE shareable_id = ? ORDER BY number',
      skillId,
    ).map((row) => row.created_by_id)

  function pushThirdCommit() {
    repository.commits[THIRD] = [
      { path: 'skills/notes/SKILL.md', content: SKILL_MD('v3') },
    ]
    repository.head = THIRD
    repository.refs['refs/heads/main'] = THIRD
  }

  test('publishes the new commit under the owner', async () => {
    const skillId = await followedSkill()

    await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

    expect(authors(skillId)).toEqual(['owner', 'owner'])
    expect(sql('SELECT problem FROM skill_sources')).toEqual([
      { problem: null },
    ])
  })

  test.each(['maintainer', 'admin'] as const)(
    'the %s updating to the newer commit publishes it under them, and following goes on under the owner',
    async (role) => {
      const skillId = await followedSkill()
      sqliteRef
        .current!.prepare(
          'UPDATE skill_sources SET follows = 0, newer_commit = ? WHERE shareable_id = ?',
        )
        .run(SECOND, skillId)
      const response = await changeSourceAction({
        request: new Request(
          `https://artifactshare.test/api/cli/skills/${skillId}`,
          { method: 'POST', body: JSON.stringify({ update: 'newer-commit' }) },
        ),
        context: routeContext({ ...asPerson(role), authSource: 'bearer' }),
        params: { id: skillId },
      } as never)
      await expectOutcome(response, 'allowed')
      sqliteRef
        .current!.prepare(
          'UPDATE skill_sources SET follows = 1 WHERE shareable_id = ?',
        )
        .run(skillId)
      pushThirdCommit()

      await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

      expect(authors(skillId)).toEqual(['owner', role, 'owner'])
    },
  )

  test.each(['maintainer', 'admin'] as const)(
    'the %s publishing the folder again publishes it under them, and following goes on under the owner',
    async (role) => {
      const skillId = await followedSkill()
      await published(
        await publish(
          { skill_id: skillId, source: 'github:acme/skills/skills/notes' },
          asPerson(role),
          {},
        ),
      )
      pushThirdCommit()

      await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

      expect(authors(skillId)).toEqual(['owner', role, 'owner'])
    },
  )

  test.each(HUMANS)(
    'updates to the newer commit for the %s: %s',
    async (role, outcome) => {
      const skillId = await followedSkill()
      sqliteRef
        .current!.prepare(
          'UPDATE skill_sources SET follows = 0, newer_commit = ? WHERE shareable_id = ?',
        )
        .run(SECOND, skillId)

      const response = await changeSourceAction({
        request: new Request(
          `https://artifactshare.test/api/cli/skills/${skillId}`,
          { method: 'POST', body: JSON.stringify({ update: 'newer-commit' }) },
        ),
        context: routeContext({ ...asPerson(role), authSource: 'bearer' }),
        params: { id: skillId },
      } as never)

      await expectOutcome(response, outcome)
      expect(versionCount(skillId)).toBe(outcome === 'allowed' ? 2 : 1)
    },
  )

  test.each(['owner', 'maintainer', 'neither'] as const)(
    'a bot that is %s cannot update it, as no bot token can',
    async (which) => {
      const skillId = await followedSkill()

      const response = await changeSourceAction({
        request: new Request(
          `https://artifactshare.test/api/cli/skills/${skillId}`,
          { method: 'POST', body: JSON.stringify({ update: 'newer-commit' }) },
        ),
        context: routeContext({ ...asBot(bots[which]), authSource: 'bearer' }),
        params: { id: skillId },
      } as never)

      expect(response.status).toBe(403)
      expect(
        ApiErrorResponseSchema.parse(await response.json()).error.code,
      ).toBe('scope-denied')
    },
  )
})

function patchShareable(id: string, role: PersonRole, body: unknown) {
  return shareableAction({
    request: new Request(`https://artifactshare.test/api/shareables/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
    context: routeContext({ user: people[role], authSource: 'cookie' }),
    params: { id },
  } as never)
}

async function deleteShareable(id: string, role: PersonRole) {
  return (await deleteShareableAllowingProjectManager(db, people[role], id))
    .kind
}

const visibilityOf = (id: string) =>
  sql<{ visibility: string }>(
    'SELECT visibility FROM shareables WHERE id = ?',
    id,
  )[0]?.visibility

const SETTINGS_OUTCOMES: ReadonlyArray<[PersonRole, 'allowed' | 'refused']> = [
  ['owner', 'allowed'],
  ['maintainer', 'allowed'],
  ['admin', 'allowed'],
  ['member', 'refused'],
  ['writer', 'refused'],
  ['manager', 'refused'],
  ['removed', 'refused'],
]

test.each(SETTINGS_OUTCOMES)(
  'changing who can use the skill, by the %s: %s',
  async (role, outcome) => {
    const skillId = await ownerSkill('workspace')

    const response = await patchShareable(skillId, role, {
      visibility: 'project',
    })

    expect(response.status).toBe(outcome === 'allowed' ? 200 : 404)
    expect(visibilityOf(skillId)).toBe(
      outcome === 'allowed' ? 'project' : 'workspace',
    )
  },
)

test.each(['owner', 'maintainer', 'neither'] as const)(
  'a bot that is %s cannot change who can use the skill with its token',
  async (which) => {
    const skillId = await ownerSkill('project')
    const bot = which === 'owner' ? bots.owner : bots[which]
    const target =
      which === 'owner'
        ? (await published(await publish({ container_id: 'p' }, asBot(bot)))).id
        : skillId

    const result = await updateShareableMetadata(
      db,
      bot.user,
      target,
      { visibility: 'workspace' },
      bot.agent,
    )

    expect(result).toEqual({ kind: 'not-found' })
    expect(visibilityOf(target)).toBe('project')
  },
)

test.each(SETTINGS_OUTCOMES)(
  'deleting the skill, by the %s: %s',
  async (role, outcome) => {
    const skillId = await ownerSkill('project')

    const result = await deleteShareable(skillId, role)

    expect(result).toBe(outcome === 'allowed' ? 'ok' : 'not-found')
    expect(visibilityOf(skillId)).toBe(
      outcome === 'allowed' ? undefined : 'project',
    )
  },
)

describe('files that are not skills keep the rule of their visibility and project roles', () => {
  async function page(visibility: 'workspace' | 'project') {
    const uploaded = await uploadShareable(db, people.owner, {
      createdVia: 'web',
      file: new File(['<p>v1</p>'], 'report.html', { type: 'text/html' }),
      visibility,
      grantEmails: [],
      containerId: 'p',
    })
    if (uploaded.kind !== 'ok') throw new Error(uploaded.kind)
    return uploaded.id
  }

  test.each([
    ['member', 'workspace', 'not-found'],
    ['writer', 'workspace', 'ok'],
    ['writer', 'project', 'ok'],
  ] as const)(
    'the %s adding a version to a project page shared with %s gets %s',
    async (role, visibility, kind) => {
      const id = await page(visibility)

      const result = await createVersion({
        db,
        user: people[role],
        shareableId: id,
        file: new File(['<p>v2</p>'], 'report.html', { type: 'text/html' }),
      })

      expect(result.kind).toBe(kind)
      expect(versionCount(id)).toBe(kind === 'ok' ? 2 : 1)
    },
  )

  test('a project manager deletes a page shared with the project', async () => {
    const id = await page('project')

    const result = await deleteShareable(id, 'manager')

    expect(result).toBe('ok')
    expect(visibilityOf(id)).toBeUndefined()
  })

  test('a maintainer row on a page grants nothing', async () => {
    const id = await page('project')
    sqliteRef
      .current!.prepare(
        'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
      )
      .run(id, people.member.id, people.owner.id, AT)

    const response = await patchShareable(id, 'member', {
      visibility: 'workspace',
    })

    expect(response.status).toBe(404)
    expect(visibilityOf(id)).toBe('project')
  })
})
