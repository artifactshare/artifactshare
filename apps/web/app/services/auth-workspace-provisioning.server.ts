import { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { PLAN_STORAGE_QUOTA_BYTES } from '~/lib/billing-plan.server'
import {
  moveUserToWorkspaceForOAuth,
  canEnableOAuthWorkspaceSelfUpload,
  canAutoMoveUserWorkspace,
  ensureDomainClaimWorkspace,
  findWorkspaceIdByProviderTenant,
  findWorkspaceIdForMicrosoftTenantDomain,
  findWorkspaceIdByDomainClaim,
  ensureWorkspaceDomainClaim,
} from './workspace-domain-claims.server'
import {
  ensureWorkspaceAdmin,
  ensureActiveWorkspaceMembership,
} from './workspace-roles.server'
import { nowIso } from '~/lib/datetime'
import {
  type GoogleIdTokenPayload,
  decodeGoogleIdTokenPayload,
  decodeMicrosoftIdTokenPayload,
} from './oauth-identity.server'
import {
  normalizeEmailDomain,
  isPublicEmailDomain,
} from '~/lib/workspace-domains'
import {
  linkExpiryStartingColumns,
  LINK_SHARING_PLAN_DEFAULTS,
} from '~/lib/link-sharing-policy'
import { nanoid } from 'nanoid'

export async function enableWorkspaceSelfUploadForOAuthAccount(
  db: Kysely<DB>,
  userId: string,
): Promise<void> {
  const workspace = await db
    .selectFrom('users')
    .innerJoin('workspaces', 'workspaces.id', 'users.workspace_id')
    .select([
      'workspaces.id',
      'workspaces.self_upload_enabled',
      'workspaces.storage_quota_bytes',
    ])
    .where('users.id', '=', userId)
    .executeTakeFirst()
  if (!workspace || workspace.self_upload_enabled !== 0) return

  await db
    .updateTable('workspaces')
    .set({
      self_upload_enabled: 1,
      storage_quota_bytes:
        workspace.storage_quota_bytes === 0
          ? PLAN_STORAGE_QUOTA_BYTES.free
          : workspace.storage_quota_bytes,
    })
    .where('id', '=', workspace.id)
    .where('self_upload_enabled', '=', 0)
    .execute()
}

export async function resolveOAuthWorkspaceAfterAccountCreate(
  db: Kysely<DB>,
  input: {
    providerId: string
    userId: string
    idToken: string | null
  },
): Promise<string | null> {
  if (input.providerId !== 'google' && input.providerId !== 'microsoft') {
    return null
  }

  const user = await db
    .selectFrom('users')
    .select(['email', 'email_verified', 'workspace_id'])
    .where('id', '=', input.userId)
    .executeTakeFirst()
  if (!user || user.email_verified !== 1) return null

  const currentWorkspaceId = user.workspace_id
  const targetWorkspaceId = await resolveOAuthTargetWorkspace(db, {
    providerId: input.providerId,
    email: user.email,
    idToken: input.idToken,
    userId: input.userId,
    currentWorkspaceId,
  })

  if (targetWorkspaceId && targetWorkspaceId !== currentWorkspaceId) {
    const movedWorkspaceId = await moveUserToWorkspaceForOAuth(db, {
      userId: input.userId,
      email: user.email,
      currentWorkspaceId,
      targetWorkspaceId,
    })
    if (!movedWorkspaceId) return null
    await ensureWorkspaceAdmin(db, movedWorkspaceId, nowIso())
    return movedWorkspaceId
  }

  if (targetWorkspaceId) {
    await ensureActiveWorkspaceMembership(
      db,
      input.userId,
      targetWorkspaceId,
      nowIso(),
      { reactivateRemoved: true },
    )
    await ensureWorkspaceAdmin(db, targetWorkspaceId, nowIso())
    return targetWorkspaceId
  }

  const currentWorkspace = await db
    .selectFrom('users')
    .innerJoin('workspaces', 'workspaces.id', 'users.workspace_id')
    .select(['users.workspace_id', 'workspaces.self_upload_enabled'])
    .where('users.id', '=', input.userId)
    .executeTakeFirst()
  if (
    currentWorkspace?.self_upload_enabled === 0 &&
    !(await canEnableOAuthWorkspaceSelfUpload(
      db,
      input.userId,
      currentWorkspaceId,
    ))
  ) {
    return null
  }

  await enableWorkspaceSelfUploadForOAuthAccount(db, input.userId)
  return currentWorkspace?.workspace_id ?? null
}

async function resolveOAuthTargetWorkspace(
  db: Kysely<DB>,
  input: {
    providerId: string
    email: string
    idToken: string | null
    userId: string
    currentWorkspaceId: string
  },
): Promise<string | null> {
  let googlePayload: GoogleIdTokenPayload | null = null
  if (input.providerId === 'google') {
    if (!input.idToken) return null
    try {
      googlePayload = decodeGoogleIdTokenPayload(input.idToken)
    } catch {
      return null
    }
    const tokenEmail = googlePayload.email?.toLowerCase()
    if (
      googlePayload.email_verified === false ||
      (tokenEmail && tokenEmail !== input.email.toLowerCase())
    ) {
      return null
    }
  }

  if (input.providerId === 'google') {
    const domain = normalizeEmailDomain(googlePayload?.hd)
    if (googlePayload?.hd !== undefined) {
      if (
        !domain ||
        isPublicEmailDomain(domain) ||
        googlePayload.email_verified === false
      ) {
        return null
      }
      if (
        !(await canAutoMoveUserWorkspace(db, input.userId, {
          allowCurrentWorkspaceAdmin: input.currentWorkspaceId,
        }))
      ) {
        return null
      }
      return await ensureDomainClaimWorkspace(db, {
        domain,
        source: 'google_hd',
        now: nowIso(),
        creation: workspaceCreationValues(DEFAULT_WORKSPACE_CREATION_POLICY),
      })
    }
  }

  if (input.providerId === 'microsoft') {
    let tenantId: string | null = null
    if (input.idToken) {
      try {
        tenantId = decodeMicrosoftIdTokenPayload(input.idToken).tid || null
      } catch {
        tenantId = null
      }
    }
    if (tenantId) {
      const canonicalTenantWorkspaceId = await findWorkspaceIdByProviderTenant(
        db,
        tenantId,
      )
      if (canonicalTenantWorkspaceId === input.currentWorkspaceId) {
        return canonicalTenantWorkspaceId
      }
      const tenantWorkspaceId = await findWorkspaceIdForMicrosoftTenantDomain(
        db,
        tenantId,
        normalizeEmailDomain(input.email),
      )
      if (tenantWorkspaceId) return tenantWorkspaceId
    }
  }

  const emailDomain = normalizeEmailDomain(input.email)
  return await findWorkspaceIdByDomainClaim(db, emailDomain)
}

export type AuthRouteMarker = 'oauth-google' | 'oauth-microsoft'

export type WorkspaceCreationPolicy = {
  selfUploadEnabled: boolean
  storageQuotaBytes: number
}

const DEFAULT_WORKSPACE_CREATION_POLICY: WorkspaceCreationPolicy = {
  selfUploadEnabled: true,
  storageQuotaBytes: PLAN_STORAGE_QUOTA_BYTES.free,
}

export function workspaceCreationPolicyForAuthRoute(
  authRoute: AuthRouteMarker | undefined,
): WorkspaceCreationPolicy {
  if (authRoute === 'oauth-google' || authRoute === 'oauth-microsoft') {
    return DEFAULT_WORKSPACE_CREATION_POLICY
  }
  return { selfUploadEnabled: false, storageQuotaBytes: 0 }
}

function workspaceCreationValues(policy: WorkspaceCreationPolicy): {
  self_upload_enabled: number
  storage_quota_bytes: number
  link_sharing_enabled: number
  link_expiry_default_days: number | null
  link_expiry_max_days: number | null
} {
  return {
    ...linkExpiryStartingColumns(),
    self_upload_enabled: policy.selfUploadEnabled ? 1 : 0,
    storage_quota_bytes: policy.storageQuotaBytes,
    link_sharing_enabled: LINK_SHARING_PLAN_DEFAULTS.free.linkSharingEnabled
      ? 1
      : 0,
  }
}

export async function ensureWorkspace(
  db: Kysely<DB>,
  email: string,
  hd: string | null,
  microsoftTid: string | null = null,
  microsoftVerifiedDomain: string | null = null,
  _emailVerified = false,
  creation: WorkspaceCreationPolicy = DEFAULT_WORKSPACE_CREATION_POLICY,
  allowEmailDomainClaim = true,
): Promise<{ workspaceId: string; created: boolean }> {
  const provisioning = workspaceCreationValues(creation)
  const id = nanoid()
  const now = nowIso()
  const emailDomain = normalizeEmailDomain(email)
  const normalizedHd = normalizeEmailDomain(hd)
  const normalizedMicrosoftDomain = normalizeEmailDomain(
    microsoftVerifiedDomain,
  )
  const createsUploadEnabledWorkspace = creation.selfUploadEnabled

  if (
    createsUploadEnabledWorkspace &&
    normalizedHd &&
    !isPublicEmailDomain(normalizedHd)
  ) {
    const claimedWorkspaceId = await findWorkspaceIdByDomainClaim(
      db,
      normalizedHd,
    )
    if (claimedWorkspaceId)
      return { workspaceId: claimedWorkspaceId, created: false }

    const name = normalizedHd
    // ON CONFLICT (hd) DO NOTHING + RETURNING collapses the SELECT-then-INSERT
    // race for the same `hd` (two concurrent first sign-ins from the same
    // workspace would otherwise hit UNIQUE on workspaces.hd and surface as
    // 500). RETURNING is empty when the conflict path fires — fall back to
    // a SELECT to read the now-existing id.
    const inserted = await db
      .insertInto('workspaces')
      .values({
        id,
        hd: normalizedHd,
        name,
        created_at: now,
        email_domain: normalizedHd,
        ...provisioning,
      })
      .onConflict((oc) => oc.column('hd').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (inserted) {
      const workspaceId = await ensureWorkspaceDomainClaim(db, {
        domain: normalizedHd,
        workspaceId: inserted.id,
        source: 'google_hd',
        now,
      })
      if (workspaceId !== inserted.id) {
        await db
          .deleteFrom('workspaces')
          .where('id', '=', inserted.id)
          .execute()
      }
      return { workspaceId, created: workspaceId === inserted.id }
    }
    const existing = await db
      .selectFrom('workspaces')
      .select('id')
      .where('hd', '=', normalizedHd)
      .executeTakeFirstOrThrow()
    const workspaceId = await ensureWorkspaceDomainClaim(db, {
      domain: normalizedHd,
      workspaceId: existing.id,
      source: 'google_hd',
      now,
    })
    return { workspaceId, created: false }
  }

  if (
    createsUploadEnabledWorkspace &&
    normalizedMicrosoftDomain &&
    !isPublicEmailDomain(normalizedMicrosoftDomain)
  ) {
    const workspaceId = await ensureDomainClaimWorkspace(db, {
      domain: normalizedMicrosoftDomain,
      source: 'microsoft_verified_domain',
      providerTenantId: microsoftTid,
      now,
      creation: provisioning,
    })
    if (workspaceId) return { workspaceId, created: false }
  }

  if (!microsoftTid && _emailVerified && allowEmailDomainClaim) {
    const claimedWorkspaceId = await findWorkspaceIdByDomainClaim(
      db,
      emailDomain,
    )
    if (claimedWorkspaceId) {
      return { workspaceId: claimedWorkspaceId, created: false }
    }
  }

  if (microsoftTid && createsUploadEnabledWorkspace) {
    const fallbackDomain = emailDomain ?? email.toLowerCase()
    const name = fallbackDomain
    const inserted = await db
      .insertInto('workspaces')
      .values({
        id,
        hd: null,
        ms_tenant_id: microsoftTid,
        name,
        created_at: now,
        email_domain: fallbackDomain,
        ...provisioning,
      })
      .onConflict((oc) => oc.column('ms_tenant_id').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (inserted) return { workspaceId: inserted.id, created: true }
    const existing = await db
      .selectFrom('workspaces')
      .select('id')
      .where('ms_tenant_id', '=', microsoftTid)
      .executeTakeFirstOrThrow()
    return { workspaceId: existing.id, created: false }
  }

  const name = `${email}'s workspace`
  await db
    .insertInto('workspaces')
    .values({
      id,
      hd: null,
      name,
      created_at: now,
      ...provisioning,
    })
    .execute()
  return { workspaceId: id, created: true }
}
