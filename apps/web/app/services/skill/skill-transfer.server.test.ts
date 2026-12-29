import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillPublishResponseSchema,
  SkillTransferResponseSchema,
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
import {
  createWorkspaceBot,
  loadAuditEventsPage,
  stopWorkspaceBot,
  transferRemovedMemberAssets,
} from '~/modules/membership'
import { action as publishAction } from '~/routes/api.cli.skills'
import { action as transferAction } from '~/routes/api.cli.skills.$id.owner'
import { followSkillSources } from './skill-source.server'

const AT = '2026-01-01T00:00:00.000Z'
const OWNER_NAME = 'Olivia Owner'
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const SKILL_MD = (name: string, description = 'Notes.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# Notes\n`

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
  removed: person('removed'),
}
type Role = keyof typeof people

type Bot = {
  user: SessionUser
  agent: Extract<CliAuthority, { kind: 'agent' }>
}

let db: Kysely<DB>
let bot: Bot
let repository: FakeGitHubRepository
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

function exec(query: string, ...params: string[]) {
  sqliteRef.current!.prepare(query).run(...params)
}

async function makeBot(name: string): Promise<Bot> {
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

beforeEach(async () => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  repository = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST },
    commits: {
      [FIRST]: [{ path: 'skills/notes/SKILL.md', content: SKILL_MD('notes') }],
    },
  }
  vi.stubGlobal('fetch', fakeGitHub({ 'acme/skills': repository }).fetcher)
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, plan, self_upload_enabled, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', 'team', 1, '${AT}');
    INSERT INTO workspaces (id, hd, name, plan, self_upload_enabled, created_at)
      VALUES ('ws2', 'other.example', 'Other', 'team', 1, '${AT}');
    INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
      VALUES ('outsider', 'outsider@other.example', 1, 'Outsider', '${AT}', '${AT}', 'ws2');
    INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
      VALUES ('ws2', 'outsider', 'member', 'active', '${AT}', '${AT}');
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
  bot = await makeBot('Report bot')
  skillId = await publishFromGitHub()
  for (const userId of [people.maintainer.id, people.helper.id])
    exec(
      'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
      skillId,
      userId,
      people.owner.id,
      AT,
    )
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function publishForm(
  as: As,
  fields: Record<string, string>,
  files: File[] = [],
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const file of files) form.append('file', file)
  const response = await publishAction({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: {},
  } as never)
  expect(response.status).toBe(200)
  return SkillPublishResponseSchema.parse(await response.json())
}

async function publishFromGitHub() {
  const { id } = await publishForm(asPerson('owner'), {
    container_id: 'p',
    source: 'github:acme/skills/skills/notes',
    follow: 'follow',
  })
  exec("UPDATE shareables SET visibility = 'workspace' WHERE id = ?", id)
  return id
}

async function publishFolder(
  as: As,
  name: string,
  fields: Record<string, string> = { container_id: 'p' },
) {
  return await publishForm(as, fields, [new File([SKILL_MD(name)], 'SKILL.md')])
}

