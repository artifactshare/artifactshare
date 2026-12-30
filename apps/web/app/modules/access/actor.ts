import type {
  AppWriteAuthority,
  CliAuthority,
} from '~/lib/cli-authority-policy'

export type ActorUser = {
  id: string
  kind: 'human' | 'bot'
  email?: string | null
  emailVerified?: boolean
  workspaceId: string
  hd?: string | null
  msTenantId?: string | null
  selfUploadEnabled?: boolean
}

type HumanActorUser = ActorUser & { kind: 'human' }
type PublisherAuthority = Extract<CliAuthority, { kind: 'publisher' }>
type AgentAuthority = Extract<CliAuthority, { kind: 'agent' }>

export type ActorChannel =
  | { via: 'web' }
  | { via: 'cli' }
  | { via: 'api' }
  | {
      via: 'mcp'
      client: { kind: 'oauth_client' | 'development'; id: string | null }
    }

export type Actor =
  | { kind: 'human'; user: HumanActorUser; channel: ActorChannel }
  | {
      kind: 'publisher'
      user: HumanActorUser
      channel: { via: 'cli' }
      authority: PublisherAuthority
    }
  | {
      kind: 'app'
      user: HumanActorUser
      channel: { via: 'api' }
      authority: AppWriteAuthority
    }
  | {
      kind: 'agent'
      user: ActorUser
      channel: { via: 'cli' }
      authority: AgentAuthority
    }

export function actorFrom(
  user: ActorUser,
  authority: CliAuthority | null,
  humanChannel: ActorChannel,
): Actor | null {
  if (authority === null || authority.kind === 'unrestricted')
    return user.kind === 'human'
      ? {
          kind: 'human',
          user: { ...user, kind: 'human' },
          channel: humanChannel,
        }
      : null
  switch (authority.kind) {
    case 'publisher':
      return user.kind === 'human'
        ? {
            kind: 'publisher',
            user: { ...user, kind: 'human' },
            channel: { via: 'cli' },
            authority,
          }
        : null
    case 'agent':
      return { kind: 'agent', user, channel: { via: 'cli' }, authority }
    case 'bootstrap':
      return null
    default: {
      authority satisfies never
      return null
    }
  }
}
