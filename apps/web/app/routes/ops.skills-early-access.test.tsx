import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { d1OnSqlite } from '~/test/d1-on-sqlite'
import { routeContext } from '~/test/route-args'
import type { SessionUser } from '~/lib/user'

const runtime = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
}))

vi.mock('cloudflare:workers', () => ({ env: runtime.env }))

import { isFlagOn } from '~/lib/feature-flags.server'
import { action, loader } from './ops.skills-early-access'

const BASE = 'https://artifactshare.example/ops/skills-early-access'

function user(id: string): SessionUser {
  return {
    id,
    email: `${id}@example.com`,
    emailVerified: true,
    name: id,
    image: null,
    workspaceId: 'ws1',
    hd: null,
    msTenantId: null,
    locale: 'ja',
    kind: 'human',
  }
}

let sqlite: DatabaseSync
const send = vi.fn()

beforeEach(() => {
  ;({ sqlite } = createMigratedInMemoryDb())
  send.mockReset().mockResolvedValue(undefined)
  for (const key of Object.keys(runtime.env)) delete runtime.env[key]
  Object.assign(runtime.env, {
    DB: d1OnSqlite(sqlite),
    OPS_EMAIL_SHA256S:
      ' 0000 , AF3C82544F648B38DC7D403473BB4B957CD04353AFD9096FA871C1E469656C8C ',
    EMAIL: { send },
    BETTER_AUTH_URL: 'https://artifactshare.example',
    APP_ENV: 'development',
  })
  const at = '2026-12-10T01:00:00.000Z'
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at, plan) VALUES ('ws1', 'Sample <Inc>', '${at}', 'team');
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id, locale)
      VALUES ('owner', 'owner@example.com', 'Sato', '${at}', '${at}', 'ws1', 'ja'),
             ('ops', 'ops@example.com', 'Ops', '${at}', '${at}', 'ws1', 'en');
    INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
      VALUES ('ws1', 'owner', 'owner', 'active', '${at}', '${at}');
    INSERT INTO skill_early_access_requests
      (id, workspace_id, requested_by_user_id, use_cases, ai_tools, note, status, created_at, updated_at)
      VALUES ('req1', 'ws1', 'owner', '["tech-docs","reports"]', '["claude"]', 'Formats differ.', 'pending', '${at}', '${at}');
  `)
})

function load(query: string, who: string | null = 'ops') {
  const request = new Request(`${BASE}${query}`)
  return loader({
    request,
    url: new URL(request.url),
    params: {},
    context: routeContext({ user: who ? user(who) : null }),
  } as never)
}

function post(body: Record<string, string>, who = 'ops') {
  const request = new Request(BASE, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  return action({
    request,
    url: new URL(request.url),
    params: {},
    context: routeContext({ user: user(who) }),
  } as never) as Promise<Response>
}

const skillsOn = () =>
  isFlagOn(
    'skills',
    { workspaceId: 'ws1' },
    {
      APP_ENV: 'production',
      FLAGS: { getBooleanValue: async () => false },
      DB: runtime.env.DB as D1Database,
    },
  )

describe('skills early access ops page', () => {
  test('answers 404 to anyone whose verified email is not listed', async () => {
    for (const who of [null, 'owner'])
      await expect(load('', who)).rejects.toMatchObject({ status: 404 })
    await expect(
      post({ id: 'req1', move: 'approve' }, 'owner'),
    ).rejects.toMatchObject({
      status: 404,
    })
    const unverified = new Request(BASE)
    await expect(
      loader({
        request: unverified,
        url: new URL(unverified.url),
        params: {},
        context: routeContext({
          user: { ...user('ops'), emailVerified: false },
        }),
      } as never),
    ).rejects.toMatchObject({ status: 404 })
    runtime.env.OPS_EMAIL_SHA256S = undefined
    await expect(load('')).rejects.toMatchObject({ status: 404 })
  })

  test('lists pending requests with counts and the selected detail', async () => {
    const data = await load('?id=req1')
    expect(data.counts).toEqual({ pending: 1, approved: 0, declined: 0 })
    expect(data.rows).toEqual([
      expect.objectContaining({
        workspaceName: 'Sample <Inc>',
        plan: 'Team',
        memberCount: 1,
        useCases: '技術文書・振り返り、社内レポート',
      }),
    ])
    expect(data.detail).toMatchObject({
      applicant: 'Sato（所有者）',
      aiTools: 'Claude',
      note: 'Formats differ.',
    })
  })

  test('pending rows past three business days say so in words', async () => {
    const today = new Date().toISOString()
    sqlite.exec(
      `UPDATE skill_early_access_requests SET created_at = '${today}' WHERE id = 'req1'`,
    )
    expect((await load('')).rows).toEqual([
      expect.objectContaining({ id: 'req1', waited: '当日', late: false }),
    ])
    sqlite.exec(
      `UPDATE skill_early_access_requests SET created_at = '2026-01-05T01:00:00.000Z' WHERE id = 'req1'`,
    )
    expect((await load('')).rows).toEqual([
      expect.objectContaining({
        id: 'req1',
        waited: expect.stringMatching(/^\d+ 営業日・目安超過$/),
        late: true,
      }),
    ])
  })

  test('approving grants skills and emails the applicant', async () => {
    await expect(skillsOn()).resolves.toBe(false)
    const response = await post({ id: 'req1', move: 'approve' })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe(
      '/ops/skills-early-access?id=req1&done=approved%3Asent',
    )
    await expect(skillsOn()).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        subject: 'Sample <Inc>でスキルを使えるようになりました',
      }),
    )
    const again = await post({ id: 'req1', move: 'approve' })
    expect(again.headers.get('Location')).toContain('done=stale')
    expect(send).toHaveBeenCalledTimes(1)

    const revoked = await post({ id: 'req1', move: 'revoke' })
    expect(revoked.headers.get('Location')).toContain('done=revoked')
    await expect(skillsOn()).resolves.toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('declining needs a reason and mails it with the reapply date', async () => {
    const preview = await load('?id=req1&confirm=decline')
    expect(preview.declineReason).toContain('順に有効にしています')
    expect(preview.declinePreview?.subject).toBe(
      'スキルの先行利用の申し込みについて',
    )
    expect(
      (await post({ id: 'req1', move: 'decline', reason: ' ' })).headers.get(
        'Location',
      ),
    ).toContain('done=stale')
    const response = await post({
      id: 'req1',
      move: 'decline',
      reason: 'Not yet.',
    })
    expect(response.headers.get('Location')).toContain('done=declined%3Asent')
    expect(send.mock.calls[0]?.[0].text).toContain('理由: Not yet.')
    const declined = await load('?status=declined')
    expect(declined.counts).toEqual({ pending: 0, approved: 0, declined: 1 })
    await expect(skillsOn()).resolves.toBe(false)
  })
})
