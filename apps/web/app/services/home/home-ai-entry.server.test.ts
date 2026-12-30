import type { Kysely } from 'kysely'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import type { DB } from '~/types/db'
import { inHomeAiEntryHoldout } from '~/lib/home-ai-entry'
import { homeAiEntry } from './home-ai-entry.server'

const USER = 'owner-1'
const HELD_OUT = 'user-1'
const NOW = new Date('2026-12-18T12:00:00.000Z')
const HOURS_AGO = (hours: number) =>
  new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString()

type Seed = (sqlite: DatabaseSync) => void

function file(
  id: string,
  createdAt: string,
  columns: {
    created_via?: 'web' | 'cli' | 'mcp'
    created_by_agent_profile_id?: string
    created_by_publisher_client_id?: string
    title_override?: string
    artifact_kind?: string
    owner?: string
  } = {},
): Seed {
  return (sqlite) => {
    const owner = columns.owner ?? USER
    sqlite
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, derived_title, title_override,
          artifact_kind, visibility, container_id, created_at, updated_at,
          created_via, created_by_agent_profile_id, created_by_publisher_client_id
        ) VALUES (?, 'ws1', ?, ?, 'Derived', ?, ?, 'private', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        owner,
        `${id}.html`,
        columns.title_override ?? null,
        columns.artifact_kind ?? 'html_page',
        `inbox-${owner}`,
        createdAt,
        createdAt,
        columns.created_via ?? null,
        columns.created_by_agent_profile_id ?? null,
        columns.created_by_publisher_client_id ?? null,
      )
  }
}

const sqlRow =
  (statement: string, ...values: (string | null)[]): Seed =>
  (sqlite) =>
    void sqlite.prepare(statement).run(...values)

const cliLogin = (approvedAt: string, status = 'active') =>
  sqlRow(
    `INSERT INTO cli_family_authorities (family_id, user_id, preset, approved_at, status, created_at, updated_at)
     VALUES (?, ?, 'unrestricted', ?, ?, ?, ?)`,
    `family-${approvedAt}-${status}`,
    USER,
    approvedAt,
    status,
    approvedAt,
    approvedAt,
  )
const mcpConsent = (
  createdAt: string,
  updatedAt: string | null = null,
  clientId = 'mcp-client',
) =>
  sqlRow(
    `INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt)
     VALUES (?, ?, ?, 'openid', ?, ?)`,
    `consent-${createdAt}`,
    clientId,
    USER,
    createdAt,
    updatedAt,
  )
