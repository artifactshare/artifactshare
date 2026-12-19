import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  canAddBotToProjectSql,
  listBotProjectRoles,
  projectBotManagerSql,
  type BotProjectRole,
} from './bot-project-roles.server'
import { botOwnerActiveSql, botOwnerOrAdminSql } from './bot-owners.server'
import {
  botAutoStopAt,
  botOwnership,
  type BotOwnership,
} from '~/lib/bot-inventory'
import { placementAssertionQueries } from '~/modules/organize'
import {
  sql,
  type Expression,
  type Kysely,
  type RawBuilder,
  type SqlBool,
} from 'kysely'
import { nanoid } from 'nanoid'
import {
  BOT_TOKEN_PREFIX,
  generateBotEmail,
  parseBotDisplayName,
} from '~/lib/bot-account'
import { encodeBase64Url } from '~/lib/base64url'
import { runD1Batch } from '~/lib/d1-batch.server'
import {
  createdResourceId,
  createRequestFor,
  createRequestQueries,
} from '~/services/create-requests.server'
import { nowIso } from '~/lib/datetime'
import type { BillingPlan } from '~/lib/billing-prices'
import { normalizePlan } from '~/lib/plan-tier'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { REFRESH_CREDENTIAL_TTL_MS } from '~/lib/product-contracts'
import { computeTextSha256Hex } from '~/lib/sha256'
import {
  requireWorkspaceAdmin,
  activeWorkspaceAdminSql,
  projectPlacementSql,
} from '~/modules/access'
import type { DB } from '~/types/db'

const ACTIVE_BOT_LIMITS = {
  free: 1,
  plus: 10,
  team: 10,
} as const satisfies Record<BillingPlan, number>

const BUSINESS_RUNAWAY_BOT_LIMIT = 10_000

function activeBotLimitSql(businessBotLimit: boolean): RawBuilder<number> {
  if (businessBotLimit)
    return sql<number>`${sql.lit(BUSINESS_RUNAWAY_BOT_LIMIT)}`
  const cases = Object.entries(ACTIVE_BOT_LIMITS).map(
    ([plan, limit]) => sql`WHEN ${sql.lit(plan)} THEN ${sql.lit(limit)}`,
  )
  return sql<number>`CASE ${sql.ref('workspaces.plan')} ${sql.join(cases, sql` `)} ELSE ${sql.lit(ACTIVE_BOT_LIMITS.free)} END`
}

function activeBotLimit(
  plan: BillingPlan | null | undefined,
  businessBotLimit: boolean,
): number {
  if (businessBotLimit) return BUSINESS_RUNAWAY_BOT_LIMIT
  return ACTIVE_BOT_LIMITS[normalizePlan(plan)]
}

export type WorkspaceBotRow = {
  id: string
  name: string | null
  email: string
  botStoppedAt: string | null
  credentialLive: boolean
  lastUsedAt: string | null
  autoStopAt: string | null
  cancelable: boolean
  projectRoles: BotProjectRole[]
  ownership: BotOwnership
  viewerCanControl: boolean
}

export type CreateWorkspaceBotResult =
  | { kind: 'ok'; botUserId: string; email: string; token: string }
  | {
      kind: 'already-created'
      botUserId: string
      name: string
      email: string
      projects: Pick<BotProjectRole, 'name' | 'role'>[]
    }
  | { kind: 'forbidden' }
  | { kind: 'bot-name-invalid' }
  | { kind: 'bot-name-taken' }
  | { kind: 'bot-role-invalid' }
  | { kind: 'bot-destination-invalid' }
  | { kind: 'bot-limit-reached' }
  | { kind: 'bot-conflict' }

export type StopWorkspaceBotResult =
  | { kind: 'ok' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }

export type CancelWorkspaceBotResult =
  | { kind: 'ok' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  | { kind: 'bot-used' }

export type ReissueWorkspaceBotResult =
  | { kind: 'ok'; token: string }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  | { kind: 'bot-stopped' }
  | { kind: 'bot-destination-invalid' }
  | { kind: 'bot-conflict' }

type Actor = { id: string; workspaceId: string }

async function actorHolds(
  db: Kysely<DB>,
  actor: Actor,
  authority: RawBuilder<boolean>,
): Promise<boolean> {
  return Boolean(
    await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.id)
      .where(authority)
      .executeTakeFirst(),
  )
}

/**
 * Request-unique ISO timestamp: the stop CAS marker. Appending random digits
 * to the fractional seconds makes each stop request's marker distinct, so
 * follow-up statements conditioned on `bot_stopped_at = marker` are 0-row for
 * every request that lost the CAS.
 */
function uniqueStopMarker(now = new Date()): string {
  const base = now.toISOString()
  let digits = ''
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  for (const byte of bytes) digits += String(byte % 10)
  return `${base.slice(0, -1)}${digits}Z`
}

function generateBotToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return BOT_TOKEN_PREFIX + encodeBase64Url(bytes)
}

