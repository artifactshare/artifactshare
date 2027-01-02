import { expect, test } from 'vitest'
import { fileAccessReader } from '../app/services/audit/access-log-search'
import { worker } from './worker-harness'

const NAME = 'access-log-workspace'
const AT = Date.parse('2026-11-30T12:00:00.000Z')

test('the access log of a workspace answers a search from its own storage', async () => {
  const env = await worker.getEnv()
  const log = env.WORKSPACE_ACCESS_LOG.getByName(NAME)
  const access = {
    type: 'artifact.view',
    at: AT,
    file: { id: 'file1', name: 'Plan' },
    actor: {
      id: 'mate',
      email: 'mate@example.com',
      name: 'Mate',
      kind: 'human',
    },
    via: 'web',
    clientName: null,
  } as const
  await log.record(NAME, access)
  await log.record(NAME, { ...access, at: AT + 1_000 })
  await log.record(NAME, { ...access, at: AT + 90_000 })
  const search = fileAccessReader(
    { plan: async (filter) => await log.plan(filter) },
    env.BUCKET,
    {
      from: null,
      until: null,
      person: 'mate@example.com',
      file: { ids: [], name: 'plan' },
      type: null,
    },
  )
  expect(await search({ before: null, limit: 50 })).toMatchObject([
    { created_at: '2026-11-30T12:01:30.000Z', subject_name: 'Plan' },
    { created_at: '2026-11-30T12:00:00.000Z', actor_email: 'mate@example.com' },
  ])
})
