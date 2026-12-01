import type { SessionUser } from '~/lib/user'
import { bridgeAuthority, sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import * as authorityPolicy from '~/lib/cli-authority-policy'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const createDbMock = vi.hoisted(() => vi.fn())
const executeBridgeRequestMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireBridgeBearerMiddleware: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({ createDb: createDbMock }))
vi.mock('~/services/bridge/bridge-publishing.server', () => ({
  executeBridgeRequest: executeBridgeRequestMock,
}))

import { action } from './api.bridge.v1.requests'

const bridgeCredential = bridgeAuthority({
  fallbackProjectId: 'fallback-1',
  sourceKind: 'qm',
  externalWorkspaceId: 'slack-ws-1',
})

// The compiler regression covers this shared guard; keep both routes using it.
const bridgeGuardSpy = vi.spyOn(authorityPolicy, 'bridgeCliAuthority')

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

beforeEach(() => {
  bridgeGuardSpy.mockClear()
  authority = bridgeCredential
  viewer = sessionUser({ id: 'bot1', hd: 'example.com' })
  createDbMock.mockReset().mockReturnValue({})
  executeBridgeRequestMock.mockReset().mockResolvedValue({
    kind: 'ok',
    result: {
      artifact: {
        id: 'artifact-1',
        url: 'https://artifactshare.test/a/artifact-1',
        title: 'Report',
      },
      project: { id: 'project-1', name: 'Design' },
      visibility: 'private',
      versionId: 'version-1',
      replayed: false,
      mappingCreated: true,
      projectCreated: true,
    },
  })
})

describe('/api/bridge/v1/requests', () => {
  test('passes the bounded multipart request to the bridge service', async () => {
    const metadata = { schema_version: 1, request_id: 'request-1' }
    const form = new FormData()
    form.set('metadata', JSON.stringify(metadata))
    form.append(
      'file',
      new File(['hello'], 'file-0', { type: 'text/markdown' }),
    )

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          body: form,
        },
      ),
    } as never)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      schema_version: 1,
      ok: true,
      data: {
        artifact: {
          id: 'artifact-1',
          url: 'https://artifactshare.test/a/artifact-1',
          title: 'Report',
        },
        project: { id: 'project-1', name: 'Design' },
        visibility: 'private',
        version_id: 'version-1',
        replayed: false,
        mapping_created: true,
        project_created: true,
      },
    })
    expect(executeBridgeRequestMock).toHaveBeenCalledWith(
      expect.anything(),
      authority,
      expect.objectContaining({ id: 'bot1' }),
      metadata,
      [expect.any(File)],
      'https://artifactshare.test',
    )
  })

  test('rejects non-bridge credentials before parsing the body', async () => {
    authority = { kind: 'unrestricted' }
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          body: 'not multipart',
        },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'unsupported-authority' },
    })
    expect(executeBridgeRequestMock).not.toHaveBeenCalled()
  })

  test('returns a bounded 413 for an oversized multipart header', async () => {
    const boundary = 'bridge-boundary'
    const body = [
      `--${boundary}`,
      `X-Oversized: ${'a'.repeat(8_200)}`,
      'Content-Disposition: form-data; name="metadata"',
      '',
      '{}',
      `--${boundary}--`,
      '',
    ].join('\r\n')
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body,
        },
      ),
    } as never)

    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'payload-too-large' },
    })
    expect(executeBridgeRequestMock).not.toHaveBeenCalled()
  })

  test('returns bridge JSON for malformed multipart input', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/form-data' },
          body: 'missing boundary',
        },
      ),
    } as never)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      schema_version: 1,
      ok: false,
      error: { code: 'invalid-context' },
    })
    expect(executeBridgeRequestMock).not.toHaveBeenCalled()
  })

  test('rejects duplicate metadata parts', async () => {
    const form = new FormData()
    form.append('metadata', JSON.stringify({ schema_version: 1 }))
    form.append('metadata', JSON.stringify({ schema_version: 1 }))

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        { method: 'POST', body: form },
      ),
    } as never)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'invalid-context' },
    })
    expect(executeBridgeRequestMock).not.toHaveBeenCalled()
  })

  test('returns a retryable bridge error for unexpected service failures', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    executeBridgeRequestMock.mockRejectedValue(new Error('D1 unavailable'))
    const form = new FormData()
    form.set('metadata', JSON.stringify({ schema_version: 1 }))

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        { method: 'POST', body: form },
      ),
    } as never)

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({
      schema_version: 1,
      ok: false,
      error: {
        code: 'internal-error',
        retryable: true,
        retry_after_ms: 1_000,
      },
    })
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  test('keeps placement refusals non-disclosing with the existing retry envelope', async () => {
    executeBridgeRequestMock.mockResolvedValue({ kind: 'upload-failed' })
    const form = new FormData()
    form.set('metadata', JSON.stringify({ schema_version: 1 }))
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          body: form,
        },
      ),
    } as never)
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      schema_version: 1,
      ok: false,
      error: {
        code: 'upload-failed',
        message: 'The bridge operation failed.',
        retryable: true,
        retry_after_ms: 1_000,
      },
    })
  })

  test('preserves retry metadata for an in-progress idempotency lease', async () => {
    executeBridgeRequestMock.mockResolvedValue({
      kind: 'idempotency-in-progress',
    })
    const form = new FormData()
    form.set('metadata', JSON.stringify({ schema_version: 1 }))
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request(
        'https://artifactshare.test/api/bridge/v1/requests',
        {
          method: 'POST',
          body: form,
        },
      ),
    } as never)
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'idempotency-in-progress',
        retryable: true,
        retry_after_ms: 1_000,
      },
    })
  })
})

test.each([null, 'unrestricted', 'bootstrap', 'agent', 'unknown'])(
  'rejects %s before bridge execution or body consumption',
  async (kind) => {
    authority = kind === null ? null : ({ kind } as unknown as CliAuthority)
    const request = new Request('https://example.test/api/bridge/v1/requests', {
      method: 'POST',
      body: 'unconsumed',
    })
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request,
    } as never)
    expect(bridgeGuardSpy).toHaveBeenCalledWith(kind === null ? null : { kind })
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'unsupported-authority',
        message: 'This credential is not a bridge authority.',
      },
    })
    expect(executeBridgeRequestMock).not.toHaveBeenCalled()
    expect(request.bodyUsed).toBe(false)
  },
)
