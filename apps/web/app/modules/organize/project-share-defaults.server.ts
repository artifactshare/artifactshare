import {
  BOT_PROJECT_ROLES,
  DEFAULT_PROJECT_ADD_ROLE,
  type ProjectShareRole,
} from '~/lib/shareable-types'
import {
  isExternalEmail,
  normalizeGrantEmail,
  normalizeGrantEmailList,
  isValidGrantEmail,
  MAX_GRANT_EMAILS,
} from '~/lib/grant-emails'
import {
  type Compilable,
  type Expression,
  type Kysely,
  type RawBuilder,
  sql,
} from 'kysely'
import type { DB } from '~/types/db'
import { lowerEmail } from '~/lib/grant-emails.server'
import { chunkArray } from '~/lib/chunk-array'
import { canEditProjectContainer } from './projects.server'
import { unarchivedProjectActionSql } from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import { nanoid } from 'nanoid'
import { runD1BatchWithResults } from '~/lib/d1-batch.server'
import { resolveGrantUsersByEmail } from '~/services/grant-users.server'
import { BOT_EMAIL_DOMAIN } from '~/lib/bot-account'

export type ProjectShareDefault = {
  id: string
  email: string
  createdAt: string
  role: ProjectShareRole
  invited: boolean
  isExternal: boolean
  outside: boolean
  user: {
    id: string
    name: string | null
    image: string | null
    kind: 'human' | 'bot'
  } | null
}

export type ShareDefaultsLookupResponse = {
  entries: {
    email: string
    user: ProjectShareDefault['user']
    outside: boolean
  }[]
}