function activeBotCountQuery(db: Kysely<DB>, workspaceId: string) {
  return db
    .selectFrom('users')
    .select(sql<number>`count(*)`.as('count'))
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'bot')
    .where('bot_stopped_at', 'is', null)
}

function botCancellationEligible(botUserId: string | Expression<unknown>) {
  return sql<boolean>`
    EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = ${botUserId} AND u.kind = 'bot'
    )
    AND NOT EXISTS (
      SELECT 1 FROM cli_refresh_credentials c
      WHERE c.user_id = ${botUserId}
        AND c.last_used_at IS NOT NULL
    )
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = ${botUserId})
    AND NOT EXISTS (
      SELECT 1 FROM artifact_containers c
      WHERE c.owner_user_id = ${botUserId} OR c.created_by_id = ${botUserId}
    )
    AND NOT EXISTS (SELECT 1 FROM shareables s WHERE s.owner_user_id = ${botUserId})
    AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.created_by_id = ${botUserId})
    AND NOT EXISTS (SELECT 1 FROM comment_threads t WHERE t.created_by_id = ${botUserId})
    AND NOT EXISTS (SELECT 1 FROM comment_messages m WHERE m.created_by_id = ${botUserId})
    AND NOT EXISTS (SELECT 1 FROM artifact_keys k WHERE k.owner_user_id = ${botUserId})
    AND NOT EXISTS (
      SELECT 1 FROM activities a
      WHERE a.actor_user_id = ${botUserId} AND a.subject_type IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM shareables s
      JOIN agent_profiles p ON p.id = s.created_by_agent_profile_id
      WHERE p.user_id = ${botUserId}
    )
    AND NOT EXISTS (
      SELECT 1 FROM comment_messages m
      JOIN agent_profiles p ON p.id = m.created_by_agent_profile_id
      WHERE p.user_id = ${botUserId}
    )
  `
}

export async function listWorkspaceBots(
  db: Kysely<DB>,
  actor: Actor,
  options: { now?: string; inProjectId?: string } = {},
): Promise<WorkspaceBotRow[]> {
  const workspaceId = actor.workspaceId
  const now = options.now ?? nowIso()
  const rows = await db
    .selectFrom('users')
    .leftJoin('cli_family_authorities as authority', (join) =>
      join.onRef('authority.user_id', '=', 'users.id').on(
        'authority.created_at',
        '=',
        sql`(
          select max(a2.created_at) from cli_family_authorities a2
          where a2.user_id = users.id
        )`,
      ),
    )
    .leftJoin('bot_inventory as inventory', 'inventory.bot_user_id', 'users.id')
    .leftJoin('bot_owners as owned', 'owned.bot_user_id', 'users.id')
    .leftJoin('users as owner', 'owner.id', 'owned.owner_user_id')
    .select(({ exists, selectFrom }) => [
      'users.id',
      'users.name',
      'users.email',
      sql<string | null>`max(authority.family_id)`.as('familyId'),
      'users.bot_stopped_at as botStoppedAt',
      exists(
        selectFrom('cli_refresh_credentials as credential')
          .select('credential.id')
          .whereRef('credential.family_id', '=', 'authority.family_id')
          .where('credential.revoked_at', 'is', null)
          .where('credential.expires_at', '>', now),
      ).as('credentialLive'),
      sql<string | null>`max(inventory.last_used_at)`.as('lastUsedAt'),
      sql<string | null>`max(inventory.unused_notice_at)`.as('unusedNoticeAt'),
      botCancellationEligible(sql.ref('users.id')).as('cancelable'),
      sql<string | null>`max(owned.owner_user_id)`.as('ownerId'),
      sql<string | null>`max(owner.name)`.as('ownerName'),
      sql<string | null>`max(owner.email)`.as('ownerEmail'),
      sql<number>`max(${botOwnerActiveSql(sql.ref('owned.owner_user_id'), workspaceId)})`.as(
        'ownerActive',
      ),
      sql<string | null>`max(owned.owner_left_notice_at)`.as(
        'ownerLeftNoticeAt',
      ),
      sql<number>`max(${botOwnerOrAdminSql(actor, sql.ref('users.id'))})`.as(
        'viewerCanControl',
      ),
    ])
    .where('users.workspace_id', '=', workspaceId)
    .where('users.kind', '=', 'bot')
    .$if(options.inProjectId !== undefined, (query) =>
      query.where(botHoldsProjectRoleSql(workspaceId, options.inProjectId!)),
    )
    .groupBy('users.id')
    .orderBy('users.created_at', 'desc')
    .execute()
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      botStoppedAt: row.botStoppedAt,
      credentialLive: Boolean(row.credentialLive),
      lastUsedAt: row.lastUsedAt,
      autoStopAt: row.botStoppedAt
        ? null
        : botAutoStopAt({
            lastUsedAt: row.lastUsedAt,
            unusedNoticeAt: row.unusedNoticeAt,
          }),
      cancelable: Boolean(row.cancelable),
      projectRoles: await listBotProjectRoles(db, workspaceId, row.email),
      ownership: botOwnership({
        ownerId: row.ownerId,
        ownerName: row.ownerName,
        ownerEmail: row.ownerEmail,
        ownerActive: Boolean(row.ownerActive),
        ownerLeftNoticeAt: row.ownerLeftNoticeAt,
      }),
      viewerCanControl: Boolean(row.viewerCanControl),
    })),
  )
}

