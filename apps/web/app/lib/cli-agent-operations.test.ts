import { cliAuthority } from '~/test/typed-fakes/cli-authority'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { describe, expect, test } from 'vitest'
import {
  allowsCliOperation,
  cliScopeDeniedResponse,
} from './cli-agent-operations'

const agent = cliAuthority.agent()

describe('agent operation declaration', () => {
  test('allows the bounded read, publish, append and comment surface', () => {
    expect(allowsCliOperation(agent, 'GET', '/api/cli/artifacts')).toBe(true)
    expect(
      allowsCliOperation(agent, 'GET', '/api/cli/artifacts/a1/versions'),
    ).toBe(true)
    expect(
      allowsCliOperation(
        { kind: 'publisher' } as CliAuthority,
        'GET',
        '/api/cli/artifacts/a1/versions',
      ),
    ).toBe(false)
    expect(
      allowsCliOperation(agent, 'POST', '/api/cli/artifacts/a1/comments'),
    ).toBe(true)
    expect(allowsCliOperation(agent, 'POST', '/api/shareables/uploads')).toBe(
      true,
    )
  })

  test('allows an agent to publish a skill, but no other scoped credential', () => {
    expect(allowsCliOperation(agent, 'POST', '/api/cli/skills')).toBe(true)
    for (const other of [cliAuthority.publisher(), cliAuthority.bootstrap()])
      expect(allowsCliOperation(other, 'POST', '/api/cli/skills')).toBe(false)
    expect(
      allowsCliOperation(agent, 'POST', '/api/cli/skills/abc123def4'),
    ).toBe(false)
  })

  test('allows reading skills and their files but not setting defaults', () => {
    for (const path of [
      '/api/cli/skills/default',
      '/api/cli/skills/abc123def4',
      '/api/cli/skills/abc123def4/files/references/style.md',
    ]) {
      expect(allowsCliOperation(agent, 'GET', path)).toBe(true)
      expect(allowsCliOperation(cliAuthority.publisher(), 'GET', path)).toBe(
        false,
      )
    }
    expect(
      allowsCliOperation(agent, 'GET', '/api/cli/skills/abc123def4/versions'),
    ).toBe(false)
    expect(allowsCliOperation(agent, 'PUT', '/api/cli/skills/default')).toBe(
      false,
    )
  })

  test('denies edit, move, project management and unknown routes', () => {
    expect(
      allowsCliOperation(agent, 'POST', '/api/cli/shareables/a1/edit'),
    ).toBe(false)
    expect(
      allowsCliOperation(agent, 'POST', '/api/cli/shareables/a1/move'),
    ).toBe(false)
    expect(allowsCliOperation(agent, 'POST', '/api/cli/projects')).toBe(false)
    expect(allowsCliOperation(agent, 'GET', '/api/cli/resolve')).toBe(false)
    expect(allowsCliOperation(agent, 'GET', '/api/cli/future')).toBe(false)
  })

  test('limits bootstrap sessions to diagnosis and credential creation', () => {
    const bootstrap = {
      kind: 'bootstrap' as const,
      preset: 'agent' as const,
      workspaceId: 'ws1',
      projectId: 'project-1',
      expiresAt: '2099-01-01T00:00:00.000Z',
    }
    expect(allowsCliOperation(bootstrap, 'GET', '/api/cli/whoami')).toBe(true)
    expect(allowsCliOperation(bootstrap, 'GET', '/api/cli/artifacts')).toBe(
      false,
    )
  })

  test('returns the stable default-deny envelope', async () => {
    const response = cliScopeDeniedResponse()
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'scope-denied',
        recovery: { kind: 'ask_human' },
      },
      agent_recoverable: false,
      requires_human: true,
    })
  })
})

test.each([
  ['GET', '/api/cli/artifacts'],
  ['GET', '/api/cli/doctor'],
  ['GET', '/api/cli/resolve'],
  ['GET', '/api/cli/projects'],
  ['POST', '/api/cli/projects'],
  ['POST', '/api/cli/projects/project-1'],
  ['GET', '/api/cli/artifacts/abc123def4'],
  ['DELETE', '/api/cli/artifacts/abc123def4'],
  ['GET', '/api/cli/artifacts/abc123def4/download'],
  ['GET', '/api/cli/artifacts/abc123def4/download/index.html'],
  ['GET', '/api/cli/artifacts/abc123def4/comments'],
  ['POST', '/api/cli/artifacts/abc123def4/comments'],
  ['POST', '/api/cli/artifacts/abc123def4/append'],
  ['POST', '/api/cli/shareables/abc123def4/edit'],
  ['POST', '/api/cli/shareables/abc123def4/move'],
  ['POST', '/api/shareables/uploads'],
  ['POST', '/api/shareables/abc123def4/versions'],
])('denies unknown authority for %s %s', (method, path) => {
  expect(
    allowsCliOperation(
      { kind: 'unknown' } as unknown as CliAuthority,
      method,
      path,
    ),
  ).toBe(false)
})