function transfer(
  as: As,
  body: { to: string; keep_previous?: boolean },
  id = skillId,
) {
  return transferAction({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${id}/owner`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: { id },
  } as never)
}

async function transferred(response: Response) {
  expect(response.status).toBe(200)
  return SkillTransferResponseSchema.parse(await response.json())
}

async function refused(response: Response) {
  return {
    status: response.status,
    ...ApiErrorResponseSchema.parse(await response.json()).error,
  }
}

function ownerOf(id = skillId) {
  const [row] = sqlRows<{ owner_user_id: string; container_id: string }>(
    'SELECT owner_user_id, container_id FROM shareables WHERE id = ?',
    id,
  )
  if (!row) throw new Error(`no shareable ${id}`)
  return row
}

function maintainerIds(id = skillId) {
  return sqlRows<{ user_id: string }>(
    'SELECT user_id FROM skill_maintainers WHERE skill_shareable_id = ? ORDER BY user_id',
    id,
  ).map((row) => row.user_id)
}

async function followNewCommit() {
  repository.commits[SECOND] = [
    {
      path: 'skills/notes/SKILL.md',
      content: SKILL_MD('notes', 'Better notes.'),
    },
  ]
  repository.head = SECOND
  repository.refs['refs/heads/main'] = SECOND
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
}

function versionAuthors(id = skillId) {
  return sqlRows<{ created_by_id: string }>(
    'SELECT created_by_id FROM versions WHERE shareable_id = ? ORDER BY number',
    id,
  ).map((row) => row.created_by_id)
}

function sourceState(id = skillId) {
  return sqlRows(
    'SELECT commit_sha, problem FROM skill_sources WHERE shareable_id = ?',
    id,
  )
}

function transferAudits() {
  return sqlRows<{
    actor_user_id: string
    subject_type: string
    subject_id: string
    payload: string
  }>(
    "SELECT actor_user_id, subject_type, subject_id, payload FROM activities WHERE type = 'skill.owner.transfer' ORDER BY created_at",
  ).map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }))
}

type Outcome = 'allowed' | 'forbidden' | 'scope-denied'

const TRANSFER_TABLE: ReadonlyArray<[string, () => As, Outcome]> = [
  ['owner', () => asPerson('owner'), 'allowed'],
  ['workspace admin', () => asPerson('admin'), 'allowed'],
  ['maintainer', () => asPerson('maintainer'), 'forbidden'],
  ['plain member', () => asPerson('member'), 'forbidden'],
  ['bot token', asBot, 'scope-denied'],
]

describe('who can transfer a skill', () => {
  test.each(TRANSFER_TABLE)('transfer by the %s', async (_, as, outcome) => {
    const response = await transfer(as(), { to: 'member@example.com' })

    if (outcome === 'allowed') {
      const body = await transferred(response)
      expect(body).toMatchObject({
        changed: true,
        owner: { id: 'member' },
        previous_owner: { id: 'owner', name: OWNER_NAME },
        kept_previous: true,
      })
    } else if (outcome === 'scope-denied') {
      expect(await refused(response)).toMatchObject({
        status: 403,
        code: 'scope-denied',
      })
    } else {
      const error = await refused(response)
      expect(error).toMatchObject({
        status: 403,
        code: 'forbidden',
        details: { owner_name: OWNER_NAME },
      })
      expect(error.message).toContain(`Ask ${OWNER_NAME}`)
    }
    expect(ownerOf().owner_user_id).toBe(
      outcome === 'allowed' ? 'member' : 'owner',
    )
    expect(transferAudits()).toHaveLength(outcome === 'allowed' ? 1 : 0)
  })
})

describe('who can receive a skill', () => {
  test('a bot of the workspace that can open the skill', async () => {
    const body = await transferred(
      await transfer(asPerson('owner'), { to: bot.user.email }),
    )

    expect(body.owner).toMatchObject({ id: bot.user.id, kind: 'bot' })
    expect(ownerOf().owner_user_id).toBe(bot.user.id)
  })

  test('refuses a member who cannot open the skill, and changes nothing', async () => {
    exec("UPDATE shareables SET visibility = 'private' WHERE id = ?", skillId)

    const response = await transfer(asPerson('owner'), { to: 'member' })

    expect(await refused(response)).toMatchObject({
      status: 409,
      code: 'skill_recipient_cannot_open',
      details: { person: { id: 'member' } },
    })
    expect(ownerOf().owner_user_id).toBe('owner')
    expect(transferAudits()).toEqual([])
  })

  test.each([
    ['a removed member', () => 'removed@example.com'],
    ['someone in another workspace', () => 'outsider@other.example'],
    ['an unknown user ID', () => 'no-such-user'],
    [
      'a stopped bot',
      () => {
        exec(
          'UPDATE users SET bot_stopped_at = ? WHERE id = ?',
          AT,
          bot.user.id,
        )
        return bot.user.id
      },
    ],
  ])('refuses %s as not found', async (_, who) => {
    const response = await transfer(asPerson('owner'), { to: who() })

    expect(await refused(response)).toMatchObject({
      status: 404,
      code: 'skill_recipient_not_found',
    })
    expect(ownerOf().owner_user_id).toBe('owner')
    expect(transferAudits()).toEqual([])
  })
})

test('keeps the previous owner as a maintainer by default, and drops the new owner’s maintainer row', async () => {
  await transferred(await transfer(asPerson('owner'), { to: 'helper' }))

  expect(maintainerIds()).toEqual(['maintainer', 'owner'])
})

test('with keep_previous false the previous owner is not a maintainer', async () => {
  const body = await transferred(
    await transfer(asPerson('admin'), { to: 'helper', keep_previous: false }),
  )

  expect(body.kept_previous).toBe(false)
  expect(maintainerIds()).toEqual(['maintainer'])
  expect(body.maintainers.map((m) => m.id)).toEqual(['maintainer'])
})

test('moves GitHub following to the new owner, and a later commit is published under them', async () => {
  await transferred(await transfer(asPerson('owner'), { to: bot.user.email }))

  await followNewCommit()

  expect(versionAuthors()).toEqual(['owner', bot.user.id])
  expect(sourceState()).toEqual([{ commit_sha: SECOND, problem: null }])
})

test('a skill owned by a stopped bot stops updating and says its owner can no longer publish it', async () => {
  await transferred(await transfer(asPerson('owner'), { to: bot.user.email }))
  expect(await stopWorkspaceBot(db, people.admin, bot.user.id)).toEqual({
    kind: 'ok',
  })

  await followNewCommit()

  expect(versionAuthors()).toEqual(['owner'])
  expect(sourceState()).toEqual([
    { commit_sha: FIRST, problem: 'follower-lost-access' },
  ])
})

test('leaves every default that points at the skill, and its versions, in place', async () => {
  exec(
    'INSERT INTO workspace_skill_settings (workspace_id, default_skill_shareable_id, updated_at) VALUES (?, ?, ?)',
    'ws1',
    skillId,
    AT,
  )
  exec(
    'INSERT INTO project_default_skills (project_container_id, skill_shareable_id, set_at) VALUES (?, ?, ?)',
    'p',
    skillId,
    AT,
  )
  exec(
    'INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at) VALUES (?, ?, ?, ?)',
    'owner',
    'ws1',
    skillId,
    AT,
  )
  const defaults = () => [
    sqlRows(
      'SELECT default_skill_shareable_id AS id FROM workspace_skill_settings',
    ),
    sqlRows('SELECT skill_shareable_id AS id FROM project_default_skills'),
    sqlRows(
      'SELECT user_id, skill_shareable_id AS id FROM user_default_skills',
    ),
    sqlRows('SELECT id, number FROM versions WHERE shareable_id = ?', skillId),
  ]
  const before = defaults()

  await transferred(await transfer(asPerson('owner'), { to: bot.user.id }))

  expect(defaults()).toEqual(before)
  expect(before[0]).toEqual([{ id: skillId }])
})

test('records one audit event naming the skill, both owners, and whether the previous one stayed', async () => {
  await transferred(await transfer(asPerson('admin'), { to: 'member' }))

  expect(transferAudits()).toEqual([
    {
      actor_user_id: 'admin',
      subject_type: 'user',
      subject_id: 'member',
      payload: {
        name: 'notes',
        skill_id: skillId,
        from: 'owner@example.com',
        from_name: OWNER_NAME,
        from_user_id: 'owner',
        to: 'member@example.com',
        kept_previous: true,
      },
    },
  ])
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  expect(
    events.find((event) => event.action === 'skill.owner.transfer'),
  ).toMatchObject({
    subject: { id: 'member' },
    detail: {
      name: 'notes',
      from: 'owner@example.com',
      fromName: OWNER_NAME,
      to: 'member@example.com',
      keptPrevious: true,
    },
  })
})

test('transferring to the current owner, or twice to the same person, changes nothing and records one event', async () => {
  const toOwner = await transferred(
    await transfer(asPerson('admin'), { to: 'owner@example.com' }),
  )
  const first = await transferred(
    await transfer(asPerson('owner'), { to: 'member' }),
  )
  const again = await transferred(
    await transfer(asPerson('admin'), { to: 'MEMBER@example.com' }),
  )

  expect(toOwner).toMatchObject({ changed: false, owner: { id: 'owner' } })
  expect(first).toMatchObject({ changed: true, owner: { id: 'member' } })
  expect(again).toMatchObject({
    changed: false,
    owner: { id: 'member' },
    kept_previous: false,
  })
  expect(maintainerIds()).toEqual(['helper', 'maintainer', 'owner'])
  expect(transferAudits()).toHaveLength(1)
})

test('the new owner’s same-name publish adds a version to the transferred skill', async () => {
  const named = await publishFolder(asPerson('owner'), 'minutes')
  exec("UPDATE shareables SET visibility = 'workspace' WHERE id = ?", named.id)
  exec(
    "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES ('p-helper', 'p', 'helper@example.com', 'contributor', ?, ?)",
    AT,
    AT,
  )
  await transferred(
    await transfer(asPerson('owner'), { to: 'helper' }, named.id),
  )

  const byNewOwner = await publishFolder(asPerson('helper'), 'minutes')
  const byPreviousOwner = await publishFolder(asPerson('owner'), 'minutes')

  expect(byNewOwner).toMatchObject({ id: named.id, created: false })
  expect(byPreviousOwner.id).not.toBe(named.id)
  expect(byPreviousOwner.created).toBe(true)
})

describe('a skill in the owner’s own files', () => {
  let inboxSkill: string
  beforeEach(async () => {
    inboxSkill = (await publishFolder(asPerson('owner'), 'drafts', {})).id
    exec(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
      inboxSkill,
    )
  })

  test('moves into the new owner’s files, which are made if they have none', async () => {
    exec("DELETE FROM artifact_containers WHERE id = 'inbox-member'")

    await transferred(
      await transfer(asPerson('owner'), { to: 'member' }, inboxSkill),
    )

    const place = sqlRows<{ kind: string; owner_user_id: string }>(
      'SELECT kind, owner_user_id FROM artifact_containers WHERE id = ?',
      ownerOf(inboxSkill).container_id,
    )
    expect(ownerOf(inboxSkill).owner_user_id).toBe('member')
    expect(place).toEqual([{ kind: 'inbox', owner_user_id: 'member' }])
  })

  test('is refused for a bot, which owns skills only in projects', async () => {
    const response = await transfer(
      asPerson('owner'),
      { to: bot.user.id },
      inboxSkill,
    )

    expect(await refused(response)).toMatchObject({
      status: 409,
      code: 'skill_recipient_needs_project',
    })
    expect(ownerOf(inboxSkill).owner_user_id).toBe('owner')
  })
})

test('the admin’s transfer of a removed member’s files moves following to the recipient, and a later commit is published under them', async () => {
  exec(
    "UPDATE workspace_members SET status = 'removed' WHERE user_id = 'owner'",
  )

  expect(
    await transferRemovedMemberAssets(db, people.admin, 'owner', 'member'),
  ).toEqual({ kind: 'ok' })

  await followNewCommit()

  expect(ownerOf().owner_user_id).toBe('member')
  expect(versionAuthors()).toEqual(['owner', 'member'])
  expect(sourceState()).toEqual([{ commit_sha: SECOND, problem: null }])
})
