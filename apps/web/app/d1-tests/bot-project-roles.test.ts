import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: {
    get DB() {
      return database
    },
    BUCKET: {
      delete: async () => {},
      get: async () => null,
      put: async () => {},
      list: async () => ({ objects: [], truncated: false }),
    },
    ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy',
  },
}))

import { createDb } from '../services/db.server'
import { uploadShareable } from '../modules/publish'
import type { Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { DB } from '~/types/db'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: '../sandbox/wrangler.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-12-01T00:00:00.000Z'
const BASELINE = '0055_d1_name_cutover_clean_rebuild_v2.sql'
const BACKFILL = '0142_bot_destination_audience.sql'
const OWNERS = '0152_bot_owners.sql'

async function runSql(source: string, keepPragma = true) {
  await database.batch(
    unstable_splitSqlQuery(source)
      .filter((statement) => keepPragma || !/^\s*PRAGMA/iu.test(statement))
      .map((statement) => database.prepare(statement)),
  )
}

async function migrate(include: (name: string) => boolean) {
  await runSql(
    readFileSync(
      new URL(`../../db/baselines/${BASELINE}`, import.meta.url),
      'utf8',
    ),
    false,
  )
  for (const name of readdirSync(
    new URL('../../db/migrations/', import.meta.url),
  ).sort()) {
    if (name <= BASELINE || !name.endsWith('.sql') || !include(name)) continue
    await runSql(
      readFileSync(
        new URL(`../../db/migrations/${name}`, import.meta.url),
        'utf8',
      ),
    )
  }
}

beforeAll(async () => {
  await server.listen()
  database = (await worker.getEnv()).DB
  await migrate(() => true)
})

afterAll(async () => {
  await server.close()
})

async function seedWorkspace(prefix: string) {
  const owner = `${prefix}-owner`
  const ws = `${prefix}-ws`
  await database.batch([
    database
      .prepare(
        "INSERT INTO workspaces (id, name, plan, created_at) VALUES (?, ?, 'team', ?)",
      )
      .bind(ws, prefix, at),
    database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, ?, ?, ?, ?, 'human')",
      )
      .bind(owner, `${prefix}@example.com`, prefix, at, at, ws),
    database
      .prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'owner', 'active', ?, ?)",
      )
      .bind(ws, owner, at, at),
  ])
  return { id: owner, workspaceId: ws, email: `${prefix}@example.com` }
}

async function seedProject(
  prefix: string,
  name: string,
  base: 'workspace' | 'private',
) {
  await database
    .prepare(
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES (?, ?, 'project', ?, ?, ?, ?, ?)",
    )
    .bind(
      `${prefix}-${name}`,
      `${prefix}-ws`,
      name,
      base,
      `${prefix}-owner`,
      at,
      at,
    )
    .run()
  return `${prefix}-${name}`
}

function sessionUser(user: {
  id: string
  workspaceId: string
  email: string
  kind: 'human' | 'bot'
}) {
  return {
    ...user,
    emailVerified: true,
    hd: 'example.com',
    name: user.id,
    image: null,
    msTenantId: null,
    locale: 'en' as const,
  }
}

async function audience(projectId: string, email: string) {
  return (
    await database
      .prepare(
        'SELECT role FROM project_share_defaults WHERE project_container_id = ? AND lower(email) = lower(?)',
      )
      .bind(projectId, email)
      .all<{ role: string }>()
  ).results.map((row) => row.role)
}

async function saveAudience(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string; email: string },
  projectId: string,
  payload: {
    addEntries?: { email: string; role: 'viewer' | 'contributor' }[]
    roleChanges?: { email: string; role: 'viewer' | 'contributor' }[]
    removeEmails?: string[]
  },
) {
  const { saveProjectShareDefaults } = await import('~/modules/organize')
  return saveProjectShareDefaults(
    db,
    actor.workspaceId,
    projectId,
    { ...actor, emailVerified: true },
    payload,
  )
}

