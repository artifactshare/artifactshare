import type { Scope } from '@artifactshare/contract/v1'

export type InstalledApp = {
  name: string
  scopes: readonly Scope[]
  clientNames: readonly string[]
}

const INSTALLED_APPS: Readonly<Record<string, InstalledApp>> = {
  'artifactshare-meetings': {
    name: 'Artifact Share Meetings',
    scopes: ['files:app', 'meetings:write'],
    clientNames: ['Artifact Share Meetings', '議事録アプリ'],
  },
}

export const INSTALLED_APP_IDS = Object.keys(INSTALLED_APPS)

export function installedApp(clientId: unknown): InstalledApp | undefined {
  return typeof clientId === 'string' && Object.hasOwn(INSTALLED_APPS, clientId)
    ? INSTALLED_APPS[clientId]
    : undefined
}

export function appOfPublisherClient(clientName: string): string | null {
  const app = Object.entries(INSTALLED_APPS).find(([, { clientNames }]) =>
    clientNames.some(
      (name) => clientName === name || clientName.startsWith(`${name} `),
    ),
  )
  return app?.[0] ?? null
}

export interface AppSignIn {
  id: string
  appName: string
  deviceName: string | null
  signedInAt: string | null
  lastUsedAt: string | null
}
