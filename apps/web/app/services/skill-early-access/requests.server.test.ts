import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { d1OnSqlite } from '~/test/d1-on-sqlite'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { isFlagOn } from '~/lib/feature-flags.server'
import {
  decideEarlyAccessRequest,
  listOpsRequests,
  loadApplicantWorkspaces,
  loadDecisionNotice,
  loadOpsDetail,
  opsTabCounts,
  parseEarlyAccessForm,
  purgeDecidedNotes,
  submitEarlyAccessRequest,
  withdrawEarlyAccessRequest,
  type EarlyAccessForm,
} from './requests.server'

const T0 = new Date('2026-12-14T01:00:00.000Z')
const later = (ms: number) => new Date(T0.getTime() + ms)
const DAY = 24 * 60 * 60 * 1000

function formData(entries: Array<[string, string]>): FormData {
  const form = new FormData()
  for (const [key, value] of entries) form.append(key, value)
  return form
}

describe('parseEarlyAccessForm', () => {
  test('keeps known choices in catalog order and trims the note', () => {
    expect(
      parseEarlyAccessForm(
        formData([
          ['workspaceId', 'ws1'],
          ['useCases', 'reports'],
          ['useCases', 'tech-docs'],
          ['aiTools', 'claude'],
          ['note', '  hello  '],
        ]),
      ),
    ).toEqual({
      ok: true,
      form: {
        workspaceId: 'ws1',
        useCases: ['tech-docs', 'reports'],
        aiTools: ['claude'],
        note: 'hello',
      },
    })
  })

  test('names every missing or unknown field', () => {
    expect(
      parseEarlyAccessForm(
        formData([
          ['useCases', 'spreadsheets'],
          ['note', 'x'.repeat(501)],
        ]),
      ),
    ).toEqual({
      ok: false,
      errors: {
        workspaceId: 'required',
        useCases: 'invalid',
        aiTools: 'required',
        note: 'too-long',
      },
    })
  })

  test('counts the note limit in characters, not UTF-16 units', () => {
    const note = '😀'.repeat(500)
    const parsed = parseEarlyAccessForm(
      formData([
        ['workspaceId', 'ws1'],
        ['useCases', 'other'],
        ['aiTools', 'other'],
        ['note', note],
      ]),
    )
    expect(parsed.ok).toBe(true)
  })
})