const apiToken = (createdAt: string, revokedAt: string | null = null) =>
  sqlRow(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, created_at, revoked_at)
     VALUES (?, ?, 'ci', ?, ?, ?)`,
    `token-${createdAt}`,
    USER,
    `hash-${createdAt}`,
    createdAt,
    revokedAt,
  )
const firstPost = (
  channel: 'web' | 'cli' | 'mcp',
  postedAt = HOURS_AGO(24 * 90),
) =>
  sqlRow(
    `INSERT INTO first_post_analytics (user_id, channel, first_posted_at) VALUES (?, ?, ?)`,
    USER,
    channel,
    postedAt,
  )
const mcpPost = (shareableId: string, postedAt = HOURS_AGO(24 * 90)) =>
  sqlRow(
    `INSERT INTO mcp_artifact_posts (id, shareable_id, user_id, workspace_id, action, content_hash, created_at)
     VALUES ('post-1', ?, ?, 'ws1', 'publish', 'hash', ?)`,
    shareableId,
    USER,
    postedAt,
  )
const agentProfile = sqlRow(
  `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES ('agent-1', ?, 'ws1', ?)`,
  USER,
  HOURS_AGO(24 * 90),
)
const publisherClient = sqlRow(
  `INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('publisher-1', ?, 'ws1', 'Publisher', ?)`,
  USER,
  HOURS_AGO(24 * 90),
)

const appClient = sqlRow(
  `INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at, app_id)
   VALUES ('app-1', ?, 'ws1', 'Artifact Share Meetings PC', ?, 'artifactshare-meetings')`,
  USER,
  HOURS_AGO(24 * 3),
)
const appLogin = sqlRow(
  `INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, approved_at, status, created_at, updated_at)
   VALUES ('app-family', ?, 'publisher', 'ws1', 'app-1', ?, 'active', ?, ?)`,
  USER,
  HOURS_AGO(24 * 3),
  HOURS_AGO(24 * 3),
  HOURS_AGO(24 * 3),
)

describe('homeAiEntry', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(() => {
    ;({ sqlite, db } = createMigratedInMemoryDb())
    seedWorkspace(sqlite)
    for (const id of [USER, HELD_OUT, 'other-1']) {
      seedUser(sqlite, id)
      sqlite
        .prepare(
          `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
           VALUES (?, 'ws1', 'inbox', ?, ?, 'Inbox', ?, ?)`,
        )
        .run(`inbox-${id}`, id, id, HOURS_AGO(24 * 365), HOURS_AGO(24 * 365))
    }
    sqlite
      .prepare(
        `INSERT INTO oauthClient (id, clientId, redirectUris, createdAt) VALUES ('client-1', 'mcp-client', '[]', ?)`,
      )
      .run(HOURS_AGO(24 * 365))
  })

  afterEach(async () => {
    await db.destroy()
  })

  test('the fixture user is in the experiment and the held-out one is not', () => {
    expect(inHomeAiEntryHoldout(USER)).toBe(false)
    expect(inHomeAiEntryHoldout(HELD_OUT)).toBe(true)
  })

  test('holds out a user in the control bucket whatever their history', async () => {
    file('ai-file', HOURS_AGO(1), { created_via: 'cli', owner: HELD_OUT })(
      sqlite,
    )

    await expect(homeAiEntry(db, HELD_OUT, NOW)).resolves.toEqual({
      kind: 'holdout',
    })
  })

  test.each<[string, Seed[], Awaited<ReturnType<typeof homeAiEntry>>]>([
    ['no AI history', [], { kind: 'connect' }],
    [
      'only web uploads',
      [
        file('web-file', HOURS_AGO(1), { created_via: 'web' }),
        firstPost('web'),
      ],
      { kind: 'connect' },
    ],
    [
      'an AI file from another owner',
      [file('theirs', HOURS_AGO(1), { created_via: 'cli', owner: 'other-1' })],
      { kind: 'connect' },
    ],
    [
      'an AI-created skill, which is not a file',
      [
        file('skill-1', HOURS_AGO(1), {
          created_via: 'cli',
          artifact_kind: 'skill',
        }),
      ],
      { kind: 'connect' },
    ],
    [
      'a first CLI file within 24 hours',
      [file('cli-file', HOURS_AGO(23), { created_via: 'cli' })],
      { kind: 'arrived', file: { id: 'cli-file', title: 'Derived' } },
    ],
    [
      'a first MCP file within 24 hours, titled by its override',
      [
        file('mcp-file', HOURS_AGO(2), {
          created_via: 'mcp',
          title_override: 'Q3 report',
        }),
        mcpPost('mcp-file', HOURS_AGO(2)),
        firstPost('mcp', HOURS_AGO(2)),
      ],
      { kind: 'arrived', file: { id: 'mcp-file', title: 'Q3 report' } },
    ],
    [
      'the earliest AI file, not the latest',
      [
        file('first', HOURS_AGO(3), { created_via: 'cli' }),
        file('second', HOURS_AGO(1), { created_via: 'mcp' }),
      ],
      { kind: 'arrived', file: { id: 'first', title: 'Derived' } },
    ],
    [
      'a first AI file older than 24 hours',
      [
        file('old', HOURS_AGO(25), { created_via: 'cli' }),
        file('new', HOURS_AGO(1), { created_via: 'cli' }),
      ],
      { kind: 'done' },
    ],
    [
      'a recorded AI file after legacy AI use',
      [
        agentProfile,
        file('legacy', HOURS_AGO(24 * 60), {
          created_by_agent_profile_id: 'agent-1',
        }),
        file('recorded', HOURS_AGO(1), { created_via: 'cli' }),
      ],
      { kind: 'done' },
    ],
    [
      'a recorded AI file after a legacy MCP post',
      [
        file('recorded', HOURS_AGO(1), { created_via: 'mcp' }),
        mcpPost('recorded'),
      ],
      { kind: 'done' },
    ],
    [
      'a recorded CLI file from a long-connected user',
      [
        cliLogin(HOURS_AGO(24 * 30)),
        file('recorded', HOURS_AGO(1), { created_via: 'cli' }),
      ],
      { kind: 'done' },
    ],
    [
      'a first CLI file after connecting this week',
      [
        cliLogin(HOURS_AGO(24 * 3)),
        file('recorded', HOURS_AGO(1), { created_via: 'cli' }),
        firstPost('cli', HOURS_AGO(1)),
      ],
      { kind: 'arrived', file: { id: 'recorded', title: 'Derived' } },
    ],
    [
      'a legacy MCP post',
      [file('legacy', HOURS_AGO(24 * 90)), mcpPost('legacy')],
      { kind: 'done' },
    ],
    ['a legacy CLI first post', [firstPost('cli')], { kind: 'done' }],
    [
      'a legacy publisher file',
      [
        publisherClient,
        file('legacy', HOURS_AGO(24 * 90), {
          created_by_publisher_client_id: 'publisher-1',
        }),
      ],
      { kind: 'done' },
    ],
    [
      'a legacy agent file',
      [
        agentProfile,
        file('legacy', HOURS_AGO(24 * 90), {
          created_by_agent_profile_id: 'agent-1',
        }),
      ],
      { kind: 'done' },
    ],
    [
      'legacy use even with a fresh connection',
      [firstPost('mcp'), cliLogin(HOURS_AGO(1))],
      { kind: 'done' },
    ],
    [
      'a CLI login this week',
      [cliLogin(HOURS_AGO(24 * 6))],
      { kind: 'waiting' },
    ],
    [
      'a CLI login 15 days ago',
      [cliLogin(HOURS_AGO(24 * 15))],
      { kind: 'done' },
    ],
    [
      'only a revoked CLI login',
      [cliLogin(HOURS_AGO(1), 'revoked')],
      { kind: 'connect' },
    ],
    [
      'an MCP consent this week',
      [mcpConsent(HOURS_AGO(24 * 2))],
      { kind: 'waiting' },
    ],
    [
      'an MCP consent renewed this week',
      [mcpConsent(HOURS_AGO(24 * 40), HOURS_AGO(24))],
      { kind: 'waiting' },
    ],
    [
      'minutes from the meeting app, which is not an AI',
      [
        appClient,
        appLogin,
        file('minutes', HOURS_AGO(1), {
          created_via: 'cli',
          created_by_publisher_client_id: 'app-1',
        }),
      ],
      { kind: 'connect' },
    ],
    [
      'a sign-in to an installed app, which is not an AI',
      [
        sqlRow(
          `INSERT INTO oauthClient (id, clientId, redirectUris)
           VALUES ('m', 'artifactshare-meetings', '[]')`,
        ),
        mcpConsent(HOURS_AGO(5), null, 'artifactshare-meetings'),
      ],
      { kind: 'connect' },
    ],
    [
      'an API token this week, which may be for CI rather than an AI',
      [apiToken(HOURS_AGO(5))],
      { kind: 'connect' },
    ],
    [
      'a first CLI file from a long-held API token',
      [
        apiToken(HOURS_AGO(24 * 30)),
        file('recorded', HOURS_AGO(1), { created_via: 'cli' }),
      ],
      { kind: 'done' },
    ],
    [
      'an old connection and a recent one',
      [cliLogin(HOURS_AGO(24 * 30)), mcpConsent(HOURS_AGO(24))],
      { kind: 'waiting' },
    ],
  ])('%s', async (_, seeds, expected) => {
    for (const seed of seeds) seed(sqlite)

    await expect(homeAiEntry(db, USER, NOW)).resolves.toEqual(expected)
  })
})