const publisher = {
  kind: 'publisher' as const,
  familyId: 'family-1',
  workspaceId: 'ws1',
  publisherClientId: 'client-1',
  publisherClientName: 'Reports',
}
test.each([
  ['GET', '/api/cli/whoami'],
  ['GET', '/api/cli/doctor'],
  ['POST', '/api/cli/auth/refresh-credentials'],
  ['POST', '/api/shareables/uploads'],
  ['POST', '/api/shareables/abc123def4/versions'],
  ['GET', '/api/cli/artifacts/abc123def4/download'],
  ['GET', '/api/cli/artifacts/abc123def4'],
  ['DELETE', '/api/cli/artifacts/abc123def4'],
  ['POST', '/api/cli/shareables/abc123def4/edit'],
  ['PATCH', '/api/cli/shareables/abc123def4/edit'],
])('publisher allows %s %s', (method, path) =>
  expect(allowsCliOperation(publisher, method, path)).toBe(true),
)
test.each([
  ['GET', '/api/cli/artifacts'],
  ['GET', '/api/cli/artifacts/abc123def4/download/index.html'],
  ['GET', '/api/cli/artifacts/abc123def4/download/'],
  ['POST', '/api/cli/artifacts/abc123def4/comments'],
  ['GET', '/api/cli/artifacts/abc123def4/comments'],
  ['POST', '/api/cli/artifacts/abc123def4/append'],
  ['GET', '/api/cli/resolve'],
  ['GET', '/api/cli/projects'],
  ['POST', '/api/cli/projects'],
  ['DELETE', '/api/shareables/abc123def4'],
  ['PATCH', '/api/shareables/abc123def4'],
  ['GET', '/api/shareables/abc123def4/versions'],
  ['POST', '/api/cli/shareables/abc123def4/move'],
  ['PUT', '/api/shareables/uploads'],
])('publisher denies %s %s', (method, path) =>
  expect(allowsCliOperation(publisher, method, path)).toBe(false),
)

test('search query parameters preserve the existing list credential allowlist', () => {
  const pathname = new URL(
    'https://example.test/api/cli/artifacts?q=body&owner_user_ids=owner&date_field=updated&days=7',
  ).pathname
  expect(allowsCliOperation(agent, 'GET', pathname)).toBe(true)
  for (const authority of [cliAuthority.publisher(), cliAuthority.bootstrap()])
    expect(allowsCliOperation(authority, 'GET', pathname)).toBe(false)
})

const scoped = [
  cliAuthority.agent(),
  cliAuthority.bootstrap(),
  cliAuthority.publisher(),
]
test.each([
  ['POST', '/api/cli/artifacts/abc123def4/adopt'],
  ['POST', '/api/cli/shareables/abc123def4/move'],
  ['GET', '/api/cli/resolve'],
  ['POST', '/api/cli/projects'],
  ['POST', '/api/cli/projects/project-1'],
  ['PUT', '/api/cli/skills/default'],
])('denies every scoped credential %s %s', (method, path) => {
  for (const authority of scoped)
    expect(allowsCliOperation(authority, method, path)).toBe(false)
})

test.each([
  ['DELETE', '/api/cli/artifacts/abc123def4'],
  ['POST', '/api/cli/shareables/abc123def4/edit'],
  ['PATCH', '/api/cli/shareables/abc123def4/edit'],
])('only the publisher scope may %s %s', (method, path) => {
  expect(allowsCliOperation(cliAuthority.agent(), method, path)).toBe(false)
  expect(allowsCliOperation(cliAuthority.bootstrap(), method, path)).toBe(false)
})

test.each([
  ['GET', '/api/cli/artifacts'],
  ['GET', '/api/cli/projects'],
  ['GET', '/api/cli/artifacts/abc123def4/versions'],
  ['GET', '/api/cli/artifacts/abc123def4/comments'],
  ['POST', '/api/cli/artifacts/abc123def4/comments'],
  ['POST', '/api/cli/artifacts/abc123def4/append'],
  ['GET', '/api/cli/artifacts/abc123def4/download/index.html'],
])('only the agent scope may %s %s', (method, path) => {
  expect(allowsCliOperation(cliAuthority.publisher(), method, path)).toBe(false)
  expect(allowsCliOperation(cliAuthority.bootstrap(), method, path)).toBe(false)
})