test('a new bot gets a Can post audience row on its own project and nothing on the other workspace projects', async () => {
  const { createWorkspaceBot } = await import('~/modules/membership')
  const prefix = 'grant'
  const actor = await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const second = await seedProject(prefix, 'second', 'workspace')
  const closed = await seedProject(prefix, 'closed', 'private')
  const db = createDb(database)
  const bot = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: open,
  })
  if (bot.kind !== 'ok') throw new Error(bot.kind)
  expect(await audience(open, bot.email)).toEqual(['contributor'])
  for (const project of [second, closed])
    expect(await audience(project, bot.email), project).toEqual([])
  await db.destroy()
})

test('a Can post role in another project lets the bot post there until an admin removes it', async () => {
  const { createWorkspaceBot, listWorkspaceBots, removeBotProjectRole } =
    await import('~/modules/membership')
  const { isAgentPublishableDestination } = await import('../modules/access')
  const prefix = 'update'
  const actor = await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const added = await seedProject(prefix, 'added', 'private')
  const db = createDb(database)
  const created = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: open,
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', created.botUserId)
    .executeTakeFirstOrThrow()
  const authority: Extract<CliAuthority, { kind: 'agent' }> = {
    kind: 'agent',
    ordinaryBot: true,
    familyId: family.family_id,
    workspaceId: actor.workspaceId,
    projectId: open,
    projectNameSnapshot: 'open',
    agentProfileId: family.agent_profile_id!,
  }
  const bot = sessionUser({
    id: created.botUserId,
    workspaceId: actor.workspaceId,
    email: created.email,
    kind: 'bot',
  })
  expect(await isAgentPublishableDestination(db, bot, authority, added)).toBe(
    false,
  )
  expect(
    await saveAudience(db, actor, added, {
      addEntries: [{ email: created.email, role: 'contributor' }],
    }),
  ).toBe('ok')
  expect(await audience(added, created.email)).toEqual(['contributor'])
  expect(await isAgentPublishableDestination(db, bot, authority, added)).toBe(
    true,
  )
  expect((await listWorkspaceBots(db, actor))[0]!.projectRoles).toEqual([
    { id: added, name: 'added', role: 'contributor', archived: false },
    { id: open, name: 'open', role: 'contributor', archived: false },
  ])
  expect(
    await removeBotProjectRole(db, actor, {
      botUserId: created.botUserId,
      projectId: added,
    }),
  ).toEqual({ kind: 'ok' })
  expect(await audience(added, created.email)).toEqual([])
  expect(await isAgentPublishableDestination(db, bot, authority, added)).toBe(
    false,
  )
  expect(await isAgentPublishableDestination(db, bot, authority, open)).toBe(
    true,
  )
  await db.destroy()
})

