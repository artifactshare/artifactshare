import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillMaintainerChangeResponseSchema,
  SkillMaintainersResponseSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { botSessionUser, sessionUser } from '~/test/auth-fixtures'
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
import { action as publishAction } from '~/routes/api.cli.skills'
import {
  action as maintainersAction,
  loader as maintainersLoader,
} from '~/routes/api.cli.skills.$id.maintainers'
import { loader as recipientsLoader } from '~/routes/_protected/settings/recipients'

const AT = '2026-01-01T00:00:00.000Z'
const OWNER_NAME = 'Olivia Owner'
const SKILL_MD = (name: string) =>
  `---\nname: ${name}\ndescription: Notes.\n---\n# Notes\n`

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
  admin: person('admin'),
  maintainer: person('maintainer'),
  helper: person('helper'),
  member: person('member'),
  newcomer: person('newcomer', 'Nina Newcomer'),
  removed: person('removed'),
}
type Role = keyof typeof people

type Bot = {
  user: SessionUser
  agent: Extract<CliAuthority, { kind: 'agent' }>
}

let db: Kysely<DB>
let bot: Bot
let skillId: string

type As = { user: SessionUser; cliAuthority: CliAuthority | null }
const asPerson = (role: Role): As => ({
  user: people[role],
  cliAuthority: null,
})
const asBot = (): As => ({ user: bot.user, cliAuthority: bot.agent })

function sqlRows<T>(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params) as T[]
}

