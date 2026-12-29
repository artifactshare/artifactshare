import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { botSessionUser, sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { SessionUser } from '~/lib/user'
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
import { createWorkspaceBot, stopWorkspaceBot } from '~/modules/membership'
import { saveProjectShareDefaults } from '~/modules/organize'
import { action } from '~/routes/api.cli.skills'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ selfUploadEnabled: true, hd: 'example.com' })
const SKILL = {
  'SKILL.md': '---\nname: notes\ndescription: Notes.\n---\n# A\n',
}
const SKILL_V2 = {
  'SKILL.md': '---\nname: notes\ndescription: Notes.\n---\n# B\n',
}

let db: Kysely<DB>
let bot: SessionUser
let agent: Extract<CliAuthority, { kind: 'agent' }>

beforeEach(async () => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, plan, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', 'team', '${AT}');
    UPDATE workspaces SET self_upload_enabled = 1 WHERE id = 'ws1';
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'u1@example.test', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES ('ws1', 'u1', 'owner', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, created_by_id, name, base_visibility,
      created_at, updated_at
    ) VALUES
      ('joined', 'ws1', 'project', 'u1', 'Joined', 'workspace', '${AT}', '${AT}'),
      ('other', 'ws1', 'project', 'u1', 'Other', 'workspace', '${AT}', '${AT}'),
      ('watched', 'ws1', 'project', 'u1', 'Watched', 'private', '${AT}', '${AT}');
  `)
  const made = await createWorkspaceBot(db, owner, {
    name: 'Skills CI',
    projectId: 'joined',
  })
  if (made.kind !== 'ok') throw new Error(made.kind)
  expect(
    await saveProjectShareDefaults(db, 'ws1', 'watched', owner, {
      addEntries: [{ email: made.email, role: 'viewer' }],
    }),
  ).toBe('ok')
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', made.botUserId)
    .executeTakeFirstOrThrow()
  bot = botSessionUser({
    id: made.botUserId,
    email: made.email,
    selfUploadEnabled: true,
    hd: 'example.com',
  })
  agent = {
    kind: 'agent',
    familyId: family.family_id,
    workspaceId: 'ws1',
    projectId: 'joined',
    projectNameSnapshot: 'Joined',
    agentProfileId: family.agent_profile_id!,
    ordinaryBot: true,
  }
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function publish(
  fields: Record<string, string>,
  as: { user: SessionUser; cliAuthority: CliAuthority | null },
  folder: Record<string, string> = SKILL,
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const [path, content] of Object.entries(folder))
    form.append('file', new File([content], path))
  return action({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ ...as, authSource: 'bearer' }),
    params: {},
  } as never)
}

const asBot = () => ({ user: bot, cliAuthority: agent })
const asOwner = () => ({ user: owner, cliAuthority: null })

async function published(response: Response) {
  expect(response.status).toBe(200)
  return SkillPublishResponseSchema.parse(await response.json())
}

async function errorCode(response: Response) {
  return ApiErrorResponseSchema.parse(await response.json()).error.code
}

function skills() {
  return sqliteRef
    .current!.prepare(
      `SELECT id, owner_user_id, container_id, visibility FROM shareables
        WHERE artifact_kind = 'skill' ORDER BY id`,
    )
    .all()
}

function versionCount(skillId: string) {
  return sqliteRef
    .current!.prepare(
      'SELECT COUNT(*) AS n FROM versions WHERE shareable_id = ?',
    )
    .get(skillId)
}

describe('a bot publishes a skill', () => {
  test('into a project it posts to, and owns the skill', async () => {
    const body = await published(
      await publish({ container_id: 'joined' }, asBot()),
    )
    expect(body).toMatchObject({ created: true, visibility: 'project' })
    expect(skills()).toEqual([
      {
        id: body.id,
        owner_user_id: bot.id,
        container_id: 'joined',
        visibility: 'project',
      },
    ])
  })

  test('a new version to its own skill with --to, and again by name', async () => {
    const first = await published(
      await publish({ container_id: 'joined' }, asBot()),
    )
    const byId = await published(
      await publish({ skill_id: first.id }, asBot(), SKILL_V2),
    )
    expect(byId).toMatchObject({ id: first.id, version_number: 2 })
    const unchanged = await published(
      await publish({ skill_id: first.id }, asBot(), SKILL_V2),
    )
    expect(unchanged).toMatchObject({ changed: false, version_number: 2 })
    const byName = await published(
      await publish({ container_id: 'joined' }, asBot()),
    )
    expect(byName).toMatchObject({ id: first.id, version_number: 3 })
    expect(versionCount(first.id)).toEqual({ n: 3 })
  })

  test.each([
    ['a project it is not in', 'other'],
    ['a project where it only views', 'watched'],
    ['a project that does not exist', 'missing'],
  ])('not into %s', async (_label, containerId) => {
    const response = await publish({ container_id: containerId }, asBot())
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('invalid-container')
    expect(skills()).toEqual([])
  })

  test.each([
    ['its home', {}, SKILL],
    [
      'a GitHub source',
      { container_id: 'joined', source: 'github:acme/skills/notes' },
      {},
    ],
  ])('not from %s', async (_label, fields, folder) => {
    const response = await publish(fields, asBot(), folder)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('scope-denied')
    expect(skills()).toEqual([])
  })

  test('not a version of a skill outside its projects', async () => {
    const theirs = await published(
      await publish({ container_id: 'other' }, asOwner()),
    )
    const response = await publish({ skill_id: theirs.id }, asBot(), SKILL_V2)
    expect(response.status).toBe(404)
    expect(versionCount(theirs.id)).toEqual({ n: 1 })
  })

  test("a version of a person's skill in its project only once it maintains that skill", async () => {
    const theirs = await published(
      await publish({ container_id: 'joined' }, asOwner()),
    )
    const refused = await publish({ skill_id: theirs.id }, asBot(), SKILL_V2)
    sqliteRef
      .current!.prepare(
        'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
      )
      .run(theirs.id, bot.id, owner.id, AT)
    const allowed = await published(
      await publish({ skill_id: theirs.id }, asBot(), SKILL_V2),
    )

    expect(refused.status).toBe(403)
    expect(await errorCode(refused)).toBe('skill_write_forbidden')
    expect(allowed).toMatchObject({ id: theirs.id, version_number: 2 })
    expect(versionCount(theirs.id)).toEqual({ n: 2 })
  })

  test('not after the bot is stopped', async () => {
    expect(await stopWorkspaceBot(db, owner, bot.id)).toMatchObject({
      kind: 'ok',
    })
    const response = await publish({ container_id: 'joined' }, asBot())
    expect(response.status).toBe(400)
    expect(skills()).toEqual([])
  })

  test('not with a revoked token, though the bot is still a member', async () => {
    const first = await published(
      await publish({ container_id: 'joined' }, asBot()),
    )
    await db
      .updateTable('cli_refresh_credentials')
      .set({ revoked_at: AT })
      .where('family_id', '=', agent.familyId)
      .execute()
    const created = await publish({ container_id: 'joined' }, asBot(), {
      'SKILL.md': '---\nname: other\ndescription: Other.\n---\n# A\n',
    })
    expect(created.status).toBe(400)
    const version = await publish({ skill_id: first.id }, asBot(), SKILL_V2)
    expect(version.status).toBe(404)
    expect(skills()).toHaveLength(1)
    expect(versionCount(first.id)).toEqual({ n: 1 })
  })
})

test('a publisher credential still cannot publish a skill', async () => {
  const response = await publish(
    { container_id: 'joined' },
    {
      user: owner,
      cliAuthority: {
        kind: 'publisher',
        familyId: 'family-p',
        workspaceId: 'ws1',
        publisherClientId: 'client',
        publisherClientName: 'Client',
      },
    },
  )
  expect(response.status).toBe(403)
  expect(await errorCode(response)).toBe('scope-denied')
  expect(skills()).toEqual([])
})