test('a bot reads, lists, finds, comments on and posts to exactly the projects where it holds a role, and never a project it reaches only as a workspace member', async () => {
  const { createWorkspaceBot } = await import('~/modules/membership')
  const { authorizeAgentArtifactRead, isAgentPublishableDestination } =
    await import('../modules/access')
  const { loadCommentAccess } = await import('../modules/comment')
  const { listAgentReadableArtifacts } =
    await import('../services/cli/cli-artifacts.server')
  const { discoverCandidates } =
    await import('../services/search/search-discovery.server')
  const prefix = 'scoped'
  const actor = await seedWorkspace(prefix)
  const owner = sessionUser({ ...actor, kind: 'human' })
  const projects = {
    destination: await seedProject(prefix, 'destination', 'workspace'),
    downgraded: await seedProject(prefix, 'downgraded', 'workspace'),
    viewed: await seedProject(prefix, 'viewed', 'private'),
    open: await seedProject(prefix, 'open', 'workspace'),
    closed: await seedProject(prefix, 'closed', 'private'),
  }
  const db = createDb(database)
  const created = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: projects.destination,
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  await database.batch([
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES (?, ?, ?, 'viewer', ?, ?)",
      )
      .bind(`${prefix}-downgraded`, projects.downgraded, created.email, at, at),
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES (?, ?, ?, 'viewer', ?, ?)",
      )
      .bind(`${prefix}-viewer`, projects.viewed, created.email, at, at),
  ])
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', created.botUserId)
    .executeTakeFirstOrThrow()
  const authority: Extract<CliAuthority, { kind: 'agent' }> = {
    kind: 'agent',
    ordinaryBot: true,
    familyId: family.family_id,
    workspaceId: actor.workspaceId,
    projectId: projects.destination,
    projectNameSnapshot: 'destination',
    agentProfileId: family.agent_profile_id!,
  }
  const bot = sessionUser({
    id: created.botUserId,
    workspaceId: actor.workspaceId,
    email: created.email,
    kind: 'bot',
  })
  const files = new Map<string, string>()
  for (const [name, projectId] of Object.entries(projects))
    for (const visibility of ['workspace', 'project'] as const) {
      const uploaded = await uploadShareable(db, owner, {
        createdVia: 'web',
        file: new File(['<p>Report</p>'], `${name}.html`, {
          type: 'text/html',
        }),
        visibility,
        grantEmails: [],
        containerId: projectId,
      })
      if (uploaded.kind !== 'ok') throw new Error(uploaded.kind)
      files.set(`${name} ${visibility}`, uploaded.id)
    }
  const readable = ['destination', 'downgraded', 'viewed']
  const expected = [...files.keys()]
    .filter((key) => readable.includes(key.split(' ')[0]!))
    .sort()
  const opened: string[] = []
  const commented: string[] = []
  for (const [key, id] of files) {
    const read = await authorizeAgentArtifactRead(db, bot, authority, id)
    if (read.kind !== 'authorized') continue
    opened.push(key)
    if (
      (await loadCommentAccess(db, bot, id, read.authorization))
        ?.shareableId === id
    )
      commented.push(key)
  }
  expect(opened.sort()).toEqual(expected)
  expect(commented.sort()).toEqual(expected)
  const keyOf = new Map([...files].map(([key, id]) => [id, key]))
  const listed = await listAgentReadableArtifacts(db, bot, authority, {
    baseUrl: 'https://example.com',
  })
  if (listed.kind !== 'ok') throw new Error(listed.kind)
  expect(
    listed.data.artifacts.map((item) => keyOf.get(item.id)).sort(),
  ).toEqual(expected)
  const found = await discoverCandidates(db, {
    viewerUserId: bot.id,
    workspaceId: actor.workspaceId,
    candidateIds: [...files.values()],
    credentialScope: authority,
  })
  expect(found.map((item) => keyOf.get(item.id)).sort()).toEqual(expected)
  const posting: string[] = []
  for (const [name, projectId] of Object.entries(projects))
    if (await isAgentPublishableDestination(db, bot, authority, projectId))
      posting.push(name)
  expect(posting).toEqual(['destination'])
  await db.destroy()
})

test('a view-only role lets a bot read but not post, and an admin takes it away again', async () => {
  const { createWorkspaceBot, listWorkspaceBots, removeBotProjectRole } =
    await import('~/modules/membership')
  const { isAgentPublishableDestination } = await import('../modules/access')
  const prefix = 'viewer'
  const actor = await seedWorkspace(prefix)
  const home = await seedProject(prefix, 'home', 'workspace')
  const handbook = await seedProject(prefix, 'handbook', 'private')
  const wiki = await seedProject(prefix, 'wiki', 'workspace')
  const db = createDb(database)
  const created = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: home,
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  const roles = async () =>
    (await listWorkspaceBots(db, actor))[0]!.projectRoles
  expect(await roles()).toEqual([
    { id: home, name: 'home', role: 'contributor', archived: false },
  ])
  for (const project of [handbook, wiki])
    expect(
      await saveAudience(db, actor, project, {
        addEntries: [{ email: created.email, role: 'viewer' }],
      }),
      project,
    ).toBe('ok')
  expect(await roles()).toEqual([
    { id: handbook, name: 'handbook', role: 'viewer', archived: false },
    { id: home, name: 'home', role: 'contributor', archived: false },
    { id: wiki, name: 'wiki', role: 'viewer', archived: false },
  ])
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', created.botUserId)
    .executeTakeFirstOrThrow()
  const authority: Extract<CliAuthority, { kind: 'agent' }> = {
    kind: 'agent',
    ordinaryBot: true,
    familyId: family.family_id,
    workspaceId: actor.workspaceId,
    projectId: home,
    projectNameSnapshot: 'home',
    agentProfileId: family.agent_profile_id!,
  }
  const bot = sessionUser({
    id: created.botUserId,
    workspaceId: actor.workspaceId,
    email: created.email,
    kind: 'bot',
  })
  for (const project of [handbook, wiki])
    expect(
      await isAgentPublishableDestination(db, bot, authority, project),
      project,
    ).toBe(false)
  expect(
    await removeBotProjectRole(db, actor, {
      botUserId: created.botUserId,
      projectId: handbook,
    }),
  ).toEqual({ kind: 'ok' })
  expect(await audience(handbook, created.email)).toEqual([])
  expect(await roles()).toEqual([
    { id: home, name: 'home', role: 'contributor', archived: false },
    { id: wiki, name: 'wiki', role: 'viewer', archived: false },
  ])
  expect(await audience(home, created.email)).toEqual(['contributor'])
  await db.destroy()
})