function outsideProjectWorkspaceSql(
  email: Expression<string> | RawBuilder<string>,
  workspaceId: Expression<string> | RawBuilder<string> | string,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1
    FROM (
      SELECT email, workspace_id,
        substr(email, instr(email, '@') + 1) AS domain
      FROM (
        SELECT lower(${email}) AS email, ${workspaceId} AS workspace_id
      )
    ) target
    WHERE NOT EXISTS (
        SELECT 1 FROM users home_user
        WHERE lower(home_user.email) = target.email
          AND home_user.workspace_id = target.workspace_id
      )
      AND (
        EXISTS (
          SELECT 1 FROM users other_user
          WHERE lower(other_user.email) = target.email
        )
        OR (
          instr(target.email, '@') > 0
          AND target.domain <> ${BOT_EMAIL_DOMAIN}
          AND EXISTS (
            SELECT 1 FROM workspaces project_workspace
            WHERE project_workspace.id = target.workspace_id
              AND (
                coalesce(project_workspace.hd, '') <> ''
                OR coalesce(project_workspace.email_domain, '') <> ''
                OR EXISTS (
                  SELECT 1 FROM workspace_domain_claims company_claim
                  WHERE company_claim.workspace_id = target.workspace_id
                )
              )
              AND target.domain NOT IN (
                lower(coalesce(project_workspace.hd, '')),
                lower(coalesce(project_workspace.email_domain, ''))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM workspace_domain_claims claim
            WHERE claim.workspace_id = target.workspace_id
              AND claim.domain = target.domain
          )
        )
      )
  )`
}

export function externalAudienceSql(
  email: Expression<string> | RawBuilder<string>,
  workspaceId: Expression<string> | RawBuilder<string>,
): RawBuilder<boolean> {
  return sql<boolean>`(
    ${outsideProjectWorkspaceSql(email, workspaceId)}
    OR EXISTS (
      SELECT 1 FROM workspaces audience_workspace
      WHERE audience_workspace.id = ${workspaceId}
        AND coalesce(audience_workspace.hd, '') <> ''
        AND instr(${email}, '@') > 0
        AND lower(substr(${email}, instr(${email}, '@') + 1))
          NOT IN (lower(audience_workspace.hd), ${BOT_EMAIL_DOMAIN})
    )
  )`
}

type ProjectShareDefaultRow = {
  id: string
  email: string
  created_at: string
  role: ProjectShareRole
  user_id: string | null
  user_name: string | null
  user_image: string | null
  user_kind?: 'human' | 'bot' | null
  outside: number
}

function toProjectShareDefault(
  row: ProjectShareDefaultRow,
  workspaceHd?: string | null,
): ProjectShareDefault {
  const outside = Number(row.outside) === 1
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
    role: outside ? 'viewer' : row.role,
    invited: row.user_id === null,
    isExternal: outside || isExternalEmail(row.email, workspaceHd),
    outside,
    user: row.user_id
      ? {
          id: row.user_id,
          name: row.user_name,
          image: row.user_image,
          kind: row.user_kind ?? 'human',
        }
      : null,
  }
}

export async function listProjectShareDefaults(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  workspaceHd?: string | null,
): Promise<ProjectShareDefault[]> {
  const rows = await db
    .selectFrom('project_share_defaults as d')
    .innerJoin('artifact_containers as c', 'c.id', 'd.project_container_id')
    .leftJoin('users as u', (join) =>
      join.on(
        sql<boolean>`u.id = (
          SELECT candidate.id FROM users candidate
          WHERE ${lowerEmail('candidate.email')} = ${lowerEmail('d.email')}
          ORDER BY candidate.workspace_id = c.workspace_id DESC,
            candidate.created_at, candidate.id
          LIMIT 1
        )`,
      ),
    )
    .select([
      'd.id',
      'd.email',
      'd.created_at',
      'd.role',
      'u.id as user_id',
      'u.name as user_name',
      'u.image as user_image',
      'u.kind as user_kind',
      sql<number>`CASE WHEN ${outsideProjectWorkspaceSql(
        sql.ref('d.email'),
        sql.ref('c.workspace_id'),
      )} THEN 1 ELSE 0 END`.as('outside'),
    ])
    .where('d.project_container_id', '=', projectId)
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .orderBy('d.email', 'asc')
    .execute()

  return rows.map((row) => toProjectShareDefault(row, workspaceHd))
}

export async function saveProjectShareDefaults(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: { id: string; email: string; emailVerified: boolean },
  payload: {
    addEmails?: ReadonlyArray<string>
    addEntries?: ReadonlyArray<{ email: string; role: ProjectShareRole }>
    removeEmails?: ReadonlyArray<string>
    roleChanges?: ReadonlyArray<{ email: string; role: ProjectShareRole }>
  },
  ownerEmail?: string | null,
): Promise<
  | 'ok'
  | 'not-found'
  | 'forbidden'
  | 'too-many'
  | 'bot-stopped-grant-rejected'
  | 'bot-grant-role-invalid'
  | 'bot-grant-workspace-invalid'
  | 'grant-target-invalid'
> {
  const project = await db
    .selectFrom('artifact_containers')
    .select('id')
    .where('id', '=', projectId)
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .executeTakeFirst()
  if (!project) return 'not-found'

  const owner = normalizeGrantEmail(ownerEmail)
  const addMap = new Map<string, ProjectShareRole>()
  for (const email of normalizeGrantEmailList(
    payload.addEmails ?? [],
    ownerEmail,
  )) {
    addMap.set(email, DEFAULT_PROJECT_ADD_ROLE)
  }
  for (const entry of payload.addEntries ?? []) {
    const email = normalizeGrantEmail(entry.email)
    if (!isValidGrantEmail(email) || email === owner) continue
    addMap.set(email, entry.role)
  }
  const removeEmails = normalizeGrantEmailList(
    payload.removeEmails ?? [],
    ownerEmail,
  ).filter((email) => !addMap.has(email))

  const roleChangeMap = new Map<string, ProjectShareRole>()
  const removeSet = new Set(removeEmails)
  for (const change of payload.roleChanges ?? []) {
    const email = normalizeGrantEmail(change.email)
    if (!email || email === owner || removeSet.has(email)) continue
    roleChangeMap.set(email, change.role)
  }

  const existing = await db
    .selectFrom('project_share_defaults')
    .select('email')
    .where('project_container_id', '=', projectId)
    .execute()
  const existingEmails = new Set(
    existing.map((row) => normalizeGrantEmail(row.email)),
  )
  const remainingCount = [...existingEmails].filter(
    (email) => !removeSet.has(email),
  ).length
  const toInsert = [...addMap.keys()].filter(
    (email) => !existingEmails.has(email),
  )
  if (remainingCount + toInsert.length > MAX_GRANT_EMAILS) {
    return 'too-many'
  }

  const grantTargets = [...new Set([...toInsert, ...roleChangeMap.keys()])]
  // Chunked: grantTargets can reach ~150 emails, past the 100-parameter
  // budget the routes were sized against.
  const botTargets: {
    email: string
    workspace_id: string
    bot_stopped_at: string | null
  }[] = []
  for (let i = 0; i < grantTargets.length; i += 80) {
    const chunk = grantTargets.slice(i, i + 80)
    botTargets.push(
      ...(await db
        .selectFrom('users')
        .select(['email', 'workspace_id', 'bot_stopped_at'])
        .where('kind', '=', 'bot')
        .where(lowerEmail('email'), 'in', chunk)
        .execute()),
    )
  }
  const botEmails = new Set(
    botTargets.map((row) => normalizeGrantEmail(row.email)),
  )
  for (const bot of botTargets) {
    const email = normalizeGrantEmail(bot.email)
    if (bot.bot_stopped_at !== null) return 'bot-stopped-grant-rejected'
    if (bot.workspace_id !== workspaceId) return 'bot-grant-workspace-invalid'
    // Role updates apply after inserts in the batch, so the change wins for
    // an email present in both — check the same precedence here or an
    // add(viewer)+roleChange(manager) combo bypasses the manager rejection.
    const role = roleChangeMap.get(email) ?? addMap.get(email)
    if (role !== undefined && !botRoleAllowed(role)) {
      return 'bot-grant-role-invalid'
    }
  }
  // A bot role change must reference an existing grant row. Validating this
  // BEFORE the batch keeps the failure from arriving after unrelated
  // statements committed (a post-batch 400 with partial effects).
  const botRoleChangeTargets = [...roleChangeMap.keys()].filter((email) =>
    botEmails.has(email),
  )
  if (botRoleChangeTargets.length > 0) {
    const currentBotRows: { email: string }[] = []
    for (const chunk of chunkArray(botRoleChangeTargets, 60)) {
      currentBotRows.push(
        ...(await db
          .selectFrom('project_share_defaults')
          .select('email')
          .where('project_container_id', '=', projectId)
          .where(lowerEmail('email'), 'in', chunk)
          .execute()),
      )
    }
    const currentBotEmails = new Set(
      currentBotRows.map((row) => normalizeGrantEmail(row.email)),
    )
    if (botRoleChangeTargets.some((email) => !currentBotEmails.has(email))) {
      return 'grant-target-invalid'
    }
  }
  // Commit-time condition: when the save targets any bot, EVERY statement in
  // the batch (bot- and human-directed alike) only lands while all bot targets
  // are still active workspace members, closing the
  // `grant pre-read → stop commit → grant write` race. One shared predicate on
  // every statement plus the D1 batch makes the bulk save all-or-nothing: a
  // concurrent stop suppresses the whole save, never a partial subset.
  const botEmailList = [...botEmails]
  const botNotStoppedGuard =
    botEmailList.length > 0
      ? sql<boolean>`(
          SELECT COUNT(*) FROM users
          WHERE ${lowerEmail('users.email')} IN (
            SELECT value FROM json_each(${JSON.stringify(botEmailList)})
          )
            AND users.kind = 'bot'
            AND users.bot_stopped_at IS NULL
        ) = ${botEmailList.length}`
      : null
  const botWorkspaceGuard =
    botEmailList.length > 0
      ? sql<boolean>`(
          SELECT COUNT(*) FROM users
          WHERE ${lowerEmail('users.email')} IN (
            SELECT value FROM json_each(${JSON.stringify(botEmailList)})
          )
            AND users.kind = 'bot'
            AND users.workspace_id = ${workspaceId}
        ) = ${botEmailList.length}`
      : null
  const botMembershipGuard =
    botEmailList.length > 0
      ? sql<boolean>`(
          SELECT COUNT(*) FROM users
          WHERE ${lowerEmail('users.email')} IN (
            SELECT value FROM json_each(${JSON.stringify(botEmailList)})
          )
            AND users.kind = 'bot'
            AND EXISTS (
              SELECT 1 FROM workspace_members
              WHERE workspace_members.user_id = users.id
                AND workspace_members.workspace_id = ${workspaceId}
                AND workspace_members.status = 'active'
            )
        ) = ${botEmailList.length}`
      : null

  const botRoleTargetsGuard =
    botRoleChangeTargets.length > 0
      ? sql<boolean>`(
          SELECT COUNT(DISTINCT ${lowerEmail('bot_role_target.email')})
          FROM project_share_defaults bot_role_target
          WHERE bot_role_target.project_container_id = ${projectId}
            AND ${lowerEmail('bot_role_target.email')} IN (
              SELECT value FROM json_each(${JSON.stringify(botRoleChangeTargets)})
            )
        ) = ${botRoleChangeTargets.length}`
      : null
  const botAddTargetRoles = Object.fromEntries(
    toInsert.flatMap((email) => {
      if (!botEmails.has(email)) return []
      const addRole = addMap.get(email)!
      const finalRole = roleChangeMap.get(email) ?? addRole
      return [[email, addRole === finalRole ? [addRole] : [addRole, finalRole]]]
    }),
  )
  const botAddTargetsGuard =
    Object.keys(botAddTargetRoles).length > 0
      ? sql<boolean>`NOT EXISTS (
          SELECT 1
          FROM project_share_defaults bot_add_target
          WHERE bot_add_target.project_container_id = ${projectId}
            AND ${lowerEmail('bot_add_target.email')} IN (
              SELECT key FROM json_each(${JSON.stringify(botAddTargetRoles)})
            )
            AND (
              bot_add_target.email != ${lowerEmail('bot_add_target.email')}
              OR bot_add_target.role NOT IN (
                SELECT allowed_role.value
                FROM json_each(${JSON.stringify(botAddTargetRoles)}) target_roles,
                  json_each(target_roles.value) allowed_role
                WHERE target_roles.key = ${lowerEmail('bot_add_target.email')}
              )
            )
        )`
      : null
  const authorityGuard = unarchivedProjectActionSql(
    workspaceId,
    projectId,
    actor,
    'project.edit',
  )
  const commonGuard = sql<boolean>`
    ${authorityGuard}
    AND ${botNotStoppedGuard ?? sql<boolean>`1 = 1`}
    AND ${botWorkspaceGuard ?? sql<boolean>`1 = 1`}
    AND ${botMembershipGuard ?? sql<boolean>`1 = 1`}
    AND ${botAddTargetsGuard ?? sql<boolean>`1 = 1`}
    AND ${botRoleTargetsGuard ?? sql<boolean>`1 = 1`}`

  const classification = db
    .selectFrom('artifact_containers as c')
    .select([
      sql<number>`CASE WHEN ${authorityGuard} THEN 1 ELSE 0 END`.as(
        'authorized',
      ),
      sql<number>`CASE WHEN ${botNotStoppedGuard ?? sql<boolean>`1 = 1`} THEN 1 ELSE 0 END`.as(
        'bots_not_stopped',
      ),
      sql<number>`CASE WHEN ${botWorkspaceGuard ?? sql<boolean>`1 = 1`} THEN 1 ELSE 0 END`.as(
        'bots_same_workspace',
      ),
      sql<number>`CASE WHEN ${botMembershipGuard ?? sql<boolean>`1 = 1`} THEN 1 ELSE 0 END`.as(
        'bots_active_members',
      ),
      sql<number>`CASE WHEN ${botAddTargetsGuard ?? sql<boolean>`1 = 1`} THEN 1 ELSE 0 END`.as(
        'bot_add_targets_compatible',
      ),
      sql<number>`CASE WHEN ${botRoleTargetsGuard ?? sql<boolean>`1 = 1`} THEN 1 ELSE 0 END`.as(
        'bot_role_targets_exist',
      ),
    ])
    .where('c.id', '=', projectId)

  const actorManagerEmail = actor.emailVerified
    ? normalizeGrantEmail(actor.email)
    : null
  const isActorManagerRevocation = (email: string, role?: ProjectShareRole) =>
    actorManagerEmail === email && (role === undefined || role !== 'manager')

  const statements: Compilable<unknown>[] = [classification]
  const finalAuthorityWrites: Compilable<unknown>[] = []
  const ordinaryRemovals = removeEmails.filter(
    (email) => !isActorManagerRevocation(email),
  )
  const actorRemovals = removeEmails.filter((email) =>
    isActorManagerRevocation(email),
  )
  // The common guard currently binds at most 18 scalar values plus six JSON
  // arrays. Sixty email parameters keeps each guarded DELETE comfortably below
  // D1's 100-parameter ceiling even if the authority predicate grows slightly.
  for (const emails of chunkArray(ordinaryRemovals, 60)) {
    statements.push(
      db
        .deleteFrom('project_share_defaults')
        .where('project_container_id', '=', projectId)
        .where(lowerEmail('email'), 'in', emails)
        .where(commonGuard),
    )
  }
  for (const emails of chunkArray(actorRemovals, 1)) {
    finalAuthorityWrites.push(
      db
        .deleteFrom('project_share_defaults')
        .where('project_container_id', '=', projectId)
        .where(lowerEmail('email'), 'in', emails)
        .where(commonGuard),
    )
  }

  const roleFor = (email: RawBuilder<string>, role: ProjectShareRole) =>
    sql<ProjectShareRole>`CASE WHEN ${outsideProjectWorkspaceSql(
      email,
      workspaceId,
    )} THEN 'viewer' ELSE ${role} END`

  if (toInsert.length > 0) {
    const now = nowIso()
    for (const email of toInsert) {
      const values = {
        id: nanoid(),
        project_container_id: projectId,
        email,
        display_name: null,
        created_by_id: actor.id,
        created_at: now,
        updated_at: now,
      }
      const insert = db
        .insertInto('project_share_defaults')
        .columns([...(Object.keys(values) as (keyof typeof values)[]), 'role'])
        .expression((eb) =>
          eb
            .selectFrom('artifact_containers as c')
            .where('c.id', '=', projectId)
            .where(commonGuard)
            .select([
              ...Object.entries(values).map(([column, value]) =>
                eb.val(value).as(column),
              ),
              roleFor(sql<string>`${email}`, addMap.get(email)!).as('role'),
            ]),
        )
      statements.push(
        insert.onConflict((oc) =>
          oc.columns(['project_container_id', 'email']).doNothing(),
        ),
      )
    }
  }

  if (roleChangeMap.size > 0) {
    const now = nowIso()
    for (const [email, role] of roleChangeMap) {
      const update = db
        .updateTable('project_share_defaults')
        .set({
          role: roleFor(sql.ref<string>('project_share_defaults.email'), role),
          updated_at: now,
        })
        .where('project_container_id', '=', projectId)
        .where(lowerEmail('email'), '=', email)
        .where(commonGuard)
      if (isActorManagerRevocation(email, role)) {
        finalAuthorityWrites.push(update)
      } else {
        statements.push(update)
      }
    }
  }

  const results = await runD1BatchWithResults(
    db,
    ...statements,
    ...finalAuthorityWrites,
  )
  const classified = batchSelectRow<{
    authorized: number
    bots_not_stopped: number
    bots_same_workspace: number
    bots_active_members: number
    bot_add_targets_compatible: number
    bot_role_targets_exist: number
  }>(results[0])
  if (!classified || Number(classified.authorized) !== 1) return 'forbidden'
  if (Number(classified.bots_not_stopped) !== 1)
    return 'bot-stopped-grant-rejected'
  if (Number(classified.bots_same_workspace) !== 1)
    return 'bot-grant-workspace-invalid'
  if (Number(classified.bots_active_members) !== 1)
    return 'grant-target-invalid'
  if (Number(classified.bot_add_targets_compatible) !== 1)
    return 'grant-target-invalid'
  if (Number(classified.bot_role_targets_exist) !== 1) {
    return 'grant-target-invalid'
  }

  // Detect bot-directed writes that committed an unexpected role. Existence
  // alone is not enough: a concurrent insert can win the unique-key race and
  // leave a different role in place.
  if (botEmailList.length > 0) {
    const grantWrites = [
      ...new Set(
        [...toInsert, ...roleChangeMap.keys()].filter((email) =>
          botEmails.has(email),
        ),
      ),
    ]
    // The in-batch classification above identifies guard suppression. This
    // committed-role receipt remains a separate failure detector for a
    // concurrent same-email insert that wins the unique-key race with a
    // different role.
    if (grantWrites.length > 0) {
      const committed: { email: string; role: ProjectShareRole }[] = []
      for (const chunk of chunkArray(grantWrites, 60)) {
        committed.push(
          ...(await db
            .selectFrom('project_share_defaults')
            .select(['email', 'role'])
            .where('project_container_id', '=', projectId)
            .where(lowerEmail('email'), 'in', chunk)
            .execute()),
        )
      }
      const committedRoles = new Map(
        committed.map((row) => [normalizeGrantEmail(row.email), row.role]),
      )
      const mismatch = grantWrites.some((email) => {
        // The batch applies role updates AFTER inserts, so for an email in
        // both lists the update's role is the committed one.
        const expected = roleChangeMap.get(email) ?? addMap.get(email)
        return committedRoles.get(email) !== expected
      })
      // Running bot, write did not land: a no-op change on a grant row that
      // never existed, not a stop race.
      if (mismatch) return 'grant-target-invalid'
    }
  }

  return 'ok'
}

function botRoleAllowed(role: ProjectShareRole): boolean {
  return (BOT_PROJECT_ROLES as ReadonlyArray<ProjectShareRole>).includes(role)
}

function batchSelectRow<T>(result: unknown): T | null {
  if (Array.isArray(result)) return (result[0] as T | undefined) ?? null
  if (!result || typeof result !== 'object') return null
  const d1 = result as { success?: unknown; results?: unknown }
  if (d1.success !== true) return null
  const rows = d1.results
  return Array.isArray(rows) ? ((rows[0] as T | undefined) ?? null) : null
}

export async function listProjectAudienceEmails(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
): Promise<string[]> {
  const rows = await db
    .selectFrom('project_share_defaults as d')
    .innerJoin('artifact_containers as c', 'c.id', 'd.project_container_id')
    .select('d.email')
    .where('d.project_container_id', '=', projectId)
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
    .orderBy('d.email', 'asc')
    .execute()
  return rows.map((row) => row.email)
}

export async function lookupProjectShareDefaultUsers(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  user: { id: string; email: string; emailVerified: boolean },
  emails: ReadonlyArray<string>,
): Promise<
  ({ kind: 'ok' } & ShareDefaultsLookupResponse) | { kind: 'not-found' }
> {
  const canEdit = await canEditProjectContainer(
    db,
    workspaceId,
    projectId,
    user,
  )
  if (!canEdit) return { kind: 'not-found' }

  const normalized = normalizeGrantEmailList(emails)
  if (normalized.length === 0) return { kind: 'ok', entries: [] }

  const [users, outsideRows] = await Promise.all([
    resolveGrantUsersByEmail(db, normalized),
    db
      .selectFrom(
        sql<{ value: string }>`json_each(${JSON.stringify(normalized)})`.as(
          'address',
        ),
      )
      .select([
        'address.value as email',
        sql<number>`CASE WHEN ${outsideProjectWorkspaceSql(
          sql.ref('address.value'),
          workspaceId,
        )} THEN 1 ELSE 0 END`.as('outside'),
      ])
      .execute(),
  ])
  const outside = new Set(
    outsideRows
      .filter((row) => Number(row.outside) === 1)
      .map((row) => row.email),
  )
  return {
    kind: 'ok',
    entries: users.map((entry) => ({
      ...entry,
      outside: outside.has(entry.email),
    })),
  }
}
