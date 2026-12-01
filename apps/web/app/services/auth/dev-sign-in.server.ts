import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import type { BetterAuthPlugin } from 'better-auth'
import { z } from 'zod'
import type { Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import {
  LINK_SHARING_PLAN_DEFAULTS,
  linkExpiryStartingColumns,
} from '~/lib/link-sharing-policy'
import { planTier } from '~/lib/plan-tier'
import type { DB } from '~/types/db'
import { ensureActiveWorkspaceMembership } from '../workspace/workspace-roles.server'
import { assertBotSignInAllowedForUserId } from './bot-sign-in.server'

type DevSignInPersona =
  | 'free-owner'
  | 'plus-owner'
  | 'team-owner'
  | 'team-member'

const DEV_SIGN_IN_CONFIG = {
  'free-owner': {
    email: 'dev-free-owner@artifactshare.local',
    name: 'Free owner',
    plan: 'free',
    workspace: 'Artifact Share Local Dev Free',
    role: 'owner',
  },
  'plus-owner': {
    email: 'dev-plus-owner@artifactshare.local',
    name: 'Plus owner',
    plan: 'plus',
    workspace: 'Artifact Share Local Dev Plus',
    role: 'owner',
  },
  'team-owner': {
    email: 'dev-team-owner@artifactshare.local',
    name: 'Team owner',
    plan: 'team',
    workspace: 'Artifact Share Local Dev Team',
    role: 'owner',
  },
  'team-member': {
    email: 'dev-team-member@artifactshare.local',
    name: 'Team member',
    plan: 'team',
    workspace: 'Artifact Share Local Dev Team',
    role: 'member',
  },
} as const

export const DEV_SIGN_IN_WORKSPACE_NAME = 'Artifact Share Local Dev Team'
export const DEV_SIGN_IN_ADMIN_EMAIL = DEV_SIGN_IN_CONFIG['team-owner'].email
export const DEV_SIGN_IN_MEMBER_EMAIL = DEV_SIGN_IN_CONFIG['team-member'].email

export async function ensureDevSignInUser(
  db: Kysely<DB>,
  persona: DevSignInPersona,
): Promise<{ userId: string; workspaceId: string }> {
  if (!import.meta.env.DEV) {
    throw new Error('Dev sign-in is only available in Vite dev')
  }

  const now = nowIso()
  const config = DEV_SIGN_IN_CONFIG[persona]
  const workspaceOwnerEmail =
    planTier(config.plan) === 'team'
      ? DEV_SIGN_IN_CONFIG['team-owner'].email
      : config.email
  const workspaceId = await ensureDevSignInWorkspace(
    db,
    config.plan,
    config.workspace,
    workspaceOwnerEmail,
    now,
  )
  const userId = await ensureDevSignInUserRow(db, persona, workspaceId, now)
  await ensureDevSignInWorkspaceRole(db, workspaceId, userId, config.role, now)
  if (config.role === 'member') {
    const owner = DEV_SIGN_IN_CONFIG['team-owner']
    const ownerId = await ensureDevSignInUserRow(
      db,
      'team-owner',
      workspaceId,
      now,
    )
    await ensureDevSignInWorkspaceRole(
      db,
      workspaceId,
      ownerId,
      owner.role,
      now,
    )
  }
  return { userId, workspaceId }
}

async function ensureDevSignInWorkspace(
  db: Kysely<DB>,
  plan: 'free' | 'plus' | 'team',
  name: string,
  ownerEmail: string,
  now: string,
): Promise<string> {
  const existingUser = await db
    .selectFrom('users')
    .select('workspace_id')
    .where('email', '=', ownerEmail.toLowerCase())
    .executeTakeFirst()
  if (existingUser) {
    await db
      .updateTable('workspaces')
      .set(linkExpiryStartingColumns())
      .where('id', '=', existingUser.workspace_id)
      .where('link_expiry_default_days', '=', 30)
      .where('link_expiry_max_days', '=', 90)
      .execute()
    return existingUser.workspace_id
  }
  const workspaceId = nanoid()
  const defaults = LINK_SHARING_PLAN_DEFAULTS[plan]
  await db
    .insertInto('workspaces')
    .values({
      id: workspaceId,
      hd: null,
      name,
      created_at: now,
      plan,
      link_sharing_enabled: defaults.linkSharingEnabled ? 1 : 0,
      external_posting_enabled: defaults.externalPostingEnabled ? 1 : 0,
      link_expiry_default_days: defaults.linkExpiryDefaultDays,
      link_expiry_max_days: defaults.linkExpiryMaxDays,
    })
    .execute()
  return workspaceId
}

async function ensureDevSignInUserRow(
  db: Kysely<DB>,
  persona: DevSignInPersona,
  workspaceId: string,
  now: string,
): Promise<string> {
  const config = DEV_SIGN_IN_CONFIG[persona]
  const email = config.email.toLowerCase()
  const name = config.name
  const existing = await db
    .selectFrom('users')
    .select(['id', 'workspace_id'])
    .where('email', '=', email)
    .executeTakeFirst()

  if (existing) {
    if (existing.workspace_id !== workspaceId) {
      await db
        .updateTable('users')
        .set({ workspace_id: workspaceId, updated_at: now })
        .where('id', '=', existing.id)
        .execute()
    }
    await ensureActiveWorkspaceMembership(db, existing.id, workspaceId, now)
    return existing.id
  }

  const userId = nanoid()
  await db
    .insertInto('users')
    .values({
      id: userId,
      email,
      email_verified: 1,
      name,
      image: null,
      created_at: now,
      updated_at: now,
      workspace_id: workspaceId,
      locale: null,
    })
    .execute()
  await ensureActiveWorkspaceMembership(db, userId, workspaceId, now)
  return userId
}

async function ensureDevSignInWorkspaceRole(
  db: Kysely<DB>,
  workspaceId: string,
  userId: string,
  role: 'owner' | 'member',
  now: string,
): Promise<void> {
  if (role === 'member') {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: workspaceId,
        user_id: userId,
        role,
        status: 'active',
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(['workspace_id', 'user_id'])
          .doUpdateSet({ role, status: 'active', updated_at: now }),
      )
      .execute()
    return
  }
  const adminRow = await db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('role', '=', 'owner')
    .executeTakeFirst()

  if (!adminRow) {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: workspaceId,
        user_id: userId,
        role: 'owner',
        status: 'active',
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(['workspace_id', 'user_id'])
          .doUpdateSet({ role: 'owner', status: 'active', updated_at: now }),
      )
      .execute()
    return
  }

  if (adminRow.user_id === userId) return
  await db
    .updateTable('workspace_members')
    .set({ role: 'member', updated_at: now })
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', adminRow.user_id)
    .where('role', '=', 'owner')
    .execute()
  await db
    .updateTable('workspace_members')
    .set({ role: 'owner', updated_at: now })
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', userId)
    .execute()
}

export function devSignInPlugin(db: Kysely<DB>): BetterAuthPlugin {
  const devSignIn = createAuthEndpoint(
    '/dev/sign-in',
    {
      method: 'POST',
      body: z.object({
        persona: z.enum([
          'free-owner',
          'plus-owner',
          'team-owner',
          'team-member',
        ]),
      }),
    },
    async (ctx) => {
      const signIn = await ensureDevSignInUser(db, ctx.body.persona)
      const user = await ctx.context.internalAdapter.findUserById(signIn.userId)
      if (!user) {
        throw new APIError('INTERNAL_SERVER_ERROR', {
          message: 'Dev user not found',
        })
      }
      await assertBotSignInAllowedForUserId(db, signIn.userId)

      const session = await ctx.context.internalAdapter.createSession(
        signIn.userId,
      )
      if (!session) {
        throw new APIError('INTERNAL_SERVER_ERROR', {
          message: 'Failed to create session',
        })
      }

      await setSessionCookie(ctx, { session, user })
      return ctx.json({ ok: true as const, ...signIn })
    },
  )

  return {
    id: 'dev-sign-in',
    endpoints: { devSignIn },
  }
}