test("a bot's CLI list call reads no more D1 rows than a person's agent token listing the same artifacts", async () => {
  const { createWorkspaceBot } = await import('~/modules/membership')
  const { listAgentReadableArtifacts } =
    await import('../services/cli/cli-artifacts.server')
  const prefix = 'rows'
  const actor = await seedWorkspace(prefix)
  const owner = sessionUser({ ...actor, kind: 'human' })
  const projects = [
    await seedProject(prefix, 'open', 'workspace'),
    await seedProject(prefix, 'second', 'workspace'),
    await seedProject(prefix, 'closed', 'private'),
    await seedProject(prefix, 'other', 'private'),
  ]
  let rowsRead = 0
  const measured = new Proxy(database, {
    get(target, property) {
      if (property !== 'prepare') {
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      }
      return (query: string) => {
        const observe = (statement: D1PreparedStatement): D1PreparedStatement =>
          new Proxy(statement, {
            get(inner, key) {
              if (key === 'bind')
                return (...values: unknown[]) => observe(inner.bind(...values))
              if (key === 'all')
                return async () => {
                  const result = await inner.all()
                  rowsRead += result.meta.rows_read
                  return result
                }
              const value = Reflect.get(inner, key)
              return typeof value === 'function' ? value.bind(inner) : value
            },
          })
        return observe(target.prepare(query))
      }
    },
  })
  const db = createDb(database)
  const created = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: projects[0]!,
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  for (const projectId of projects.slice(1))
    await database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES (?, ?, ?, 'contributor', ?, ?)",
      )
      .bind(`${projectId}-bot`, projectId, created.email, at, at)
      .run()
  for (const projectId of projects)
    for (let i = 0; i < 15; i++) {
      const uploaded = await uploadShareable(db, owner, {
        createdVia: 'web',
        file: new File(['<p>Report</p>'], `report-${i}.html`, {
          type: 'text/html',
        }),
        visibility: i % 2 ? 'workspace' : 'project',
        grantEmails: [],
        containerId: projectId,
      })
      if (uploaded.kind !== 'ok') throw new Error(uploaded.kind)
    }
  for (const projectId of projects.slice(2))
    await database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES (?, ?, ?, 'viewer', ?, ?)",
      )
      .bind(`${projectId}-owner`, projectId, actor.email, at, at)
      .run()
  const family = await db
    .selectFrom('cli_family_authorities')
    .selectAll()
    .where('user_id', '=', created.botUserId)
    .executeTakeFirstOrThrow()
  const agentToken = {
    kind: 'agent',
    workspaceId: actor.workspaceId,
    projectId: projects[0]!,
    projectNameSnapshot: 'open',
  } as const
  const listers = {
    person: {
      user: owner,
      authority: {
        ...agentToken,
        familyId: `${prefix}-person-family`,
        agentProfileId: `${prefix}-person-profile`,
      },
    },
    bot: {
      user: sessionUser({
        id: created.botUserId,
        workspaceId: actor.workspaceId,
        email: created.email,
        kind: 'bot',
      }),
      authority: {
        ...agentToken,
        ordinaryBot: true,
        familyId: family.family_id,
        agentProfileId: family.agent_profile_id!,
      },
    },
  }
  const measuredDb = createDb(measured)
  const reads: Record<string, { rows: number; listed: string[] }> = {}
  for (const [name, { user, authority }] of Object.entries(listers)) {
    rowsRead = 0
    const listed = await listAgentReadableArtifacts(
      measuredDb,
      user,
      authority,
      { baseUrl: 'https://example.com' },
    )
    if (listed.kind !== 'ok') throw new Error(listed.kind)
    reads[name] = {
      rows: rowsRead,
      listed: listed.data.artifacts.map((item) => item.id),
    }
  }
  console.info(
    'cli_list_d1_rows_read',
    JSON.stringify({
      person: reads.person!.rows,
      bot: reads.bot!.rows,
      listed: reads.bot!.listed.length,
    }),
  )
  expect(reads.bot!.listed).toHaveLength(50)
  expect(reads.bot!.listed).toEqual(reads.person!.listed)
  expect(reads.person!.rows).toBeGreaterThan(0)
  expect(reads.bot!.rows).toBeLessThanOrEqual(reads.person!.rows)
  await measuredDb.destroy()
  await db.destroy()
})

