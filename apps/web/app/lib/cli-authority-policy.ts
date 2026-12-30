import type { DB } from '~/types/db'

export type CliAuthority =
  | { kind: 'unrestricted' }
  | {
      kind: 'bootstrap'
      preset: 'unrestricted' | 'agent' | 'publisher'
      publisherClientId?: string
      publisherClientName?: string
      workspaceId: string | null
      projectId: string | null
      expiresAt: string
    }
  | {
      kind: 'publisher'
      familyId: string
      workspaceId: string
      publisherClientId: string
      publisherClientName: string
    }
  | {
      kind: 'agent'
      familyId: string
      workspaceId: string
      projectId: string
      projectNameSnapshot: string
      ordinaryBot?: boolean
      approvedProjects?: { id: string; name: string }[]
      agentProfileId: string
    }

export type AppAuthority = { kind: 'app'; appId: string; workspaceId: string }

export type AppWriteAuthority = AppAuthority & { publisherClientId: string }

export type WriteAuthority = CliAuthority | AppWriteAuthority

export function publisherWriteAuthority(
  authority: WriteAuthority | null | undefined,
) {
  return authority?.kind === 'publisher' || authority?.kind === 'app'
    ? authority
    : null
}

export function cliAgentAuthority(authority: CliAuthority | null | undefined) {
  return authority?.kind === 'agent' ? authority : null
}

export function cliWriteAuthority(
  authority: WriteAuthority | null | undefined,
) {
  if (!authority) return null
  switch (authority.kind) {
    case 'agent':
      return authority
    case 'unrestricted':
    case 'bootstrap':
      return null
    case 'publisher':
    case 'app':
      return 'denied'
    default: {
      authority satisfies never
      return 'denied'
    }
  }
}

export function allowsHumanCliMutation(
  authority: CliAuthority | null | undefined,
  allowBootstrap = false,
) {
  if (!authority) return true
  switch (authority.kind) {
    case 'unrestricted':
      return true
    case 'bootstrap':
      return allowBootstrap
    case 'agent':
    case 'publisher':
      return false
    default: {
      authority satisfies never
      return false
    }
  }
}

export function isRecognizedCliPreset(
  preset: DB['cli_family_authorities']['preset'] | null,
) {
  if (preset === null) return false
  switch (preset) {
    case 'unrestricted':
    case 'agent':
    case 'publisher':
      return true
    default: {
      preset satisfies never
      return false
    }
  }
}

export function isRecognizedCliSessionKind(
  kind: DB['cli_session_authorities']['kind'] | null,
) {
  if (kind === null) return false
  switch (kind) {
    case 'bootstrap':
    case 'family':
      return true
    default: {
      kind satisfies never
      return false
    }
  }
}
