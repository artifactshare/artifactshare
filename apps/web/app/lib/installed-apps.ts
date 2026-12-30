import type { Scope } from '@artifactshare/contract/v1'

export type InstalledApp = { name: string; scopes: readonly Scope[] }

const INSTALLED_APPS: Readonly<Record<string, InstalledApp>> = {
  'artifactshare-meetings': {
    name: 'Artifact Share Meetings',
    scopes: ['files:app', 'meetings:write'],
  },
}

export const INSTALLED_APP_IDS = Object.keys(INSTALLED_APPS)

export function installedApp(clientId: unknown): InstalledApp | undefined {
  return typeof clientId === 'string' && Object.hasOwn(INSTALLED_APPS, clientId)
    ? INSTALLED_APPS[clientId]
    : undefined
}

export interface AppSignIn {
  id: string
  appName: string
  deviceName: string | null
  signedInAt: string | null
  lastUsedAt: string | null
}