test('a project manager who is not an admin issues bots that post or only view in that project and nowhere else, then takes a new token and stops them', async () => {
  const {
    createWorkspaceBot,
    listProjectBots,
    reissueWorkspaceBotCredential,
    stopWorkspaceBot,
  } = await import('~/modules/membership')
  const { isAgentPublishableDestination } = await import('../modules/access')
  const prefix = 'issued'
  const owner = await seedWorkspace(prefix)
  const team = await seedProject(prefix, 'team', 'workspace')
  const other = await seedProject(prefix, 'other', 'workspace')
  const manager = {
    id: `${prefix}-manager`,
    workspaceId: owner.workspaceId,
    email: `${prefix}-manager@example.com`,
  }
  await database.batch([
    database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, 'Manager', ?, ?, ?, 'human')",
      )
      .bind(manager.id, manager.email, at, at, manager.workspaceId),
    database
      .prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)",
      )
      .bind(manager.workspaceId, manager.id, at, at),
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at) VALUES (?, ?, ?, 'manager', ?, ?, ?)",
      )
      .bind(`${prefix}-grant`, team, manager.email, owner.id, at, at),
  ])
  const db = createDb(database)
  const poster = await createWorkspaceBot(db, manager, {
    name: 'Poster',
    projectId: team,
    role: 'contributor',
  })
  const reader = await createWorkspaceBot(db, manager, {
    name: 'Reader',
    projectId: team,
    role: 'viewer',
  })
  if (poster.kind !== 'ok') throw new Error(poster.kind)
  if (reader.kind !== 'ok') throw new Error(reader.kind)
  expect(await audience(team, poster.email)).toEqual(['contributor'])
  expect(await audience(team, reader.email)).toEqual(['viewer'])
  expect(
    (await listProjectBots(db, manager, team))?.map((bot) => bot.name).sort(),
  ).toEqual(['Poster', 'Reader'])
  for (const [created, canPost] of [
    [poster, true],
    [reader, false],
  ] as const) {
    const family = await db
      .selectFrom('cli_family_authorities')
      .selectAll()
      .where('user_id', '=', created.botUserId)
      .executeTakeFirstOrThrow()
    const authority: Extract<CliAuthority, { kind: 'agent' }> = {
      kind: 'agent',
      ordinaryBot: true,
      familyId: family.family_id,
      workspaceId: manager.workspaceId,
      projectId: team,
      projectNameSnapshot: 'team',
      agentProfileId: family.agent_profile_id!,
    }
    const bot = sessionUser({
      id: created.botUserId,
      workspaceId: manager.workspaceId,
      email: created.email,
      kind: 'bot',
    })
    expect(
      await isAgentPublishableDestination(db, bot, authority, team),
      created.email,
    ).toBe(canPost)
    expect(await isAgentPublishableDestination(db, bot, authority, other)).toBe(
      false,
    )
  }
  expect(
    (await reissueWorkspaceBotCredential(db, manager, poster.botUserId)).kind,
  ).toBe('ok')
  expect(await stopWorkspaceBot(db, manager, reader.botUserId)).toEqual({
    kind: 'ok',
  })
  const audit = await database
    .prepare(
      "SELECT actor_user_id FROM activities WHERE type = 'bot.create' AND subject_id = ?",
    )
    .bind(poster.botUserId)
    .first<{ actor_user_id: string }>()
  expect(audit).toEqual({ actor_user_id: manager.id })
  await db.destroy()
})

