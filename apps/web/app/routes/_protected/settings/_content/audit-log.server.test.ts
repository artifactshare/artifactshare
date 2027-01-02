import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { accessLogNamespace } from '~/test/access-log-namespace'
import { d1OnSqlite } from '~/test/d1-on-sqlite'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs, routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { settingsAdminGate } from '../+lib/settings-admin.server'

const runtime = vi.hoisted(() => ({
  env: {
    APP_ENV: 'development',
    DEV_FLAGS: 'business-audit-log',
    DB: undefined as unknown,
    WORKSPACE_ACCESS_LOG: undefined as unknown,
  },
  pending: [] as Promise<unknown>[],
}))
vi.mock('cloudflare:workers', () => ({
  env: runtime.env,
  waitUntil: (promise: Promise<unknown>) => runtime.pending.push(promise),
}))

import { AUDIT_LOG_ACTIONS } from '~/lib/audit-log'
import { MESSAGES } from '~/i18n/messages'
import { loader as exportLoader } from './activity.export'
import { loader as pageLoader } from './activity'

let sqlite: DatabaseSync

beforeEach(async () => {
  ;({ sqlite } = createMigratedInMemoryDb())
  runtime.env.DB = d1OnSqlite(sqlite)
  runtime.env.DEV_FLAGS = 'business-audit-log'
  runtime.pending.length = 0
  const at = '2026-12-01T00:00:00.000Z'
  sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at) VALUES
      ('ws1', 'example.com', 'Example', '${at}'), ('ws2', NULL, 'Other', '${at}');
    INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id) VALUES
      ('owner', 'owner@example.com', 1, '=HYPERLINK("x")', '${at}', '${at}', 'ws1'),
      ('mate', 'mate@example.com', 1, 'Mate', '${at}', '${at}', 'ws1');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('inbox', 'ws1', 'inbox', 'owner', 'owner', 'Inbox', '${at}', '${at}');
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at)
      VALUES ('file1', 'ws1', 'owner', 'Plan, "final"', 'html_page', 'private', 'inbox', '${at}', '${at}');
    INSERT INTO activities (id, workspace_id, type, actor_user_id, via, subject_type, subject_id, subject_email, payload, created_at) VALUES
      ('grant', 'ws1', 'share.grant', 'owner', 'web', 'shareable', 'file1', 'guest@other.example', NULL, '2026-12-10T14:59:59.000Z');
    UPDATE shareables SET name = 'Roadmap' WHERE id = 'file1';
  `)
  const log = accessLogNamespace()
  runtime.env.WORKSPACE_ACCESS_LOG = log
  const view = {
    type: 'artifact.view',
    file: { id: 'file1', name: 'Plan, "final"' },
    clientName: null,
  } as const
  const mate = { id: 'mate', email: 'mate@example.com', name: 'Mate' }
  await log.getByName('ws1').record('ws1', {
    ...view,
    at: Date.parse('2026-12-10T15:00:00.000Z'),
    actor: { ...mate, kind: 'human' },
    via: 'mcp',
  })
  for (const workspace of ['ws1', 'ws2'])
    await log.getByName(workspace).record(workspace, {
      ...view,
      at: Date.parse('2026-12-11T00:00:00.000Z'),
      actor: null,
      via: 'web',
    })
})

function args(path: string, gate: 'allowed' | 'forbidden' = 'allowed') {
  const context = routeContext({
    user: sessionUser({ id: 'owner', workspaceId: 'ws1' }),
  })
  context.set(settingsAdminGate, gate)
  const routeArgs = loaderArgs({ context, url: `https://example.test${path}` })
  routeArgs.request.headers.set('cookie', '__as_tz=Asia/Tokyo; __as_locale=ja')
  return routeArgs as never
}

const VIEW = '!1796914800000000'
const VISITOR = '!1796947200000000'

async function idsFor(search: string) {
  const data = await pageLoader(args(`/settings/activity${search}`))
  return 'entries' in data ? data.entries.map(({ id }) => id) : null
}

