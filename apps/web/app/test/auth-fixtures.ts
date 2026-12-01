import type { SettingsShellData } from '~/lib/team-management'
import type { SessionUser } from '~/lib/user'
import type { SettingsWorkspaceSnapshot } from '~/routes/_protected/settings/+lib/settings-request.server'

/** The signed-in viewer the auth middleware puts in the route context. */
export function sessionUser(overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    id: 'u1',
    email: 'u1@example.test',
    emailVerified: true,
    name: 'Test User',
    image: null,
    workspaceId: 'ws1',
    hd: null,
    msTenantId: null,
    locale: null,
    kind: 'human',
    ...overrides,
  }
}

export function botSessionUser(
  overrides: Partial<SessionUser> = {},
): SessionUser {
  return sessionUser({
    id: 'bot1',
    email: 'bot1@example.test',
    name: 'Test Bot',
    kind: 'bot',
    ...overrides,
  })
}

/** The workspace row the settings routes read through the request context. */
export function workspaceSnapshot(
  overrides: Partial<SettingsWorkspaceSnapshot> = {},
): SettingsWorkspaceSnapshot {
  return {
    id: 'ws1',
    name: 'Example workspace',
    hd: null,
    plan: 'free',
    storage_used_bytes: 0,
    storage_quota_bytes: 1_073_741_824,
    stripe_subscription_id: null,
    stripe_subscription_status: '',
    link_sharing_enabled: 1,
    external_posting_enabled: 1,
    link_expiry_default_days: null,
    link_expiry_max_days: null,
    ...overrides,
  }
}

/** The settings shell data the settings layout loader returns. */
export function settingsShell(
  overrides: Partial<SettingsShellData> = {},
): SettingsShellData {
  const snapshot = workspaceSnapshot()
  return {
    kind: 'upgrade',
    workspace: {
      id: snapshot.id,
      name: snapshot.name,
      hd: snapshot.hd,
      plan: snapshot.plan,
      storageUsedBytes: snapshot.storage_used_bytes,
      storageQuotaBytes: snapshot.storage_quota_bytes,
    },
    currentUserIsAdmin: false,
    currentUserRole: 'member',
    ...overrides,
  }
}