test('a bot stops 30 days after the notice that its owner left, and not before', async () => {
  const { createWorkspaceBot, runBotInventory } =
    await import('~/modules/membership')
  const prefix = 'ownerleft'
  const owner = await seedWorkspace(prefix)
  const project = await seedProject(prefix, 'team', 'workspace')
  const admin = `${prefix}-admin`
  await database.batch([
    database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, 'Admin', ?, ?, ?, 'human')",
      )
      .bind(admin, `${admin}@example.com`, at, at, owner.workspaceId),
    database
      .prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'admin', 'active', ?, ?)",
      )
      .bind(owner.workspaceId, admin, at, at),
  ])
  const db = createDb()
  const created = await createWorkspaceBot(db, owner, {
    name: 'Reports',
    projectId: project,
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  expect(
    (
      await database
        .prepare('SELECT owner_user_id FROM bot_owners WHERE bot_user_id = ?')
        .bind(created.botUserId)
        .first<{ owner_user_id: string | null }>()
    )?.owner_user_id,
  ).toBe(owner.id)

  const sent: string[] = []
  const run = (days: number) =>
    runBotInventory(db, {
      now: new Date(Date.parse(at) + days * 24 * 60 * 60 * 1000),
      origin: 'https://artifactshare.com',
      sendEmail: async (message) => {
        sent.push(message.to)
      },
    })
  const stoppedAt = async () =>
    (
      await database
        .prepare('SELECT bot_stopped_at FROM users WHERE id = ?')
        .bind(created.botUserId)
        .first<{ bot_stopped_at: string | null }>()
    )?.bot_stopped_at ?? null

  await run(1)
  expect(sent).toEqual([])

  await database
    .prepare(
      "UPDATE workspace_members SET status = 'removed', removed_at = ? WHERE workspace_id = ? AND user_id = ?",
    )
    .bind(at, owner.workspaceId, owner.id)
    .run()
  await run(2)
  expect(sent).toEqual([`${admin}@example.com`])
  expect(await stoppedAt()).toBeNull()

  await run(31)
  expect(await stoppedAt()).toBeNull()

  await run(33)
  expect(await stoppedAt()).not.toBeNull()
  expect(
    (
      await database
        .prepare(
          "SELECT payload FROM activities WHERE type = 'bot.stop' AND subject_id = ?",
        )
        .bind(created.botUserId)
        .first<{ payload: string }>()
    )?.payload,
  ).toBe(JSON.stringify({ name: 'Reports', reason: 'owner-left' }))
  await db.destroy()
})

test('the backfill gives every ordinary bot a Can post audience row on each destination it lacks one on, and running it again changes nothing', async () => {
  await server.reset()
  database = (await worker.getEnv()).DB
  await migrate((name) => name < BACKFILL)
  const prefix = 'backfill'
  await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const closed = await seedProject(prefix, 'closed', 'private')
  const viewed = await seedProject(prefix, 'viewed', 'workspace')
  const kinds = ['ordinary', 'revoked', 'human'] as const
  for (const kind of kinds) {
    await database.batch([
      database
        .prepare(
          "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 'backfill-ws', ?, ?)",
        )
        .bind(
          kind,
          kind === 'ordinary'
            ? 'Ordinary@Bots.ArtifactShare.invalid'
            : `${kind}@bots.artifactshare.invalid`,
          kind,
          kind === 'human' ? 'human' : 'bot',
          at,
          at,
        ),
      database
        .prepare(
          "INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES (?, ?, 'backfill-ws', ?)",
        )
        .bind(`${kind}-profile`, kind, at),
    ])
    await database
      .prepare(
        "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, project_id, project_name_snapshot, agent_profile_id, status, created_at, updated_at) VALUES (?, ?, 'agent', 'backfill-ws', ?, 'open', ?, ?, ?, ?)",
      )
      .bind(
        kind,
        kind,
        open,
        `${kind}-profile`,
        kind === 'revoked' ? 'revoked' : 'active',
        at,
        at,
      )
      .run()
  }
  const destinationAt = '2026-11-01T00:00:00.000Z'
  for (const family of ['ordinary', 'revoked'])
    for (const project of [open, closed, viewed])
      await database
        .prepare(
          'INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES (?, ?, ?, ?)',
        )
        .bind(family, project, project, destinationAt)
        .run()
  await database.batch([
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES ('closed-row', ?, 'ordinary@bots.artifactshare.invalid', 'contributor', ?, ?)",
      )
      .bind(closed, at, at),
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES ('viewed-row', ?, 'ordinary@bots.artifactshare.invalid', 'viewer', ?, ?)",
      )
      .bind(viewed, at, at),
  ])
  const source = readFileSync(
    new URL(`../../db/migrations/${BACKFILL}`, import.meta.url),
    'utf8',
  )
  const snapshot = async () =>
    (
      await database
        .prepare(
          'SELECT id, project_container_id, email, role, display_name, created_by_id, created_at, updated_at FROM project_share_defaults ORDER BY project_container_id, email',
        )
        .all<Record<string, unknown>>()
    ).results
  await runSql(source)
  const after = await snapshot()
  expect(after.map(({ id: _id, ...row }) => row)).toEqual([
    {
      project_container_id: closed,
      email: 'ordinary@bots.artifactshare.invalid',
      role: 'contributor',
      display_name: null,
      created_by_id: null,
      created_at: at,
      updated_at: at,
    },
    {
      project_container_id: open,
      email: 'Ordinary@Bots.ArtifactShare.invalid',
      role: 'contributor',
      display_name: 'ordinary',
      created_by_id: null,
      created_at: destinationAt,
      updated_at: destinationAt,
    },
    {
      project_container_id: viewed,
      email: 'ordinary@bots.artifactshare.invalid',
      role: 'viewer',
      display_name: null,
      created_by_id: null,
      created_at: at,
      updated_at: at,
    },
  ])
  await runSql(source)
  expect(await snapshot()).toEqual(after)
})

