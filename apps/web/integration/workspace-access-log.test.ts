import { expect, test } from 'vitest'
import { worker } from './worker-harness'

const NAME = 'access-log-workspace'
const AT = Date.parse('2026-12-31T12:00:00.000Z')

test('the access log of a workspace answers a search from its own storage', async () => {
  const env = await worker.getEnv()
  const log = () => env.WORKSPACE_ACCESS_LOG.getByName(NAME)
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
  await log().record(NAME, access)
  await log().record(NAME, { ...access, at: AT + 1_000 })
  await log().record(NAME, { ...access, at: AT + 90_000 })
  expect(
    await log().search({
      from: null,
      until: null,
      before: null,
      person: 'mate@example.com',
      file: { ids: [], name: 'plan' },
      type: null,
      limit: 50,
    }),
  ).toMatchObject([
    { created_at: '2026-12-31T12:01:30.000Z', subject_name: 'Plan' },
    { created_at: '2026-12-31T12:00:00.000Z', actor_email: 'mate@example.com' },
  ])
  const storage = await worker.getDurableObjectStorage('WorkspaceAccessLog', {
    name: NAME,
  })
  expect(
    await storage.exec('SELECT count(*) AS n FROM accesses_202612'),
  ).toEqual([{ n: 2 }])
})
