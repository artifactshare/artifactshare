import type { Scope } from '@artifactshare/contract/v1'

export type InstalledApp = { name: string; scopes: readonly Scope[] }

export const INSTALLED_APPS: Readonly<Record<string, InstalledApp>> = {
  'artifactshare-meetings': {
    name: 'Artifact Share Meetings',
    scopes: ['files:app', 'meetings:write'],
  },
}

export const INSTALLED_APP_IDS = Object.keys(INSTALLED_APPS)