function botHoldsProjectRoleSql(workspaceId: string, projectId: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM project_share_defaults bot_role
    JOIN artifact_containers role_project ON role_project.id = bot_role.project_container_id
    WHERE bot_role.project_container_id = ${projectId}
      AND ${lowerEmail('bot_role.email')} = ${lowerEmail('users.email')}
      AND role_project.workspace_id = ${workspaceId}
      AND role_project.kind = 'project'
  )`
}

export async function listProjectBots(
  db: Kysely<DB>,
  actor: Actor,
  projectId: string,
): Promise<WorkspaceBotRow[] | null> {
  if (!(await actorHolds(db, actor, projectBotManagerSql(actor, projectId))))
    return null
  return listWorkspaceBots(db, actor, { inProjectId: projectId })
}

/**
 * Create a bot member with its agent credential family in a single D1 batch.
 * The head `users` INSERT is the serialization point: the plan-aware active
 * bot cap is its SELECT predicate, and the active-bot-name unique index (or
 * users.email UNIQUE) makes concurrent-create losers fail the whole batch.
 */
export async function createWorkspaceBot(
  db: Kysely<DB>,
  actor: Actor,
  input: {
    name: string
    projectId: string
    role?: string
    idempotencyKey?: string
    businessBotLimit?: boolean
  },
): Promise<CreateWorkspaceBotResult> {
  const businessBotLimit = input.businessBotLimit ?? false
  const role = input.role ?? 'contributor'
  if (role !== 'contributor' && role !== 'viewer')
    return { kind: 'bot-role-invalid' }
  // invariant: a bot is created by an admin or by a manager of the project it
  // joins (test: apps/web/app/modules/membership/bot-members.server.test.ts)
  const authority = sql<boolean>`(${activeWorkspaceAdminSql({
    workspaceId: actor.workspaceId,
    userId: actor.id,
  })} OR ${projectBotManagerSql(actor, input.projectId)})`
  if (!(await actorHolds(db, actor, authority))) return { kind: 'forbidden' }
  const request = await createRequestFor(actor.id, 'bot', input.idempotencyKey)
  const earlierBot = async () => {
    const id = request && (await createdResourceId(db, request))
    return { id, bot: id && (await liveBot(db, actor.workspaceId, id)) }
  }
  const earlier = await earlierBot()
  if (earlier.bot) return earlier.bot
  if (!input.projectId) return { kind: 'bot-destination-invalid' }
  const parsedName = parseBotDisplayName(input.name)
  if ('issue' in parsedName) return { kind: 'bot-name-invalid' }
  const { name } = parsedName

  const project = await db
    .selectFrom('artifact_containers')
    .select(({ selectFrom }) => [
      'id',
      'name',
      selectFrom('project_share_defaults')
        .select(sql<number>`count(*)`.as('c'))
        .whereRef('project_container_id', '=', 'artifact_containers.id')
        .as('grantCount'),
    ])
    .where('id', '=', input.projectId)
    .where(projectPlacementSql(actor, input.projectId))
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .executeTakeFirst()
  if (!project) return { kind: 'bot-destination-invalid' }
  if ((project.grantCount ?? 0) >= MAX_GRANT_EMAILS) {
    return { kind: 'bot-destination-invalid' }
  }

  const botUserId = nanoid()
  const email = generateBotEmail()
  if (
    !(await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.id)
      .where(canAddBotToProjectSql(actor, input.projectId, email))
      .executeTakeFirst())
  )
    return { kind: 'bot-destination-invalid' }
  const profileId = nanoid()
  const familyId = nanoid()
  const credentialId = familyId
  const token = generateBotToken()
  const tokenHash = await computeTextSha256Hex(token)
  const now = nowIso()
  const expiresAt = new Date(
    Date.now() + REFRESH_CREDENTIAL_TTL_MS,
  ).toISOString()

  const botRowExists = sql<boolean>`EXISTS (SELECT 1 FROM users WHERE id = ${botUserId})`

  const userInsert = db
    .insertInto('users')
    .columns([
      'id',
      'email',
      'email_verified',
      'name',
      'image',
      'created_at',
      'updated_at',
      'workspace_id',
      'locale',
      'kind',
      'bot_stopped_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('workspaces')
        .where('workspaces.id', '=', actor.workspaceId)
        .where(projectPlacementSql(actor, input.projectId))
        .where(authority)
        .where(
          activeBotCountQuery(db, actor.workspaceId),
          '<',
          activeBotLimitSql(businessBotLimit),
        )
        .select([
          eb.val(botUserId).as('id'),
          eb.val(email).as('email'),
          eb.val(1).as('email_verified'),
          eb.val(name).as('name'),
          eb.val(null).as('image'),
          eb.val(now).as('created_at'),
          eb.val(now).as('updated_at'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(null).as('locale'),
          eb.val('bot' as const).as('kind'),
          eb.val(null).as('bot_stopped_at'),
        ]),
    )

  const memberInsert = db
    .insertInto('workspace_members')
    .columns([
      'workspace_id',
      'user_id',
      'role',
      'status',
      'created_at',
      'updated_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .select([
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(botUserId).as('user_id'),
          eb.val('member' as const).as('role'),
          eb.val('active' as const).as('status'),
          eb.val(now).as('created_at'),
          eb.val(now).as('updated_at'),
        ]),
    )

  const profileInsert = db
    .insertInto('agent_profiles')
    .columns(['id', 'user_id', 'workspace_id', 'created_at'])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .select([
          eb.val(profileId).as('id'),
          eb.val(botUserId).as('user_id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(now).as('created_at'),
        ]),
    )

  const familyInsert = db
    .insertInto('cli_family_authorities')
    .columns([
      'family_id',
      'user_id',
      'preset',
      'workspace_id',
      'project_id',
      'project_name_snapshot',
      'agent_profile_id',
      'approved_at',
      'device_name',
      'status',
      'created_at',
      'updated_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .innerJoin('artifact_containers as project', (join) =>
          join
            .on('project.id', '=', input.projectId)
            .on('project.workspace_id', '=', actor.workspaceId)
            .on('project.kind', '=', 'project')
            .on(sql<boolean>`project.archived_at IS NULL`),
        )
        .where('users.id', '=', botUserId)
        .select([
          eb.val(familyId).as('family_id'),
          eb.val(botUserId).as('user_id'),
          eb.val('agent' as const).as('preset'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(input.projectId).as('project_id'),
          'project.name as project_name_snapshot',
          eb.val(profileId).as('agent_profile_id'),
          eb.val(now).as('approved_at'),
          eb.val(null).as('device_name'),
          eb.val('active' as const).as('status'),
          eb.val(now).as('created_at'),
          eb.val(now).as('updated_at'),
        ]),
    )

  const credentialInsert = db
    .insertInto('cli_refresh_credentials')
    .columns([
      'id',
      'user_id',
      'token_hash',
      'expires_at',
      'revoked_at',
      'created_at',
      'last_used_at',
      'family_id',
      'replaced_by_id',
      'rotation_request_hash',
      'rotation_retry_until',
      'rotation_session_id',
      'device_name',
      'device_id',
      'revocation_batch_id',
    ])
    .expression((eb) =>
      eb
        .selectFrom('cli_family_authorities')
        .where('family_id', '=', familyId)
        .where('status', '=', 'active')
        .select([
          eb.val(credentialId).as('id'),
          eb.val(botUserId).as('user_id'),
          eb.val(tokenHash).as('token_hash'),
          eb.val(expiresAt).as('expires_at'),
          eb.val(null).as('revoked_at'),
          eb.val(now).as('created_at'),
          eb.val(null).as('last_used_at'),
          eb.val(familyId).as('family_id'),
          eb.val(null).as('replaced_by_id'),
          eb.val(null).as('rotation_request_hash'),
          eb.val(null).as('rotation_retry_until'),
          eb.val(null).as('rotation_session_id'),
          eb.val(null).as('device_name'),
          eb.val(null).as('device_id'),
          eb.val(null).as('revocation_batch_id'),
        ]),
    )

  // The contributor grant is part of every create batch and self-gated on the
  // destination's visibility AT WRITE TIME (not the pre-read): if the project
  // flips workspace→private between the pre-read and the batch, the grant
  // still lands; if it is workspace-visible at commit, the SELECT yields no
  // row and nothing is inserted.
  const grantInsert = db
    .insertInto('project_share_defaults')
    .columns([
      'id',
      'project_container_id',
      'email',
      'role',
      'display_name',
      'created_by_id',
      'created_at',
      'updated_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('artifact_containers as project')
        .where('project.id', '=', input.projectId)
        // Gate on the head users INSERT having landed: when it no-ops (bot
        // cap reached, raced workspace delete) the grant must not commit as
        // an orphan audience slot for a user row that does not exist.
        .where(botRowExists)
        .where(
          db
            .selectFrom('project_share_defaults')
            .select(sql<number>`count(*)`.as('c'))
            .where('project_container_id', '=', input.projectId),
          '<',
          MAX_GRANT_EMAILS,
        )
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(input.projectId).as('project_container_id'),
          eb.val(email).as('email'),
          eb.val(role).as('role'),
          eb.val(name).as('display_name'),
          eb.val(actor.id).as('created_by_id'),
          eb.val(now).as('created_at'),
          eb.val(now).as('updated_at'),
        ]),
    )

  const ownerInsert = db
    .insertInto('bot_owners')
    .columns(['bot_user_id', 'owner_user_id', 'owner_left_notice_at'])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .select([
          eb.val(botUserId).as('bot_user_id'),
          eb.val(actor.id).as('owner_user_id'),
          eb.val(null).as('owner_left_notice_at'),
        ]),
    )

  const auditInsert = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(actor.id).as('actor_user_id'),
          eb.val('bot.create').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(botUserId).as('subject_id'),
          eb
            .val(
              JSON.stringify({
                name,
                project_id: input.projectId,
                project_name: project.name,
                role,
              }),
            )
            .as('payload'),
          eb.val(now).as('created_at'),
        ]),
    )

  try {
    await runD1Batch(
      db,
      userInsert,
      memberInsert,
      profileInsert,
      familyInsert,
      ...placementAssertionQueries(
        db,
        actor.workspaceId,
        nanoid(),
        sql<boolean>`NOT ${botRowExists} OR ${canAddBotToProjectSql(actor, input.projectId, email)}`,
        now,
      ),
      credentialInsert,
      grantInsert,
      ownerInsert,
      auditInsert,
      ...(request
        ? createRequestQueries(db, request, {
            resourceId: botUserId,
            replacing: earlier.id,
            now,
          })
        : []),
    )
  } catch (error) {
    const replayed = await earlierBot()
    if (replayed.bot) return replayed.bot
    logErrorDiagnostic('bot.create', error)
    return await classifyCreateFailure(
      db,
      actor.workspaceId,
      name,
      businessBotLimit,
    )
  }

  const created = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', botUserId)
    .executeTakeFirst()
  if (!created) {
    const replayed = await earlierBot()
    if (replayed.bot) return replayed.bot
    if (!(await actorHolds(db, actor, authority))) return { kind: 'forbidden' }
    const destination = await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('id', '=', input.projectId)
      .where(projectPlacementSql(actor, input.projectId))
      .executeTakeFirst()
    if (!destination) return { kind: 'bot-destination-invalid' }
    return await classifyCreateFailure(
      db,
      actor.workspaceId,
      name,
      businessBotLimit,
    )
  }

  const complete = await db
    .selectFrom('cli_family_authorities')
    .select(({ exists, selectFrom }) => [
      'family_id',
      exists(
        selectFrom('cli_refresh_credentials')
          .select('id')
          .where('id', '=', credentialId)
          .where('revoked_at', 'is', null),
      ).as('credentialPresent'),
      exists(
        selectFrom('project_share_defaults')
          .select('id')
          .where('project_container_id', '=', input.projectId)
          .where(sql<boolean>`lower(email) = ${email.toLowerCase()}`),
      ).as('grantPresent'),
    ])
    .where('family_id', '=', familyId)
    .where('status', '=', 'active')
    .where('project_id', '=', input.projectId)
    .executeTakeFirst()
  const authorityComplete = Boolean(
    complete?.credentialPresent && complete.grantPresent,
  )
  if (!authorityComplete) {
    await stopWorkspaceBot(db, actor, botUserId)
    return { kind: 'bot-destination-invalid' }
  }

  return { kind: 'ok', botUserId, email, token }
}

async function liveBot(db: Kysely<DB>, workspaceId: string, botUserId: string) {
  const row = await db
    .selectFrom('users')
    .select(['id', 'name', 'email'])
    .where('id', '=', botUserId)
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'bot')
    .where('bot_stopped_at', 'is', null)
    .executeTakeFirst()
  if (!row) return null
  const projects = await listBotProjectRoles(db, workspaceId, row.email)
  return {
    kind: 'already-created' as const,
    botUserId: row.id,
    name: row.name ?? '',
    email: row.email,
    projects: projects
      .filter((project) => !project.archived)
      .map(({ name, role }) => ({ name, role })),
  }
}

async function classifyCreateFailure(
  db: Kysely<DB>,
  workspaceId: string,
  name: string,
  businessBotLimit: boolean,
): Promise<CreateWorkspaceBotResult> {
  const sameName = await db
    .selectFrom('users')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'bot')
    .where('bot_stopped_at', 'is', null)
    .where('name', '=', name)
    .executeTakeFirst()
  if (sameName) return { kind: 'bot-name-taken' }
  const workspace = await db
    .selectFrom('workspaces')
    .select('plan')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  const cap = activeBotLimit(workspace?.plan, businessBotLimit)
  const activeCount = await activeBotCountQuery(
    db,
    workspaceId,
  ).executeTakeFirst()
  if ((activeCount?.count ?? 0) >= cap) return { kind: 'bot-limit-reached' }
  return { kind: 'bot-conflict' }
}

/**
 * Permanently cancel a bot that has never authenticated or authored data.
 * The D1 batch is atomic. If first authentication commits before this batch,
 * the repeated eligibility guards make every delete a no-op; if cancellation
 * commits first, deleting the authority makes authentication fail closed.
 */
export async function cancelWorkspaceBot(
  db: Kysely<DB>,
  actor: Actor,
  botUserId: string,
): Promise<CancelWorkspaceBotResult> {
  const admin = await requireWorkspaceAdmin(db, actor)
  if (admin.kind !== 'ok') return { kind: 'forbidden' }
  const bot = await db
    .selectFrom('users')
    .select(['id', 'email', 'name'])
    .where('id', '=', botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'bot')
    .executeTakeFirst()
  if (!bot) return { kind: 'not-found' }

  const eligible = botCancellationEligible(botUserId)
  const now = nowIso()
  const audit = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('id', '=', botUserId)
        .where('workspace_id', '=', actor.workspaceId)
        .where('kind', '=', 'bot')
        .where(eligible)
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(actor.id).as('actor_user_id'),
          eb.val('bot.cancel').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(botUserId).as('subject_id'),
          eb.val(JSON.stringify({ name: bot.name })).as('payload'),
          eb.val(now).as('created_at'),
        ]),
    )
  const deleteGrants = db
    .deleteFrom('project_share_defaults')
    .where(sql<boolean>`lower(email) = ${bot.email.toLowerCase()}`)
    .where(eligible)
  const deleteShareableGrants = db
    .deleteFrom('shareable_grants')
    .where(sql<boolean>`lower(granted_email) = ${bot.email.toLowerCase()}`)
    .where(eligible)
  const deleteCredentials = db
    .deleteFrom('cli_refresh_credentials')
    .where('user_id', '=', botUserId)
    .where(eligible)
  const deleteAuthorities = db
    .deleteFrom('cli_family_authorities')
    .where('user_id', '=', botUserId)
    .where(eligible)
  const deleteMemberships = db
    .deleteFrom('workspace_members')
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', botUserId)
    .where(eligible)
  const deleteProfile = db
    .deleteFrom('agent_profiles')
    .where('user_id', '=', botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where(eligible)
  const deleteUser = db
    .deleteFrom('users')
    .where('id', '=', botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'bot')
    .where(eligible)

  await runD1Batch(
    db,
    audit,
    deleteGrants,
    deleteShareableGrants,
    deleteCredentials,
    deleteAuthorities,
    deleteMemberships,
    deleteProfile,
    deleteUser,
  )
  const remains = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', botUserId)
    .executeTakeFirst()
  return remains ? { kind: 'bot-used' } : { kind: 'ok' }
}

/**
 * Stop a bot (soft, final). The head statement is a CAS on
 * `users.bot_stopped_at` with a request-unique marker; every follow-up
 * statement is conditioned on `bot_stopped_at = marker`, so a request that
 * lost the CAS performs no writes (stop is idempotent, one audit total).
 * Statement order: credential revocation and session deletion before member
 * removal; grant deletion last. Everything is keyed off the bot user id, not
 * off active families, so expired-family debris is cleaned up too.
 */
export async function stopWorkspaceBot(
  db: Kysely<DB>,
  actor: Actor,
  botUserId: string,
): Promise<StopWorkspaceBotResult> {
  if (!(await actorHolds(db, actor, botOwnerOrAdminSql(actor, botUserId))))
    return { kind: 'forbidden' }
  const bot = await db
    .selectFrom('users')
    .select(['id', 'email', 'name'])
    .where('id', '=', botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'bot')
    .executeTakeFirst()
  if (!bot) return { kind: 'not-found' }
  await stopBot(db, {
    workspaceId: actor.workspaceId,
    actorUserId: actor.id,
    bot,
  })
  const remains = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', botUserId)
    .executeTakeFirst()
  return remains ? { kind: 'ok' } : { kind: 'not-found' }
}

export type BotStopReason = 'unused' | 'destinations-archived' | 'owner-left'

export async function stopBot(
  db: Kysely<DB>,
  input: {
    workspaceId: string
    actorUserId: string | null
    bot: { id: string; email: string; name: string | null }
    reason?: BotStopReason
    when?: Expression<SqlBool>
  },
): Promise<boolean> {
  const { bot, workspaceId } = input
  const botUserId = bot.id
  const marker = uniqueStopMarker()
  const stoppedNow = sql<boolean>`EXISTS (SELECT 1 FROM users WHERE id = ${botUserId} AND bot_stopped_at = ${marker})`

  const cas = db
    .updateTable('users')
    .set({ bot_stopped_at: marker, updated_at: marker })
    .where('id', '=', botUserId)
    .where('kind', '=', 'bot')
    .where('bot_stopped_at', 'is', null)
    .$if(input.when !== undefined, (query) => query.where(input.when!))

  const revokeAudits = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('cli_refresh_credentials as credential')
        .where('credential.user_id', '=', botUserId)
        .where('credential.revoked_at', 'is', null)
        .where('credential.expires_at', '>', marker)
        .where('credential.family_id', 'is not', null)
        .where(stoppedNow)
        .groupBy('credential.family_id')
        .select([
          sql<string>`lower(hex(randomblob(16)))`.as('id'),
          eb.val(workspaceId).as('workspace_id'),
          eb.val(input.actorUserId).as('actor_user_id'),
          eb.val('cli.refresh_credential.revoke').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(botUserId).as('subject_id'),
          sql<string>`json_object(
            'credential_kind', 'cli_refresh',
            'family_id', credential.family_id,
            'target_user_id', ${botUserId},
            'reason', ${input.reason ?? 'admin'}
          )`.as('payload'),
          eb.val(marker).as('created_at'),
        ]),
    )

  const revokeCredentials = db
    .updateTable('cli_refresh_credentials')
    .set({ revoked_at: marker })
    .where('user_id', '=', botUserId)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', marker)
    .where(stoppedNow)

  const deleteSessions = db
    .deleteFrom('sessions')
    .where('user_id', '=', botUserId)
    .where(stoppedNow)

  const revokeAuthorities = db
    .updateTable('cli_family_authorities')
    .set({ status: 'revoked', updated_at: marker })
    .where('user_id', '=', botUserId)
    .where('status', '=', 'active')
    .where(stoppedNow)

  const removeMember = db
    .updateTable('workspace_members')
    .set({
      status: 'removed',
      removed_at: marker,
      removed_by: input.actorUserId,
      updated_at: marker,
    })
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', botUserId)
    .where('status', '=', 'active')
    .where(stoppedNow)

  const deleteGrants = db
    .deleteFrom('project_share_defaults')
    .where(sql<boolean>`lower(email) = ${bot.email.toLowerCase()}`)
    .where(stoppedNow)

  const stopAudit = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .where('users.bot_stopped_at', '=', marker)
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(workspaceId).as('workspace_id'),
          eb.val(input.actorUserId).as('actor_user_id'),
          eb.val('bot.stop').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(botUserId).as('subject_id'),
          eb
            .val(
              JSON.stringify(
                input.reason
                  ? { name: bot.name, reason: input.reason }
                  : { name: bot.name },
              ),
            )
            .as('payload'),
          eb.val(marker).as('created_at'),
        ]),
    )

  await runD1Batch(
    db,
    cas,
    revokeAudits,
    revokeCredentials,
    deleteSessions,
    revokeAuthorities,
    removeMember,
    deleteGrants,
    stopAudit,
  )
  const stopped = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', botUserId)
    .where('bot_stopped_at', '=', marker)
    .executeTakeFirst()
  return Boolean(stopped)
}

/**
 * Reissue the bot's credential: supersede ALL active families (set-based),
 * revoke their credentials and delete their sessions, then insert one new
 * active family guarded by NOT EXISTS(active family). Every statement carries
 * `bot_stopped_at IS NULL`, so a concurrent stop wins and the reissue reports
 * bot-stopped after re-reading.
 */
export async function reissueWorkspaceBotCredential(
  db: Kysely<DB>,
  actor: Actor,
  botUserId: string,
): Promise<ReissueWorkspaceBotResult> {
  const control = botOwnerOrAdminSql(actor, botUserId)
  if (!(await actorHolds(db, actor, control))) return { kind: 'forbidden' }
  const bot = await db
    .selectFrom('users')
    .select(['id', 'name', 'bot_stopped_at'])
    .where('id', '=', botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'bot')
    .executeTakeFirst()
  if (!bot) return { kind: 'not-found' }
  if (bot.bot_stopped_at !== null) return { kind: 'bot-stopped' }

  const source = await db
    .selectFrom('cli_family_authorities as authority')
    .leftJoin(
      'artifact_containers as project',
      'project.id',
      'authority.project_id',
    )
    .select([
      'authority.project_id',
      'authority.family_id',
      'authority.updated_at',
      'authority.agent_profile_id',
      'project.name as project_name',
    ])
    .where('authority.user_id', '=', botUserId)
    .where('authority.status', '=', 'active')
    .orderBy('authority.created_at', 'desc')
    .executeTakeFirst()
  if (
    !source ||
    !source.project_id ||
    !source.project_name ||
    !source.agent_profile_id
  ) {
    return { kind: 'bot-destination-invalid' }
  }

  const familyId = nanoid()
  const credentialId = familyId
  const token = generateBotToken()
  const tokenHash = await computeTextSha256Hex(token)
  const now = nowIso()
  const expiresAt = new Date(
    Date.now() + REFRESH_CREDENTIAL_TTL_MS,
  ).toISOString()
  const botActive = sql<boolean>`EXISTS (SELECT 1 FROM users WHERE id = ${botUserId} AND kind = 'bot' AND bot_stopped_at IS NULL)`

  const supersede = db
    .updateTable('cli_family_authorities')
    .set({ status: 'superseded', updated_at: now })
    .where('user_id', '=', botUserId)
    .where('status', '=', 'active')
    .where(botActive)

  const revokeOldCredentials = db
    .updateTable('cli_refresh_credentials')
    .set({ revoked_at: now })
    .where('user_id', '=', botUserId)
    .where('revoked_at', 'is', null)
    .where('id', '!=', credentialId)
    .where(botActive)

  const deleteOldSessions = db
    .deleteFrom('sessions')
    .where('user_id', '=', botUserId)
    .where(botActive)

  const familyInsert = db
    .insertInto('cli_family_authorities')
    .columns([
      'family_id',
      'user_id',
      'preset',
      'workspace_id',
      'project_id',
      'project_name_snapshot',
      'agent_profile_id',
      'approved_at',
      'device_name',
      'status',
      'created_at',
      'updated_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', botUserId)
        .where('users.bot_stopped_at', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('cli_family_authorities')
                .select('family_id')
                .where('user_id', '=', botUserId)
                .where('status', '=', 'active'),
            ),
          ),
        )
        .select([
          eb.val(familyId).as('family_id'),
          eb.val(botUserId).as('user_id'),
          eb.val('agent' as const).as('preset'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(source.project_id).as('project_id'),
          eb.val(source.project_name).as('project_name_snapshot'),
          eb.val(source.agent_profile_id).as('agent_profile_id'),
          eb.val(now).as('approved_at'),
          eb.val(null).as('device_name'),
          eb.val('active' as const).as('status'),
          eb.val(now).as('created_at'),
          eb.val(now).as('updated_at'),
        ]),
    )

  const credentialInsert = db
    .insertInto('cli_refresh_credentials')
    .columns([
      'id',
      'user_id',
      'token_hash',
      'expires_at',
      'revoked_at',
      'created_at',
      'last_used_at',
      'family_id',
      'replaced_by_id',
      'rotation_request_hash',
      'rotation_retry_until',
      'rotation_session_id',
      'device_name',
      'device_id',
      'revocation_batch_id',
    ])
    .expression((eb) =>
      eb
        .selectFrom('cli_family_authorities')
        .where('family_id', '=', familyId)
        .where('status', '=', 'active')
        .select([
          eb.val(credentialId).as('id'),
          eb.val(botUserId).as('user_id'),
          eb.val(tokenHash).as('token_hash'),
          eb.val(expiresAt).as('expires_at'),
          eb.val(null).as('revoked_at'),
          eb.val(now).as('created_at'),
          eb.val(null).as('last_used_at'),
          eb.val(familyId).as('family_id'),
          eb.val(null).as('replaced_by_id'),
          eb.val(null).as('rotation_request_hash'),
          eb.val(null).as('rotation_retry_until'),
          eb.val(null).as('rotation_session_id'),
          eb.val(null).as('device_name'),
          eb.val(null).as('device_id'),
          eb.val(null).as('revocation_batch_id'),
        ]),
    )

  const reissueAudit = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('cli_family_authorities')
        .where('family_id', '=', familyId)
        .where('status', '=', 'active')
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(actor.id).as('actor_user_id'),
          eb.val('bot.credential.reissue').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(botUserId).as('subject_id'),
          eb.val(JSON.stringify({ name: bot.name })).as('payload'),
          eb.val(now).as('created_at'),
        ]),
    )

  try {
    await runD1Batch(
      db,
      ...placementAssertionQueries(
        db,
        actor.workspaceId,
        nanoid(),
        sql<boolean>`EXISTS (SELECT 1 FROM cli_family_authorities WHERE family_id = ${source.family_id} AND status = 'active' AND updated_at = ${source.updated_at}) AND ${control}`,
        now,
      ),
      supersede,
      revokeOldCredentials,
      deleteOldSessions,
      familyInsert,
      credentialInsert,
      reissueAudit,
    )
  } catch (error) {
    logErrorDiagnostic('bot.reissue', error)
    const currentBot = await db
      .selectFrom('users')
      .select('bot_stopped_at')
      .where('id', '=', botUserId)
      .executeTakeFirst()
    if (!currentBot) return { kind: 'not-found' }
    if (currentBot.bot_stopped_at) return { kind: 'bot-stopped' }
    const destination = await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('id', '=', source.project_id ?? '')
      .executeTakeFirst()
    if (!destination) return { kind: 'bot-destination-invalid' }
    return { kind: 'bot-conflict' }
  }

  const committed = await db
    .selectFrom('cli_refresh_credentials')
    .select('id')
    .where('id', '=', credentialId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst()
  if (!committed) {
    const after = await db
      .selectFrom('users')
      .select('bot_stopped_at')
      .where('id', '=', botUserId)
      .executeTakeFirst()
    if (!after) return { kind: 'not-found' }
    if (after.bot_stopped_at) return { kind: 'bot-stopped' }
    return { kind: 'bot-destination-invalid' }
  }
  return { kind: 'ok', token }
}
