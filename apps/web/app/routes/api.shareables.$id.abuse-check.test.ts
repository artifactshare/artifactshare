import type { DatabaseSync } from 'node:sqlite'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const workflow = vi.hoisted(() => ({
  created: [] as Array<{ id: string; params: Record<string, unknown> }>,
  failing: false,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      DB: createD1MockFromSqliteRef(sqliteRef),
      LINK_ABUSE_JUDGMENT_COOLDOWN_MINUTES: '360',
      LINK_ABUSE_MANUAL_COOLDOWN_MINUTES: '5',
      LINK_ABUSE_JUDGMENT_WORKFLOW: {
        create: async (instance: {
          id: string
          params: Record<string, unknown>
        }) => {
          if (workflow.failing) throw new Error('the workflow is unavailable')
          workflow.created.push(instance)
        },
      },
    },
  }
})
import { requireUserApiMiddleware } from '~/middleware/auth'
import { action, loader, middleware } from './api.shareables.$id.abuse-check'

const AT = '2026-01-01T00:00:00.000Z'

type Member = { id: string; role: 'owner' | 'admin' | 'member'; removed?: true }

function seedWorld(options: {
  members: Member[]
  visibility?: 'private' | 'workspace' | 'project' | 'link'
  ownerUserId?: string
}) {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  const owner = options.ownerUserId ?? 'owner-1'
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws-1', 'example.com', 'Example', '${AT}');
  `)
  for (const member of options.members) {
    fixture.sqlite
      .prepare(
        `INSERT INTO users (
          id, email, email_verified, name, created_at, updated_at, workspace_id
        ) VALUES (?, ?, 1, ?, ?, ?, 'ws-1')`,
      )
      .run(member.id, `${member.id}@example.com`, member.id, AT, AT)
    fixture.sqlite
      .prepare(
        `INSERT INTO workspace_members (
          workspace_id, user_id, role, status, removed_at, created_at,
          updated_at
        ) VALUES ('ws-1', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        member.id,
        member.role,
        member.removed ? 'removed' : 'active',
        member.removed ? AT : null,
        AT,
        AT,
      )
  }
  fixture.sqlite
    .prepare(
      `INSERT INTO artifact_containers (
        id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
        updated_at
      ) VALUES ('inbox', 'ws-1', 'inbox', ?, ?, 'Files', ?, ?)`,
    )
    .run(owner, owner, AT, AT)
  fixture.sqlite
    .prepare(
      `INSERT INTO shareables (
        id, workspace_id, owner_user_id, name, artifact_kind, visibility,
        created_at, updated_at, container_id
      ) VALUES ('art1', 'ws-1', ?, 'Artifact', 'html_page', ?, ?, ?, 'inbox')`,
    )
    .run(owner, options.visibility ?? 'link', AT, AT)
  return fixture
}

function seedGate(
  sqlite: DatabaseSync,
  kind: 'automatic' | 'manual',
  expiresAt: string,
) {
  sqlite
    .prepare(
      `INSERT INTO link_abuse_judgment_gates (shareable_id, kind, expires_at)
       VALUES ('art1', ?, ?)`,
    )
    .run(kind, expiresAt)
}

function gateRows(sqlite: DatabaseSync) {
  return sqlite
    .prepare(
      `SELECT kind, expires_at FROM link_abuse_judgment_gates
       WHERE shareable_id = 'art1' ORDER BY kind`,
    )
    .all() as Array<{ kind: string; expires_at: string }>
}

function actionArgs(method = 'POST') {
  return {
    request: new Request(
      'https://artifactshare.com/api/shareables/art1/abuse-check',
      { method },
    ),
    params: { id: 'art1' },
    context: routeContext({ user: viewer }),
  } as never
}

let viewer: SessionUser = sessionUser()

