import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createD1MockFromSqliteRef } from '~/test/sqlite-fixture'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))
const backgroundWork = vi.hoisted(() => [] as Promise<unknown>[])

vi.mock('cloudflare:workers', () => ({
  env: { DB: createD1MockFromSqliteRef(sqliteRef) },
  waitUntil: (promise: Promise<unknown>) => {
    backgroundWork.push(promise)
  },
}))

const {
  resolveCliAuthorityBySessionToken: ordinaryResolve,
  resolveCliAuthorityIdentifiers,
} = await import('./cli-authority.server')

// Exercise both projections for every existing policy/diagnostic scenario.
async function resolveCliAuthorityBySessionToken(token: string) {
  const ordinary = await ordinaryResolve(token)
  const prepare = vi.spyOn(sqliteRef.current!, 'prepare')
  const identifiers = await resolveCliAuthorityIdentifiers(token)
  const statements = prepare.mock.calls.map(([query]) => query)
  prepare.mockRestore()
  if (!ordinary || ordinary === 'denied') expect(identifiers).toBe(ordinary)
  else
    expect(identifiers).toEqual({
      kind: ordinary.kind,
      workspaceId: 'workspaceId' in ordinary ? ordinary.workspaceId : null,
      agentProfileId:
        'agentProfileId' in ordinary ? ordinary.agentProfileId : null,
      publisherClientId:
        'publisherClientId' in ordinary
          ? (ordinary.publisherClientId ?? null)
          : null,
    })
  expect(JSON.stringify(identifiers)).not.toMatch(
    /Agent output|Bot output|projectNameSnapshot|publisherClientName|externalWorkspaceId|approvedProjects/,
  )
  expect(statements.join('\n')).not.toMatch(
    /select[^;]*"publisher_clients"\."name"/i,
  )
  expect(statements.join('\n')).not.toMatch(/from "bot_destination_projects"/i)
  return ordinary
}

describe('CLI authority resolution', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
    sqlite
      .prepare(
        `INSERT INTO sessions (
          id, user_id, token, expires_at, ip_address, user_agent, created_at, updated_at
        ) VALUES ('s1', 'u1', 'ass_test', '2099-01-01T00:00:00.000Z', NULL,
          'artifactshare-cli-device', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
  })

  test.each([
    "UPDATE cli_session_authorities SET kind = 'unknown'",
    "UPDATE cli_session_authorities SET kind = 'bootstrap', preset = 'unknown', expires_at = '2099-01-01T00:00:00.000Z'",
    "UPDATE cli_family_authorities SET preset = 'unknown'",
  ])('denies malformed persisted authority: %s', async (mutation) => {
    seedAgentAuthority(sqlite)
    sqlite.exec('PRAGMA ignore_check_constraints = ON')
    try {
      sqlite.exec(mutation)
    } finally {
      sqlite.exec('PRAGMA ignore_check_constraints = OFF')
    }
    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toBeNull()
  })

  test('keeps a legacy session unrestricted during dual-write rollout', async () => {
    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toEqual({ kind: 'unrestricted' })
  })

  test('resolves an active agent family from its session', async () => {
    seedAgentAuthority(sqlite)

    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toEqual({
      kind: 'agent',
      familyId: 'family-1',
      workspaceId: 'ws1',
      projectId: 'project-1',
      projectNameSnapshot: 'Agent output',
      agentProfileId: 'agent-1',
    })
  })

  test('fails closed for revoked or structurally incomplete authority', async () => {
    seedAgentAuthority(sqlite)
    sqlite
      .prepare(
        "UPDATE cli_family_authorities SET status = 'revoked' WHERE family_id = 'family-1'",
      )
      .run()
    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toBeNull()

    sqlite
      .prepare(
        "UPDATE cli_family_authorities SET status = 'active', project_name_snapshot = NULL WHERE family_id = 'family-1'",
      )
      .run()
    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toBeNull()
  })

  test.each([null, '', 'valid name'])(
    'name validity parity for %s without selecting name values',
    async (name) => {
      seedAgentAuthority(sqlite)
      sqlite
        .prepare('UPDATE cli_family_authorities SET project_name_snapshot = ?')
        .run(name)
      const result = await resolveCliAuthorityBySessionToken('ass_test')
      expect(result === null).toBe(!name)
    },
  )

  test('publisher projection preserves live-family decisions and ordinary display fields', async () => {
    sqlite.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,status,created_at,updated_at) VALUES ('ws1','u1','owner','active','2026-01-01','2026-01-01');
      INSERT INTO publisher_clients(id,user_id,workspace_id,name,created_at) VALUES ('publisher','u1','ws1','Publisher display name','2026-01-01');
      INSERT INTO cli_family_authorities(family_id,user_id,preset,workspace_id,publisher_client_id,status,created_at,updated_at) VALUES ('publisher-family','u1','publisher','ws1','publisher','active','2026-01-01','2026-01-01');
      INSERT INTO cli_refresh_credentials(id,user_id,token_hash,family_id,expires_at,created_at) VALUES ('publisher-refresh','u1','synthetic-hash','publisher-family','2099-01-01','2026-01-01');
      INSERT INTO cli_session_authorities(session_id,family_id,kind,preset,workspace_id,publisher_client_id,bearer_only,created_at) VALUES ('s1','publisher-family','family','publisher','ws1','publisher',1,'2026-01-01');`)
    expect(await resolveCliAuthorityBySessionToken('ass_test')).toEqual({
      kind: 'publisher',
      familyId: 'publisher-family',
      workspaceId: 'ws1',
      publisherClientId: 'publisher',
      publisherClientName: 'Publisher display name',
    })
    sqlite.exec("UPDATE cli_refresh_credentials SET revoked_at='2026-01-01'")
    expect(await resolveCliAuthorityBySessionToken('ass_test')).toBe('denied')
    sqlite.exec(
      "UPDATE cli_refresh_credentials SET revoked_at=NULL, expires_at='2000-01-01'",
    )
    expect(await resolveCliAuthorityBySessionToken('ass_test')).toBe('denied')
    sqlite.exec(
      "UPDATE cli_refresh_credentials SET expires_at='2099-01-01'; UPDATE cli_family_authorities SET status='superseded'",
    )
    expect(await resolveCliAuthorityBySessionToken('ass_test')).toBe('denied')
  })

  test('fails closed for an agent authority detached from its project', async () => {
    seedAgentAuthority(sqlite)
    // Project deletion sets project_id to NULL on non-live agent authorities;
    // such an authority must not resolve, so it can perform no operation.
    sqlite
      .prepare(
        "UPDATE cli_family_authorities SET project_id = NULL WHERE family_id = 'family-1'",
      )
      .run()
    await expect(
      resolveCliAuthorityBySessionToken('ass_test'),
    ).resolves.toBeNull()
  })
})

