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
  | {
      kind: 'bridge'
      familyId: string
      bridgeAuthorityId: string
      workspaceId: string
      fallbackProjectId: string
      agentProfileId: string
      sourceKind: string
      sourceInstallationId: string
      externalWorkspaceId: string
    }

export function cliReadAuthority(authority: CliAuthority | null | undefined) {
  if (!authority) return null
  switch (authority.kind) {
    case 'publisher':
      return 'denied'
    case 'agent':
      return authority
    case 'unrestricted':
    case 'bootstrap':
    case 'bridge':
      return null
    default: {
      const unexpected: never = authority
      void unexpected
      return 'denied'
    }
  }
}

export function cliWriteAuthority(authority: CliAuthority | null | undefined) {
  if (!authority) return null
  switch (authority.kind) {
    case 'agent':
      return authority
    case 'unrestricted':
    case 'bootstrap':
      return null
    case 'bridge':
    case 'publisher':
      return 'denied'
    default: {
      const unexpected: never = authority
      void unexpected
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
    case 'bridge':
    case 'publisher':
      return false
    default: {
      const unexpected: never = authority
      void unexpected
      return false
    }
  }
}

export function bridgeCliAuthority(authority: CliAuthority | null | undefined) {
  if (!authority) return null
  switch (authority.kind) {
    case 'bridge':
      return authority
    case 'unrestricted':
    case 'bootstrap':
    case 'agent':
    case 'publisher':
      return null
    default: {
      const unexpected: never = authority
      void unexpected
      return null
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
      const unexpected: never = preset
      void unexpected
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
      const unexpected: never = kind
      void unexpected
      return false
    }
  }
}
