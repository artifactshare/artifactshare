import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { workerEnv } from '../app/test/typed-fakes/worker-env'
import {
  startWorkerDatabase,
  workerRuntimeEnv,
} from '../app/test/worker-runtime'

vi.mock('cloudflare:workers', async () =>
  (await import('../app/test/worker-runtime')).workerRuntimeModule(),
)

const { SkillEarlyAccessOps } = await import('./app')
const { isFlagOn } = await import('../app/lib/feature-flags.server')

const AT = '2026-12-10T01:00:00.000Z'

let sqlite: DatabaseSync
const sent: Array<{ to: string; subject: string }> = []

beforeEach(() => {
  sqlite = startWorkerDatabase()
  sent.length = 0
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at, plan) VALUES ('ws1', 'Sample Inc', '${AT}', 'team');
    INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, locale)
      VALUES ('owner', 'owner@example.com', 1, 'Sato', '${AT}', '${AT}', 'ws1', 'en'),
             ('ops', 'ops@example.com', 1, 'Ops', '${AT}', '${AT}', 'ws1', 'en');
    INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
      VALUES ('ws1', 'owner', 'owner', 'active', '${AT}', '${AT}');
    INSERT INTO skill_early_access_requests
      (id, workspace_id, requested_by_user_id, use_cases, ai_tools, status, created_at, updated_at)
      VALUES ('req1', 'ws1', 'owner', '["reports"]', '["claude"]', 'pending', '${AT}', '${AT}');
  `)
})

function entrypoint() {
  const env = {
    ...workerEnv(),
    DB: workerRuntimeEnv.DB,
    EMAIL: {
      send: async (message: { to: string; subject: string }) => {
        sent.push({ to: message.to, subject: message.subject })
      },
    },
  } as unknown as Cloudflare.Env
  return new SkillEarlyAccessOps({} as ExecutionContext, env)
}

const skillsOn = () =>
  isFlagOn(
    'skills',
    { workspaceId: 'ws1' },
    {
      APP_ENV: 'production',
      FLAGS: { getBooleanValue: async () => false },
      DB: workerRuntimeEnv.DB!,
    },
  )

test('the ops entrypoint lists a request, approves it, and turns skills on', async () => {
  const ops = entrypoint()
  const listed = await ops.list({ tab: 'pending', id: 'req1' })
  expect(listed.counts).toEqual({ pending: 1, approved: 0, declined: 0 })
  expect(listed.rows.map((row) => row.id)).toEqual(['req1'])
  expect(listed.detail).toMatchObject({
    workspaceName: 'Sample Inc',
    applicant: { name: 'Sato', locale: 'en' },
    declineTemplate: expect.stringContaining('For now'),
  })

  await expect(
    ops.decide({
      id: 'req1',
      move: 'approve',
      operatorEmail: 'OPS@example.com',
    }),
  ).resolves.toEqual({ kind: 'approved', email: 'sent' })
  await expect(skillsOn()).resolves.toBe(true)
  expect(sent).toEqual([
    { to: 'owner@example.com', subject: 'Skills are now on for Sample Inc' },
  ])
  const after = await ops.list({ tab: 'approved' })
  expect(after.counts).toEqual({ pending: 0, approved: 1, declined: 0 })
})

test('the ops entrypoint rejects malformed input before touching data', async () => {
  const ops = entrypoint()
  await expect(
    ops.decide({ id: 'req1', move: 'grant', operatorEmail: 'ops@example.com' }),
  ).rejects.toThrow()
  await expect(
    ops.decide({ id: 'req1', move: 'approve', operatorEmail: 'not-an-email' }),
  ).rejects.toThrow()
  await expect(ops.list({ tab: 'archived' })).resolves.toMatchObject({
    tab: 'pending',
  })
  await expect(skillsOn()).resolves.toBe(false)
})
