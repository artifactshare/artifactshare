import type { CliAuthority } from '~/lib/cli-authority-policy'
import {
  agentAuthority,
  botSessionUser,
  publisherAuthority,
  sessionUser,
} from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { securityAuditFixture } from '~/test/security-audit-fixture'
import { beforeEach, expect, test, vi } from 'vitest'
const authorize = vi.hoisted(() => vi.fn())
const history = vi.hoisted(() => vi.fn())
const routeDb = vi.hoisted(() => ({ current: {} as unknown }))
vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({
  withDb: (fn: (db: unknown) => unknown) => fn(routeDb.current),
}))
vi.mock('~/modules/access', async (original) => ({
  ...(await original<typeof import('~/modules/access')>()),
  authorizeAgentArtifactRead: authorize,
}))
vi.mock('~/services/artifact/artifact-versions.server', () => ({
  getArtifactVersions: history,
}))
import { loader } from './api.cli.artifacts.$id.versions'

let authority: CliAuthority | null = null

const args = () =>
  ({
    context: routeContext({
      user: sessionUser({ id: 'u1', workspaceId: 'ws1' }),
      cliAuthority: authority,
    }),
    params: { id: 'abc123def4' },
    url: new URL(
      'https://example.com/api/cli/artifacts/abc123def4/versions?cursor=next',
    ),
  }) as never
beforeEach(() => {
  vi.clearAllMocks()
  authority = null
  routeDb.current = {}
})
test('human history forwards pagination and returns validated metadata', async () => {
  const data = {
    id: 'abc123def4',
    retain_versions: 3,
    version_count: 1,
    total_size_bytes: 42,
    versions: [],
    limit: 50,
    has_more: false,
    next_cursor: null,
  }
  history.mockResolvedValue({ kind: 'ok', data })
  const response = await loader(args())
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(data)
  expect(history).toHaveBeenCalledWith({}, expect.anything(), {
    id: 'abc123def4',
    cursor: 'next',
  })
})
test('publisher history remains scope denied', async () => {
  authority = publisherAuthority()
  expect((await loader(args())).status).toBe(403)
  expect(history).not.toHaveBeenCalled()
})
test('agent denied and missing viewer retain 404 and 401 precedence', async () => {
  authority = agentAuthority()
  for (const [kind, status] of [
    ['denied', 404],
    ['missing-viewer', 401],
  ]) {
    authorize.mockResolvedValue({ kind })
    expect((await loader(args())).status).toBe(status)
  }
  expect(history).not.toHaveBeenCalled()
})
test('authorized agent passes its resolved viewer to history', async () => {
  authority = agentAuthority()
  authorize.mockResolvedValue({
    kind: 'authorized',
    authorization: { viewerWorkspaceId: 'ws1' },
  })
  history.mockResolvedValue({ kind: 'not-found' })
  const response = await loader(args())
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ error: { code: 'not-found' } })
  expect(history).toHaveBeenCalledWith(
    {},
    expect.anything(),
    expect.objectContaining({
      agentReadAuthorization: { viewerWorkspaceId: 'ws1' },
    }),
  )
})
test('invalid cursor uses validation-failed with restart advice', async () => {
  history.mockResolvedValue({ kind: 'invalid-cursor' })
  const response = await loader(args())
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    error: {
      code: 'validation-failed',
      message: expect.stringContaining('Restart without --cursor'),
    },
  })
})
test('a bot reading history leaves an audit row and a failed write keeps the read', async () => {
  const data = {
    id: 'abc123def4',
    retain_versions: 3,
    version_count: 1,
    total_size_bytes: 42,
    versions: [],
    limit: 50,
    has_more: false,
    next_cursor: null,
  }
  authorize.mockResolvedValue({
    kind: 'authorized',
    authorization: { viewerWorkspaceId: 'ws1' },
  })
  history.mockResolvedValue({ kind: 'ok', data })
  for (const broken of [false, true]) {
    const audit = securityAuditFixture()
    routeDb.current = audit.db
    if (broken) await audit.breakAuditTable()
    const response = await loader({
      context: routeContext({
        user: botSessionUser(),
        cliAuthority: agentAuthority(),
        ctx: audit.ctx,
      }),
      params: { id: 'abc123def4' },
      url: new URL('https://example.com/api/cli/artifacts/abc123def4/versions'),
    } as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(data)
    if (broken) await audit.settled()
    else
      expect(await audit.records()).toMatchObject([
        {
          actor_type: 'bot',
          actor_id: 'bot1',
          subject_type: 'shareable',
          subject_id: 'abc123def4',
          action: 'artifact.read',
        },
      ])
  }
})