function seedAgentAuthority(sqlite: DatabaseSync) {
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (
        id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at
      ) VALUES ('project-1', 'ws1', 'project', 'u1', 'u1', 'Agent output',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at)
       VALUES ('agent-1', 'u1', 'ws1', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO cli_family_authorities (
        family_id, user_id, preset, workspace_id, project_id, project_name_snapshot,
        agent_profile_id, approved_at, device_name, status, created_at, updated_at
      ) VALUES ('family-1', 'u1', 'agent', 'ws1', 'project-1', 'Agent output',
        'agent-1', '2026-01-01T00:00:00.000Z', 'test', 'active',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO cli_session_authorities (
        session_id, family_id, kind, preset, workspace_id, project_id,
        expires_at, bearer_only, created_at
      ) VALUES ('s1', 'family-1', 'family', 'agent', NULL, NULL, NULL, 1,
        '2026-01-01T00:00:00.000Z')`,
    )
    .run()
}

describe('bot CLI authority resolution', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'admin')
    sqlite
      .prepare(
        `INSERT INTO users (
          id, email, email_verified, name, created_at, updated_at,
          workspace_id, kind
        ) VALUES ('bot1', 'bot-abc@bots.artifactshare.invalid', 1, 'Bot',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'ws1', 'bot')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO sessions (
          id, user_id, token, expires_at, created_at, updated_at
        ) VALUES ('bs1', 'bot1', 'ass_bot', '2099-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
  })

  afterEach(async () => {
    await Promise.allSettled(backgroundWork.splice(0))
    await db.destroy()
    sqliteRef.current = null
  })

  function seedBotFamily({
    credentialExpiresAt = '2099-01-01T00:00:00.000Z',
  } = {}) {
    sqlite
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, created_by_id, name, created_at, updated_at
        ) VALUES ('project-b', 'ws1', 'project', 'admin', 'Bot output',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at)
         VALUES ('agent-b', 'bot1', 'ws1', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO cli_family_authorities (
          family_id, user_id, preset, workspace_id, project_id,
          project_name_snapshot, agent_profile_id, approved_at, status,
          created_at, updated_at
        ) VALUES ('family-b', 'bot1', 'agent', 'ws1', 'project-b', 'Bot output',
          'agent-b', '2026-01-01T00:00:00.000Z', 'active',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO cli_refresh_credentials (
          id, user_id, token_hash, expires_at, created_at, family_id
        ) VALUES ('cred-b', 'bot1', 'hash-b', ?, '2026-01-01T00:00:00.000Z',
          'family-b')`,
      )
      .run(credentialExpiresAt)
    sqlite
      .prepare(
        `INSERT INTO cli_session_authorities (
          session_id, family_id, kind, preset, bearer_only, created_at
        ) VALUES ('bs1', 'family-b', 'family', 'agent', 1,
          '2026-01-01T00:00:00.000Z')`,
      )
      .run()
  }

  async function resolveAndSettle(token: string) {
    const result = await ordinaryResolve(token)
    await Promise.all(backgroundWork.splice(0))
    return result
  }

  function lastUsedAt() {
    return (
      sqlite
        .prepare(
          "SELECT last_used_at AS at FROM bot_inventory WHERE bot_user_id = 'bot1'",
        )
        .get() as { at: string } | undefined
    )?.at
  }

  test('records when a bot last used its credential, at most once a day', async () => {
    seedBotFamily()
    const before = Date.now()
    await resolveAndSettle('ass_bot')
    expect(Date.parse(lastUsedAt()!)).toBeGreaterThanOrEqual(before)

    const recent = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString()
    sqlite
      .prepare(
        "UPDATE bot_inventory SET last_used_at = ? WHERE bot_user_id = 'bot1'",
      )
      .run(recent)
    const writes = vi.spyOn(sqliteRef.current!, 'prepare')
    await resolveAndSettle('ass_bot')
    expect(
      writes.mock.calls.filter(
        ([query]) =>
          /bot_inventory/i.test(query) && /insert|update/i.test(query),
      ),
    ).toEqual([])
    writes.mockRestore()
    expect(lastUsedAt()).toBe(recent)

    sqlite
      .prepare(
        "UPDATE bot_inventory SET last_used_at = ? WHERE bot_user_id = 'bot1'",
      )
      .run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString())
    await resolveAndSettle('ass_bot')
    expect(Date.parse(lastUsedAt()!)).toBeGreaterThanOrEqual(before)
  })

  test('a denied bot request does not count as use', async () => {
    seedBotFamily()
    sqlite
      .prepare(
        "UPDATE users SET bot_stopped_at = '2026-02-01T00:00:00.000Z' WHERE id = 'bot1'",
      )
      .run()
    await expect(resolveAndSettle('ass_bot')).resolves.toBe('denied')
    expect(lastUsedAt()).toBeUndefined()
  })

  test('a bot session without an authority row is denied, never unrestricted', async () => {
    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toBe(
      'denied',
    )
  })

  test('a bot with an active agent family and live credential resolves', async () => {
    seedBotFamily()
    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toEqual(
      {
        kind: 'agent',
        ordinaryBot: true,
        approvedProjects: [],
        familyId: 'family-b',
        workspaceId: 'ws1',
        projectId: 'project-b',
        projectNameSnapshot: 'Bot output',
        agentProfileId: 'agent-b',
        projectScopedReads: false,
      },
    )
  })

  test("a bot's reads are scoped to its projects when its workspace has bot-project-scoped-reads", async () => {
    seedBotFamily()
    const { env } = await import('cloudflare:workers')
    Reflect.set(env, 'DEV_FLAGS', 'bot-project-scoped-reads')
    try {
      await expect(
        resolveCliAuthorityBySessionToken('ass_bot'),
      ).resolves.toMatchObject({
        kind: 'agent',
        ordinaryBot: true,
        projectScopedReads: true,
      })
    } finally {
      Reflect.deleteProperty(env, 'DEV_FLAGS')
    }
  })

  test('resolves a bridge family only through its bounded bridge authority', async () => {
    seedBotFamily()
    sqlite
      .prepare(
        `INSERT INTO bridge_authorities (
          id, workspace_id, bot_user_id, agent_profile_id, source_kind,
          source_installation_id, external_workspace_id, fallback_project_id,
          created_at, updated_at
        ) VALUES ('bridge-b', 'ws1', 'bot1', 'agent-b', 'qm', 'install-1',
          'slack-ws-1', 'project-b', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `UPDATE cli_family_authorities
         SET bridge_authority_id = 'bridge-b'
         WHERE family_id = 'family-b'`,
      )
      .run()

    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toEqual(
      {
        kind: 'bridge',
        familyId: 'family-b',
        bridgeAuthorityId: 'bridge-b',
        workspaceId: 'ws1',
        fallbackProjectId: 'project-b',
        agentProfileId: 'agent-b',
        sourceKind: 'qm',
        sourceInstallationId: 'install-1',
        externalWorkspaceId: 'slack-ws-1',
      },
    )
  })

  test('a bot whose credential expired is denied per request even with a live session', async () => {
    // Credential seeded just at the boundary: expired credential with a
    // still-valid session must be rejected on every request.
    seedBotFamily({ credentialExpiresAt: '2020-01-01T00:00:00.000Z' })
    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toBe(
      'denied',
    )
  })

  test('a revoked family or a stopped bot is denied', async () => {
    seedBotFamily()
    sqlite
      .prepare(
        "UPDATE cli_family_authorities SET status = 'revoked' WHERE family_id = 'family-b'",
      )
      .run()
    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toBe(
      'denied',
    )
    sqlite
      .prepare(
        "UPDATE cli_family_authorities SET status = 'active' WHERE family_id = 'family-b'",
      )
      .run()
    sqlite
      .prepare(
        "UPDATE users SET bot_stopped_at = '2026-02-01T00:00:00.000Z' WHERE id = 'bot1'",
      )
      .run()
    await expect(resolveCliAuthorityBySessionToken('ass_bot')).resolves.toBe(
      'denied',
    )
  })
})