test('the owner backfill reads project_bots, then the bot.create record, and leaves the rest ownerless', async () => {
  await server.reset()
  database = (await worker.getEnv()).DB
  await migrate((name) => name < OWNERS)
  const prefix = 'owners'
  await seedWorkspace(prefix)
  const project = await seedProject(prefix, 'team', 'workspace')
  for (const person of ['issuer', 'maker'] as const)
    await database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES (?, ?, 1, ?, 'human', ?, ?, ?)",
      )
      .bind(person, `${person}@example.com`, person, `${prefix}-ws`, at, at)
      .run()
  for (const bot of ['issued', 'made', 'orphan', 'made-by-gone'] as const)
    await database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES (?, ?, 1, ?, 'bot', ?, ?, ?)",
      )
      .bind(
        bot,
        `${bot}@bots.artifactshare.invalid`,
        bot,
        `${prefix}-ws`,
        at,
        at,
      )
      .run()
  await database
    .prepare(
      'INSERT INTO project_bots (bot_user_id, project_id, issued_by_id, created_at) VALUES (?, ?, ?, ?)',
    )
    .bind('issued', project, 'issuer', at)
    .run()
  for (const [bot, actor] of [
    ['issued', 'maker'],
    ['made', 'maker'],
    ['made-by-gone', 'vanished'],
  ] as const)
    await database
      .prepare(
        "INSERT INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, created_at) VALUES (?, ?, 'bot.create', ?, 'user', ?, ?)",
      )
      .bind(`${bot}-create`, `${prefix}-ws`, actor, bot, at)
      .run()

  await runSql(
    readFileSync(
      new URL(`../../db/migrations/${OWNERS}`, import.meta.url),
      'utf8',
    ),
  )
  expect(
    (
      await database
        .prepare(
          'SELECT bot_user_id, owner_user_id, owner_left_notice_at FROM bot_owners ORDER BY bot_user_id',
        )
        .all<Record<string, unknown>>()
    ).results,
  ).toEqual([
    {
      bot_user_id: 'issued',
      owner_user_id: 'issuer',
      owner_left_notice_at: null,
    },
    { bot_user_id: 'made', owner_user_id: 'maker', owner_left_notice_at: null },
    {
      bot_user_id: 'made-by-gone',
      owner_user_id: null,
      owner_left_notice_at: null,
    },
    { bot_user_id: 'orphan', owner_user_id: null, owner_left_notice_at: null },
  ])
  expect(
    (
      await database
        .prepare("SELECT * FROM pragma_table_info('bot_inventory')")
        .all<{ name: string }>()
    ).results.map((column) => column.name),
  ).toEqual(['bot_user_id', 'last_used_at', 'unused_notice_at'])
})