beforeEach(async () => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, plan, self_upload_enabled, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', 'team', 1, '${AT}');
    ${Object.entries(people)
      .map(
        ([role, user]) => `
      INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
        VALUES ('${user.id}', '${user.email}', 1, '${user.name}', '${AT}', '${AT}', 'ws1');
      INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
        VALUES ('ws1', '${user.id}', '${role === 'admin' ? 'admin' : 'member'}',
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
      VALUES ('p-owner', 'p', 'owner@example.com', 'contributor', '${AT}', '${AT}');
  `)
  const made = await createWorkspaceBot(db, people.admin, {
    name: 'Report bot',
    projectId: 'p',
  })
  if (made.kind !== 'ok') throw new Error(made.kind)
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', made.botUserId)
    .executeTakeFirstOrThrow()
  bot = {
    user: botSessionUser({
      id: made.botUserId,
      email: made.email,
      name: 'Report bot',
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
  skillId = await publishSkill('workspace')
  for (const userId of [people.maintainer.id, people.helper.id])
    sqliteRef
      .current!.prepare(
        'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
      )
      .run(skillId, userId, people.owner.id, AT)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function publishSkill(
  visibility: 'workspace' | 'private',
  name = 'notes',
) {
  const form = new FormData()
  form.append('container_id', 'p')
  form.append('file', new File([SKILL_MD(name)], 'SKILL.md'))
  const response = await publishAction({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ ...asPerson('owner'), authSource: 'bearer' }),
    params: {},
  } as never)
  expect(response.status).toBe(200)
  const { id } = SkillPublishResponseSchema.parse(await response.json())
  sqliteRef
    .current!.prepare('UPDATE shareables SET visibility = ? WHERE id = ?')
    .run(visibility, id)
  return id
}

const url = (id: string) =>
  `https://artifactshare.test/api/cli/skills/${id}/maintainers`

function list(as: As, id = skillId) {
  return maintainersLoader({
    request: new Request(url(id)),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: { id },
  } as never)
}

function change(
  as: As,
  body: { add: string } | { remove: string },
  id = skillId,
) {
  return maintainersAction({
    request: new Request(url(id), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: { id },
  } as never)
}

async function changed(response: Response) {
  expect(response.status).toBe(200)
  return SkillMaintainerChangeResponseSchema.parse(await response.json())
}

async function refused(response: Response) {
  return {
    status: response.status,
    ...ApiErrorResponseSchema.parse(await response.json()).error,
  }
}

function maintainerIds(id = skillId) {
  return sqlRows<{ user_id: string }>(
    'SELECT user_id FROM skill_maintainers WHERE skill_shareable_id = ? ORDER BY user_id',
    id,
  ).map((row) => row.user_id)
}

function audits() {
  return sqlRows<{
    type: string
    actor_user_id: string
    subject_type: string
    subject_id: string
    payload: string
  }>(
    "SELECT type, actor_user_id, subject_type, subject_id, payload FROM activities WHERE type LIKE 'skill.maintainer.%' ORDER BY created_at, type",
  )
}

type Outcome = 'allowed' | 'forbidden' | 'scope-denied'

const MANAGE_TABLE: ReadonlyArray<[string, () => As, Outcome]> = [
  ['owner', () => asPerson('owner'), 'allowed'],
  ['workspace admin', () => asPerson('admin'), 'allowed'],
  ['maintainer', () => asPerson('maintainer'), 'forbidden'],
  ['plain member', () => asPerson('member'), 'forbidden'],
  ['bot', asBot, 'scope-denied'],
]

async function expectRefusal(response: Response, outcome: Outcome) {
  const error = await refused(response)
  if (outcome === 'scope-denied') {
    expect(error).toMatchObject({ status: 403, code: 'scope-denied' })
    return
  }
  expect(error).toMatchObject({
    status: 403,
    code: 'forbidden',
    details: { owner_name: OWNER_NAME },
  })
  expect(error.message).toContain(`Ask ${OWNER_NAME}`)
}

describe('who can list, add, and remove maintainers', () => {
  test.each(MANAGE_TABLE)('list by the %s', async (_, as, outcome) => {
    const response = await list(as())

    if (outcome === 'scope-denied') return expectRefusal(response, outcome)
    expect(response.status).toBe(200)
    const body = SkillMaintainersResponseSchema.parse(await response.json())
    expect(body.owner).toMatchObject({ id: 'owner', name: OWNER_NAME })
    expect(body.maintainers.map((m) => m.id)).toEqual(['helper', 'maintainer'])
    expect(body.can_manage).toBe(outcome === 'allowed')
  })

  test.each(MANAGE_TABLE)('add by the %s', async (_, as, outcome) => {
    const response = await change(as(), { add: 'newcomer@example.com' })

    if (outcome === 'allowed') {
      const body = await changed(response)
      expect(body).toMatchObject({ changed: true, person: { id: 'newcomer' } })
      expect(body.maintainers.map((m) => m.id)).toContain('newcomer')
    } else await expectRefusal(response, outcome)
    expect(maintainerIds()).toEqual(
      outcome === 'allowed'
        ? ['helper', 'maintainer', 'newcomer']
        : ['helper', 'maintainer'],
    )
    expect(audits()).toHaveLength(outcome === 'allowed' ? 1 : 0)
  })

  test.each(MANAGE_TABLE)('remove by the %s', async (_, as, outcome) => {
    const response = await change(as(), { remove: 'helper' })

    if (outcome === 'allowed')
      expect(await changed(response)).toMatchObject({
        changed: true,
        person: { id: 'helper' },
      })
    else await expectRefusal(response, outcome)
    expect(maintainerIds()).toEqual(
      outcome === 'allowed' ? ['maintainer'] : ['helper', 'maintainer'],
    )
    expect(audits()).toHaveLength(outcome === 'allowed' ? 1 : 0)
  })
})

test('a member who cannot open the skill sees not-found, not the list', async () => {
  const hidden = await publishSkill('private', 'secret')

  const response = await list(asPerson('member'), hidden)

  expect(await refused(response)).toMatchObject({
    status: 404,
    code: 'not-found',
  })
})

test('refuses to add a person who cannot open the skill, and records nothing', async () => {
  const hidden = await publishSkill('private', 'secret')

  const response = await change(asPerson('owner'), { add: 'member' }, hidden)

  expect(await refused(response)).toMatchObject({
    status: 409,
    code: 'skill_maintainer_cannot_open',
    details: { person: { id: 'member', email: 'member@example.com' } },
  })
  expect(maintainerIds(hidden)).toEqual([])
  expect(audits()).toEqual([])
})

test.each([
  ['someone outside the workspace', 'stranger@example.org'],
  ['a removed member', 'removed@example.com'],
  ['an unknown user ID', 'no-such-user'],
])('refuses to add %s as unknown', async (_, who) => {
  const response = await change(asPerson('owner'), { add: who })

  expect(await refused(response)).toMatchObject({
    status: 404,
    code: 'skill_maintainer_not_found',
  })
  expect(maintainerIds()).toEqual(['helper', 'maintainer'])
  expect(audits()).toEqual([])
})

test('adds a bot of the workspace who can open the skill, and lists it as a bot', async () => {
  const body = await changed(
    await change(asPerson('owner'), { add: bot.user.email }),
  )

  expect(body).toMatchObject({
    changed: true,
    person: { id: bot.user.id, kind: 'bot' },
  })
  expect(body.maintainers.find((m) => m.id === bot.user.id)?.kind).toBe('bot')
})

test('adding twice changes nothing the second time and records one audit event', async () => {
  const first = await changed(
    await change(asPerson('owner'), { add: 'NEWCOMER@example.com' }),
  )
  const second = await changed(
    await change(asPerson('admin'), { add: 'newcomer' }),
  )

  expect(first).toMatchObject({ changed: true, person: { id: 'newcomer' } })
  expect(second).toMatchObject({ changed: false, person: { id: 'newcomer' } })
  expect(maintainerIds()).toEqual(['helper', 'maintainer', 'newcomer'])
  expect(audits()).toEqual([
    {
      type: 'skill.maintainer.add',
      actor_user_id: 'owner',
      subject_type: 'user',
      subject_id: 'newcomer',
      payload: JSON.stringify({ name: 'notes', skill_id: skillId }),
    },
  ])
})

test('removing twice, or removing someone who is not a maintainer, changes nothing', async () => {
  const first = await changed(
    await change(asPerson('owner'), { remove: 'helper@example.com' }),
  )
  const second = await changed(
    await change(asPerson('owner'), { remove: 'helper' }),
  )
  const never = await changed(
    await change(asPerson('owner'), { remove: 'member' }),
  )

  expect(first).toMatchObject({ changed: true, person: { id: 'helper' } })
  expect(second).toMatchObject({ changed: false, person: null })
  expect(never).toMatchObject({ changed: false, person: null })
  expect(maintainerIds()).toEqual(['maintainer'])
  expect(audits().map((row) => [row.type, row.subject_id])).toEqual([
    ['skill.maintainer.remove', 'helper'],
  ])
})

test('adding the owner changes nothing and records nothing', async () => {
  const body = await changed(
    await change(asPerson('admin'), { add: 'owner@example.com' }),
  )

  expect(body).toMatchObject({ changed: false, person: { id: 'owner' } })
  expect(maintainerIds()).toEqual(['helper', 'maintainer'])
  expect(audits()).toEqual([])
})

test('a maintainer who left the workspace is no longer listed', async () => {
  sqliteRef
    .current!.prepare(
      'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
    )
    .run(skillId, people.removed.id, people.owner.id, AT)

  const body = SkillMaintainersResponseSchema.parse(
    await (await list(asPerson('owner'))).json(),
  )

  expect(body.maintainers.map((m) => m.id)).toEqual(['helper', 'maintainer'])
})

async function candidates(as: Role, id = skillId, q = '') {
  const params = new URLSearchParams({ skill: id, q })
  const result = await recipientsLoader({
    request: new Request(
      `https://artifactshare.test/settings/recipients?${params}`,
    ),
    context: routeContext({ user: people[as], authSource: 'cookie' }),
    params: {},
  } as never)
  return result as { recipients: { id: string }[]; total: number }
}

test('the picker offers active members and bots who can open the skill and are not yet maintainers', async () => {
  const offered = await candidates('owner')

  expect(offered.recipients.map((r) => r.id).sort()).toEqual(
    ['admin', bot.user.id, 'member', 'newcomer'].sort(),
  )
  expect(offered.total).toBe(4)
  expect((await candidates('owner', skillId, 'nina')).recipients).toEqual([
    expect.objectContaining({ id: 'newcomer' }),
  ])
})

test('the picker offers no one on a private skill, and nothing to people who cannot manage', async () => {
  const hidden = await publishSkill('private', 'secret')

  expect(await candidates('owner', hidden)).toMatchObject({
    recipients: [],
    total: 0,
  })
  expect(await candidates('maintainer')).toMatchObject({
    recipients: [],
    total: 0,
  })
  expect(await candidates('member')).toMatchObject({ recipients: [], total: 0 })
})
