import type { CliAuthority } from '~/lib/cli-authority-policy'
import { describe, expect, test } from 'vitest'
import { actorFrom } from './actor'

const human = { id: 'u1', kind: 'human' as const, workspaceId: 'ws1' }
const bot = { ...human, kind: 'bot' as const }
const agent = {
  kind: 'agent' as const,
  familyId: 'family-1',
  workspaceId: 'ws1',
  projectId: 'project-1',
  projectNameSnapshot: 'Project',
  agentProfileId: 'agent-1',
}
const publisher = {
  kind: 'publisher' as const,
  familyId: 'family-2',
  workspaceId: 'ws1',
  publisherClientId: 'client-1',
  publisherClientName: 'Publisher',
}
const bootstrap = {
  kind: 'bootstrap' as const,
  preset: 'agent' as const,
  workspaceId: 'ws1',
  projectId: 'project-1',
  expiresAt: '2026-09-14T00:00:00.000Z',
}
const mcp = {
  via: 'mcp' as const,
  client: { kind: 'oauth_client' as const, id: 'oauth-1' },
}

describe('actorFrom', () => {
  test.each([
    ['a browser session', human, null, { via: 'web' as const }, 'human'],
    [
      'an unrestricted CLI token',
      human,
      { kind: 'unrestricted' as const },
      { via: 'cli' as const },
      'human',
    ],
    ['an MCP session', human, null, mcp, 'human'],
    [
      'a person on an agent token',
      human,
      agent,
      { via: 'web' as const },
      'agent',
    ],
    ['a bot on an agent token', bot, agent, { via: 'web' as const }, 'agent'],
    [
      'a publisher token',
      human,
      publisher,
      { via: 'web' as const },
      'publisher',
    ],
  ])('makes an actor for %s', (_, user, authority, channel, kind) => {
    expect(actorFrom(user, authority, channel)).toMatchObject({
      kind,
      user: { id: 'u1', kind: user.kind },
      channel: kind === 'human' ? channel : { via: 'cli' },
    })
  })

  test.each([
    ['a bot without an agent token', bot, null, { via: 'cli' as const }],
    [
      'a bot on an unrestricted token',
      bot,
      { kind: 'unrestricted' as const },
      { via: 'cli' as const },
    ],
    ['a bot on a publisher token', bot, publisher, { via: 'cli' as const }],
    ['a bootstrap token', human, bootstrap, { via: 'cli' as const }],
    [
      'an unknown authority',
      human,
      { kind: 'unknown' } as unknown as CliAuthority,
      { via: 'cli' as const },
    ],
  ])('makes no actor for %s', (_, user, authority, channel) => {
    expect(actorFrom(user, authority, channel)).toBeNull()
  })
})