describe('manual link abuse check route', () => {
  beforeEach(() => {
    viewer = sessionUser({ id: 'owner-1', workspaceId: 'ws-1' })
    workflow.created.length = 0
    workflow.failing = false
  })

  afterEach(() => {
    sqliteRef.current?.close()
    sqliteRef.current = null
  })

  test('uses signed-in API middleware and lets the owner start a manual check', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
    })
    expect(middleware).toEqual([requireUserApiMiddleware])
    const response = await action(actionArgs())
    expect(response.status).toBe(202)
    expect(workflow.created).toHaveLength(1)
    expect(workflow.created[0]?.params).toMatchObject({
      shareableId: 'art1',
      kind: 'manual',
      trigger: 'manual',
      detail: 'owner_requested',
    })
    expect(gateRows(sqlite).map((row) => row.kind)).toEqual(['manual'])
  })

  test('allows an active workspace admin', async () => {
    viewer = sessionUser({ id: 'admin-1', workspaceId: 'ws-1' })
    seedWorld({
      members: [
        { id: 'owner-1', role: 'member' },
        { id: 'admin-1', role: 'admin' },
      ],
    })
    const response = await action(actionArgs())
    expect(response.status).toBe(202)
    expect(workflow.created).toHaveLength(1)
  })

  test('reports the manual cooldown with a retry delay', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
    })
    const expiresAt = new Date(Date.now() + 73_000).toISOString()
    seedGate(sqlite, 'manual', expiresAt)
    const response = await action(actionArgs())
    expect(response.status).toBe(429)
    const retryAfter = Number(response.headers.get('retry-after'))
    expect(retryAfter).toBeGreaterThan(60)
    expect(retryAfter).toBeLessThanOrEqual(73)
    expect(workflow.created).toEqual([])
    expect(gateRows(sqlite)).toEqual([
      { kind: 'manual', expires_at: expiresAt },
    ])
  })

  test('starts a check once an expired manual gate has lapsed', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
    })
    seedGate(sqlite, 'manual', '2020-01-01T00:00:00.000Z')
    const response = await action(actionArgs())
    expect(response.status).toBe(202)
    expect(gateRows(sqlite)[0]?.expires_at).not.toBe('2020-01-01T00:00:00.000Z')
  })

  test('ignores the automatic gate when starting a manual check', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
    })
    seedGate(
      sqlite,
      'automatic',
      new Date(Date.now() + 3_600_000).toISOString(),
    )
    const response = await action(actionArgs())
    expect(response.status).toBe(202)
    expect(gateRows(sqlite).map((row) => row.kind)).toEqual([
      'automatic',
      'manual',
    ])
  })

  test('reports a workflow start failure and releases the gate it took', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
    })
    workflow.failing = true
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const response = await action(actionArgs())
    expect(response.status).toBe(503)
    expect(gateRows(sqlite)).toEqual([])
    error.mockRestore()
  })

  test('hides the artifact from an owner whose workspace access was revoked', async () => {
    const { sqlite } = seedWorld({
      members: [{ id: 'owner-1', role: 'owner', removed: true }],
    })
    const response = await action(actionArgs())
    expect(response.status).toBe(404)
    expect(workflow.created).toEqual([])
    expect(gateRows(sqlite)).toEqual([])
  })

  test('hides the artifact from a non-owner member', async () => {
    viewer = sessionUser({ id: 'member-1', workspaceId: 'ws-1' })
    seedWorld({
      members: [
        { id: 'owner-1', role: 'owner' },
        { id: 'member-1', role: 'member' },
      ],
    })
    const response = await action(actionArgs())
    expect(response.status).toBe(404)
    expect(workflow.created).toEqual([])
  })

  test('hides the artifact from an admin of another workspace', async () => {
    viewer = sessionUser({ id: 'admin-1', workspaceId: 'ws-other' })
    seedWorld({
      members: [
        { id: 'owner-1', role: 'member' },
        { id: 'admin-1', role: 'admin' },
      ],
    })
    const response = await action(actionArgs())
    expect(response.status).toBe(404)
    expect(workflow.created).toEqual([])
  })

  test('hides a non-link artifact from the manual judgment route', async () => {
    seedWorld({
      members: [{ id: 'owner-1', role: 'owner' }],
      visibility: 'private',
    })
    const response = await action(actionArgs())
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({
      error: { code: 'not-found' },
    })
    expect(workflow.created).toEqual([])
  })

  test('hides an artifact that does not exist', async () => {
    const fixture = createMigratedInMemoryDb()
    sqliteRef.current = fixture.sqlite
    const response = await action(actionArgs())
    expect(response.status).toBe(404)
    expect(workflow.created).toEqual([])
  })

  test('exports the GET routing path as a standard JSON 405', async () => {
    const response = loader()
    expect(response.status).toBe(405)
    expect(await response.json()).toMatchObject({
      error: { code: 'method-not-allowed' },
    })
  })

  test('answers a non-POST request through the action with a 405', async () => {
    seedWorld({ members: [{ id: 'owner-1', role: 'owner' }] })
    const response = await action(actionArgs('PUT'))
    expect(response.status).toBe(405)
    expect(workflow.created).toEqual([])
  })
})
