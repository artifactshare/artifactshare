import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { d1OnSqlite } from '~/test/d1-on-sqlite'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { isFlagOn } from '~/lib/feature-flags.server'
import {
  businessDaysWaiting,
  decideAsOperator,
  loadOpsView,
} from './ops.server'

const ORIGIN = 'https://artifactshare.example'
const SUBMITTED = '2026-12-11T01:00:00.000Z'
const MONDAY = new Date('2026-12-14T01:00:00.000Z')
const WEDNESDAY = new Date('2026-12-16T01:00:00.000Z')

describe('businessDaysWaiting', () => {
  test('counts Tokyo weekdays after the submission day', () => {
    expect(businessDaysWaiting(SUBMITTED, new Date(SUBMITTED))).toBe(0)
    expect(businessDaysWaiting(SUBMITTED, MONDAY)).toBe(1)
    expect(businessDaysWaiting(SUBMITTED, WEDNESDAY)).toBe(3)
    expect(
      businessDaysWaiting(
        '2026-12-10T15:30:00.000Z',
        new Date('2026-12-11T14:00:00.000Z'),
      ),
    ).toBe(0)
  })
})

describe('skills early access operator', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof createMigratedInMemoryDb>['db']
  const send = vi.fn()

  beforeEach(() => {
    ;({ sqlite, db } = createMigratedInMemoryDb())
    send.mockReset().mockResolvedValue(undefined)
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at, plan) VALUES ('ws1', 'Sample <Inc>', '${SUBMITTED}', 'team');
      INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, locale)
        VALUES ('owner', 'owner@example.com', 1, 'Sato', '${SUBMITTED}', '${SUBMITTED}', 'ws1', 'ja'),
               ('ops', 'Ops@Example.com', 1, 'Ops', '${SUBMITTED}', '${SUBMITTED}', 'ws1', 'en'),
               ('unverified', 'unverified@example.com', 0, 'U', '${SUBMITTED}', '${SUBMITTED}', 'ws1', 'en');
      INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
        VALUES ('ws1', 'owner', 'owner', 'active', '${SUBMITTED}', '${SUBMITTED}');
      INSERT INTO skill_early_access_requests
        (id, workspace_id, requested_by_user_id, use_cases, ai_tools, note, source, status, created_at, updated_at)
        VALUES ('req1', 'ws1', 'owner', '["tech-docs","reports"]', '["claude"]', 'Formats differ.', 'release-note', 'pending', '${SUBMITTED}', '${SUBMITTED}');
    `)
  })

  afterEach(async () => db.destroy())

  const view = (
    input: { tab?: 'pending' | 'approved' | 'declined'; id?: string } = {},
    now = MONDAY,
  ) =>
    loadOpsView(
      db,
      { tab: input.tab ?? 'pending', id: input.id ?? null },
      now,
      ORIGIN,
    )

  const decide = (
    move: 'approve' | 'decline' | 'revoke',
    { reason = '', operatorEmail = 'ops@example.com' } = {},
  ) =>
    decideAsOperator(
      db,
      { id: 'req1', move, reason, operatorEmail },
      { email: { send } as unknown as SendEmail, origin: ORIGIN },
      MONDAY,
    )

  const skillsOn = () =>
    isFlagOn(
      'skills',
      { workspaceId: 'ws1' },
      {
        APP_ENV: 'production',
        FLAGS: { getBooleanValue: async () => false },
        DB: d1OnSqlite(sqlite),
      },
    )

  test('lists pending requests with counts, waiting days and the selected detail', async () => {
    const data = await view({ id: 'req1' })
    expect(data.tab).toBe('pending')
    expect(data.counts).toEqual({ pending: 1, approved: 0, declined: 0 })
    expect(data.rows).toEqual([
      expect.objectContaining({
        id: 'req1',
        workspaceName: 'Sample <Inc>',
        plan: 'Team',
        memberCount: 1,
        useCases: '技術文書・振り返り、社内レポート',
        waitingBusinessDays: 1,
        late: false,
      }),
    ])
    expect(data.detail).toMatchObject({
      status: 'pending',
      applicant: { name: 'Sato', role: 'owner', locale: 'ja' },
      aiTools: 'Claude',
      note: 'Formats differ.',
      source: 'release-note',
      filesLast30Days: 0,
      createdAt: SUBMITTED,
      declineTemplate: expect.stringContaining('順に有効にしています'),
      declinePreview: {
        subject: 'スキルの先行利用の申し込みについて',
        text: expect.stringContaining('順に有効にしています'),
      },
    })
  })

  test('a pending row is late from three business days', async () => {
    expect((await view({}, WEDNESDAY)).rows).toEqual([
      expect.objectContaining({ waitingBusinessDays: 3, late: true }),
    ])
  })

  test('opening a request shows the tab it is in', async () => {
    await decide('approve')
    const data = await view({ tab: 'pending', id: 'req1' })
    expect(data.tab).toBe('approved')
    expect(data.rows.map((row) => [row.id, row.late])).toEqual([
      ['req1', false],
    ])
  })

  test('approving grants skills and emails the applicant once', async () => {
    await expect(skillsOn()).resolves.toBe(false)
    await expect(decide('approve')).resolves.toEqual({
      kind: 'approved',
      email: 'sent',
    })
    await expect(skillsOn()).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        subject: 'Sample <Inc>でスキルを使えるようになりました',
      }),
    )
    await expect(decide('approve')).resolves.toEqual({ kind: 'stale' })
    expect(send).toHaveBeenCalledTimes(1)
    const granted = sqlite
      .prepare(
        `SELECT r.decided_by_user_id, g.granted_by_user_id FROM skill_early_access_requests r
         JOIN workspace_feature_grants g ON g.workspace_id = r.workspace_id`,
      )
      .get()
    expect(granted).toEqual({
      decided_by_user_id: 'ops',
      granted_by_user_id: 'ops',
    })

    await expect(decide('revoke')).resolves.toEqual({ kind: 'revoked' })
    await expect(skillsOn()).resolves.toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('declining needs a reason and mails it', async () => {
    await expect(decide('decline', { reason: ' ' })).resolves.toEqual({
      kind: 'reason-required',
    })
    await expect(decide('decline', { reason: 'Not yet.' })).resolves.toEqual({
      kind: 'declined',
      email: 'sent',
    })
    expect(send.mock.calls[0]?.[0].text).toContain('理由: Not yet.')
    expect((await view({ tab: 'declined' })).counts).toEqual({
      pending: 0,
      approved: 0,
      declined: 1,
    })
    await expect(skillsOn()).resolves.toBe(false)
  })

  test('reports when the email could not be sent or is not configured', async () => {
    send.mockRejectedValue(new Error('down'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(decide('approve')).resolves.toEqual({
      kind: 'approved',
      email: 'failed',
    })
    error.mockRestore()
    await decide('revoke')
    sqlite.exec(
      `UPDATE skill_early_access_requests SET status = 'pending', decided_at = NULL WHERE id = 'req1'`,
    )
    await expect(
      decideAsOperator(
        db,
        {
          id: 'req1',
          move: 'approve',
          reason: '',
          operatorEmail: 'ops@example.com',
        },
        { email: undefined, origin: ORIGIN },
        MONDAY,
      ),
    ).resolves.toEqual({ kind: 'approved', email: 'skipped' })
  })

  test('only a verified human user can decide', async () => {
    for (const operatorEmail of [
      'nobody@example.com',
      'unverified@example.com',
    ])
      await expect(decide('approve', { operatorEmail })).resolves.toEqual({
        kind: 'unknown-operator',
      })
    await expect(skillsOn()).resolves.toBe(false)
    await expect(
      decide('approve', { operatorEmail: ' OPS@example.COM ' }),
    ).resolves.toMatchObject({ kind: 'approved' })
  })
})