describe('early access requests', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof createMigratedInMemoryDb>['db']

  beforeEach(() => {
    ;({ sqlite, db } = createMigratedInMemoryDb())
    seedWorkspace('ws1', 'Sample Inc', 'team')
    seedWorkspace('ws2', 'Design', 'plus')
    seedUser('owner', 'ws1', 'owner', 'ja')
    seedUser('admin', 'ws1', 'admin', 'en')
    seedUser('member', 'ws1', 'member', 'en')
    membership('ws2', 'owner', 'admin')
    seedUser('ops', 'ws2', 'owner', 'en')
  })

  afterEach(async () => db.destroy())

  function seedWorkspace(id: string, name: string, plan: string) {
    sqlite
      .prepare(
        `INSERT INTO workspaces (id, name, created_at, plan) VALUES (?, ?, ?, ?)`,
      )
      .run(id, name, T0.toISOString(), plan)
  }

  function seedUser(
    id: string,
    workspaceId: string,
    role: 'owner' | 'admin' | 'member',
    locale: string,
  ) {
    sqlite
      .prepare(
        `INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, locale)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        `${id}@example.com`,
        id.toUpperCase(),
        T0.toISOString(),
        T0.toISOString(),
        workspaceId,
        locale,
      )
    membership(workspaceId, id, role)
  }

  function membership(
    workspaceId: string,
    userId: string,
    role: 'owner' | 'admin' | 'member',
  ) {
    sqlite
      .prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, ?, 'active', ?, ?)`,
      )
      .run(workspaceId, userId, role, T0.toISOString(), T0.toISOString())
  }

  const form = (overrides: Partial<EarlyAccessForm> = {}): EarlyAccessForm => ({
    workspaceId: 'ws1',
    useCases: ['tech-docs', 'reports'],
    aiTools: ['claude', 'claude-code'],
    note: 'Our retrospectives look different every time.',
    ...overrides,
  })

  const submit = (
    userId: string,
    overrides: Partial<EarlyAccessForm> = {},
    now = T0,
  ) =>
    submitEarlyAccessRequest(db, {
      userId,
      form: form(overrides),
      source: 'release-note',
      now,
    })

  const rows = () =>
    sqlite
      .prepare(
        `SELECT id, workspace_id, status, note, use_cases, requested_by_user_id FROM skill_early_access_requests ORDER BY created_at, workspace_id, id`,
      )
      .all() as Array<{
      id: string
      workspace_id: string
      status: string
      note: string | null
      use_cases: string
      requested_by_user_id: string
    }>

  const skillsOn = (workspaceId: string) =>
    isFlagOn(
      'skills',
      { workspaceId },
      {
        APP_ENV: 'production',
        FLAGS: { getBooleanValue: async () => false },
        DB: d1OnSqlite(sqlite),
      },
    )

  test('an owner or admin applies; a member cannot', async () => {
    await expect(submit('member')).resolves.toEqual({ kind: 'not-allowed' })
    const created = await submit('owner')
    expect(created.kind).toBe('created')
    expect(rows()).toMatchObject([
      { workspace_id: 'ws1', status: 'pending', requested_by_user_id: 'owner' },
    ])
  })

  test('submitting again while pending updates the same row', async () => {
    const first = await submit('owner')
    const second = await submit(
      'admin',
      { useCases: ['minutes'], note: null },
      later(60_000),
    )
    expect(second).toEqual({
      kind: 'updated',
      requestId: first.kind === 'created' ? first.requestId : '',
    })
    expect(rows()).toEqual([
      expect.objectContaining({
        status: 'pending',
        note: null,
        use_cases: '["minutes"]',
        requested_by_user_id: 'admin',
      }),
    ])
  })

  test('the database keeps one pending or approved request per workspace', async () => {
    await submit('owner')
    const insert = () =>
      sqlite
        .prepare(
          `INSERT INTO skill_early_access_requests (id, workspace_id, requested_by_user_id, use_cases, ai_tools, status, created_at, updated_at)
           VALUES ('dup', 'ws1', 'admin', '["other"]', '["other"]', 'pending', ?, ?)`,
        )
        .run(T0.toISOString(), T0.toISOString())
    expect(insert).toThrow(/UNIQUE/)
  })

  test('a user can submit 5 times an hour, then gets a retry time', async () => {
    for (let i = 0; i < 5; i++)
      expect((await submit('owner', {}, later(i * 1000))).kind).not.toBe(
        'rate-limited',
      )
    await expect(submit('owner', {}, later(10_000))).resolves.toEqual({
      kind: 'rate-limited',
      retryAt: '2026-12-14T02:00:00.000Z',
    })
    expect((await submit('owner', {}, later(60 * 60 * 1000))).kind).toBe(
      'updated',
    )
  })

  test('approval grants skills to the workspace and only once', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    await expect(skillsOn('ws1')).resolves.toBe(false)
    const approve = () =>
      decideEarlyAccessRequest(db, {
        requestId: created.requestId,
        decision: 'approved',
        opsUserId: 'ops',
        now: later(DAY),
      })
    await expect(approve()).resolves.toBe(true)
    await expect(approve()).resolves.toBe(false)
    await expect(skillsOn('ws1')).resolves.toBe(true)
    await expect(skillsOn('ws2')).resolves.toBe(false)
    await expect(submit('admin', {}, later(2 * DAY))).resolves.toEqual({
      kind: 'already-approved',
    })
    await expect(loadDecisionNotice(db, created.requestId)).resolves.toEqual({
      status: 'approved',
      workspaceName: 'Sample Inc',
      applicantName: 'OWNER',
      applicantEmail: 'owner@example.com',
      applicantLocale: 'ja',
      decidedAt: later(DAY).toISOString(),
      declineReason: null,
    })
  })

  test('revoking an approval removes the grant', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    await decideEarlyAccessRequest(db, {
      requestId: created.requestId,
      decision: 'approved',
      opsUserId: 'ops',
      now: later(DAY),
    })
    await expect(
      decideEarlyAccessRequest(db, {
        requestId: created.requestId,
        decision: 'revoked',
        opsUserId: 'ops',
        now: later(2 * DAY),
      }),
    ).resolves.toBe(true)
    await expect(skillsOn('ws1')).resolves.toBe(false)
    expect(rows()[0]?.status).toBe('revoked')
    expect((await submit('owner', {}, later(3 * DAY))).kind).toBe('created')
  })

  test('a declined workspace can apply again after 7 days', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    await expect(
      decideEarlyAccessRequest(db, {
        requestId: created.requestId,
        decision: 'declined',
        opsUserId: 'ops',
        declineReason: '  ',
        now: later(DAY),
      }),
    ).resolves.toBe(false)
    await expect(
      decideEarlyAccessRequest(db, {
        requestId: created.requestId,
        decision: 'declined',
        opsUserId: 'ops',
        declineReason: 'Not yet.',
        now: later(DAY),
      }),
    ).resolves.toBe(true)
    await expect(
      decideEarlyAccessRequest(db, {
        requestId: created.requestId,
        decision: 'revoked',
        opsUserId: 'ops',
        now: later(DAY),
      }),
    ).resolves.toBe(false)
    await expect(submit('owner', {}, later(7 * DAY))).resolves.toEqual({
      kind: 'cooling-down',
      reapplyAt: later(8 * DAY).toISOString(),
    })
    expect((await submit('owner', {}, later(8 * DAY))).kind).toBe('created')
    await expect(skillsOn('ws1')).resolves.toBe(false)
  })

  test('an owner or admin withdraws a pending request; a member cannot', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    const withdraw = (userId: string) =>
      withdrawEarlyAccessRequest(db, {
        userId,
        requestId: created.requestId,
        now: later(1000),
      })
    await expect(withdraw('member')).resolves.toBe(false)
    await expect(withdraw('admin')).resolves.toBe(true)
    await expect(withdraw('admin')).resolves.toBe(false)
    expect(rows()[0]?.status).toBe('withdrawn')
    expect((await submit('owner', {}, later(2000))).kind).toBe('created')
  })

  test('applicant workspaces carry the role and the open request', async () => {
    await submit('owner')
    const workspaces = await loadApplicantWorkspaces(db, 'owner')
    expect(workspaces).toEqual([
      expect.objectContaining({
        id: 'ws1',
        role: 'owner',
        plan: 'team',
        memberCount: 3,
        request: expect.objectContaining({
          status: 'pending',
          useCases: ['tech-docs', 'reports'],
          source: 'release-note',
        }),
      }),
      expect.objectContaining({ id: 'ws2', role: 'admin', request: null }),
    ])
  })

  test('ops lists, counts and details follow the status', async () => {
    const first = await submit('owner')
    await submit('owner', { workspaceId: 'ws2' }, later(1000))
    if (first.kind !== 'created') throw new Error(first.kind)
    await decideEarlyAccessRequest(db, {
      requestId: first.requestId,
      decision: 'approved',
      opsUserId: 'ops',
      now: later(DAY),
    })
    await expect(opsTabCounts(db)).resolves.toEqual({
      pending: 1,
      approved: 1,
      declined: 0,
    })
    const pending = await listOpsRequests(db, 'pending')
    expect(pending.map((row) => row.workspaceName)).toEqual(['Design'])
    const detail = await loadOpsDetail(db, first.requestId, later(DAY))
    expect(detail).toMatchObject({
      workspaceName: 'Sample Inc',
      memberCount: 3,
      applicant: { name: 'OWNER', email: 'owner@example.com', role: 'owner' },
      aiTools: ['claude', 'claude-code'],
      filesLast30Days: 0,
    })
  })

  test('the note is purged 180 days after the decision', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    await submit('owner', { workspaceId: 'ws2' })
    await decideEarlyAccessRequest(db, {
      requestId: created.requestId,
      decision: 'declined',
      declineReason: 'Not yet.',
      opsUserId: 'ops',
      now: T0,
    })
    await purgeDecidedNotes(db, later(179 * DAY))
    expect(rows().map((row) => row.note !== null)).toEqual([true, true])
    await purgeDecidedNotes(db, later(181 * DAY))
    expect(rows().map((row) => [row.workspace_id, row.note !== null])).toEqual([
      ['ws1', false],
      ['ws2', true],
    ])
  })

  test('deleting the workspace removes its requests and grants', async () => {
    const created = await submit('owner')
    if (created.kind !== 'created') throw new Error(created.kind)
    await decideEarlyAccessRequest(db, {
      requestId: created.requestId,
      decision: 'approved',
      opsUserId: 'ops',
      now: later(DAY),
    })
    sqlite.exec('PRAGMA foreign_keys = ON')
    sqlite
      .prepare(`DELETE FROM workspace_members WHERE workspace_id = 'ws1'`)
      .run()
    sqlite
      .prepare(
        `UPDATE users SET workspace_id = 'ws2' WHERE workspace_id = 'ws1'`,
      )
      .run()
    sqlite.prepare(`DELETE FROM workspaces WHERE id = 'ws1'`).run()
    expect(rows()).toEqual([])
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) AS n FROM workspace_feature_grants`)
        .get(),
    ).toEqual({ n: 0 })
  })
})