describe('searching the audit log', () => {
  test.each([
    ['', [VISITOR, VIEW, 'grant']],
    ['?from=2026-12-11&to=2026-12-11', [VISITOR, VIEW]],
    ['?to=2026-12-10', ['grant']],
    ['?person=Mate@Example.com', [VIEW]],
    ['?person=guest@other.example', ['grant']],
    ['?file=https://example.test/a/file1&action=sharing', ['grant']],
    ['?file=plan', [VISITOR, VIEW, 'grant']],
    ['?file=plan&action=sharing', ['grant']],
    ['?file=roadmap&action=sharing', ['grant']],
    ['?file=nothing', []],
    ['?action=unknown&from=2026-13-40', [VISITOR, VIEW, 'grant']],
  ])('%s', async (search, expected) => {
    expect(await idsFor(search)).toEqual(expected)
  })

  test('a row from before names were kept shows and finds the person by id', async () => {
    sqlite.exec(`
      INSERT INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, created_at)
        VALUES ('old', 'ws1', 'admin.grant', 'owner', 'user', 'mate', '2026-06-01T00:00:00.000Z');
      UPDATE activities SET actor_email = NULL, actor_name = NULL, subject_email = NULL, subject_name = NULL
        WHERE id = 'old';
    `)
    expect(await idsFor('?person=owner@example.com')).toContain('old')
    const data = await pageLoader(
      args('/settings/activity?person=mate@example.com&action=members'),
    )
    expect('entries' in data && data.entries).toMatchObject([
      { id: 'old', actorEmail: 'owner@example.com', targetName: 'Mate' },
    ])
  })

  test('the next page continues across both logs', async () => {
    const before = encodeURIComponent(`2026-12-11T00:00:00.000Z~${VISITOR}`)
    expect(await idsFor(`?before=${before}`)).toEqual([VIEW, 'grant'])
  })

  test('opening it is itself a record, with what was searched for', async () => {
    await pageLoader(args('/settings/activity?person=mate@example.com'))
    await pageLoader(args('/settings/activity?person=mate@example.com'))
    await Promise.all(runtime.pending)
    const data = await pageLoader(args('/settings/activity?action=log'))
    const searches =
      'entries' in data &&
      data.entries.filter(({ detail }) => detail.filters?.person)
    expect(searches).toMatchObject([
      {
        action: 'audit_log.view',
        actorEmail: 'owner@example.com',
        targetName: 'Example',
        detail: { filters: { person: 'mate@example.com' } },
      },
    ])
  })

  test('a workspace without it keeps the earlier list and records nothing', async () => {
    runtime.env.DEV_FLAGS = ''
    expect(await pageLoader(args('/settings/activity'))).toEqual({
      events: [],
      total: 0,
      page: 1,
    })
    expect(runtime.pending).toEqual([])
    await expect(
      exportLoader(args('/settings/activity/export')),
    ).rejects.toMatchObject({ status: 404 })
  })
})

describe('CSV', () => {
  test('has the filtered rows, in order, with no live formulas', async () => {
    const response = await exportLoader(
      args('/settings/activity/export?file=file1'),
    )
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"$/u,
    )
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(bytes.slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]))
    const lines = new TextDecoder().decode(bytes).split('\r\n')
    expect(lines).toHaveLength(5)
    expect(lines[0]).toMatch(/^日時（Asia\/Tokyo）,/u)
    expect(lines[2]).toBe(
      `2026-12-11 00:00:00,2026-12-10T15:00:00.000Z,${MESSAGES.ja['team.activity.action.artifact.view']},artifact.view,mate@example.com,Mate,${MESSAGES.ja['team.audit.via.mcp']},,"Plan, ""final""",file1,,`,
    )
    expect(lines[3]).toContain(`"'=HYPERLINK(""x"")"`)
    expect(lines[3]).toContain('guest@other.example')
  })

  test('each export is a record', async () => {
    for (let i = 0; i < 2; i += 1)
      await (await exportLoader(args('/settings/activity/export'))).text()
    expect(
      sqlite
        .prepare(
          "SELECT count(*) AS n FROM activities WHERE type = 'audit_log.export'",
        )
        .get(),
    ).toEqual({ n: 2 })
  })

  test('only an admin gets it', async () => {
    await expect(
      exportLoader(args('/settings/activity/export', 'forbidden')),
    ).rejects.toMatchObject({ init: { status: 403 } })
  })
})

test('every recorded action has a name in both languages', () => {
  for (const type of Object.values(AUDIT_LOG_ACTIONS).flat())
    for (const locale of ['en', 'ja'] as const)
      expect(MESSAGES[locale], type).toHaveProperty([
        `team.activity.action.${type}`,
      ])
})
