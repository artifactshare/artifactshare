import {
  requireWorkspaceAdmin,
  requireWorkspaceOwner,
  activeWorkspaceOwnerQuery,
  workspaceAdminQuery,
} from '~/modules/access'
import {
  LINK_SHARING_PLAN_DEFAULTS,
  linkExpiryStartingColumns,
} from '~/lib/link-sharing-policy'
import {
  expressionBuilder,
  sql,
  type Compilable,
  type Expression,
  type Kysely,
  type SqlBool,
} from 'kysely'
import { nanoid } from 'nanoid'
import { parsePageParam } from '~/lib/pagination'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import {
  MEMBERS_PAGE_SIZE,
  WORKSPACE_NAME_MAX_LENGTH,
  type MembersPageFilters,
  type MembersPageResult,
  type TeamMember,
  type RemovedTeamMember,
  type TeamMutationResult,
  type WorkspaceMemberRole,
} from '~/lib/team-management'
import { INBOX_CONTAINER_NAME } from '~/modules/organize'
import {
  buildCliRefreshCredentialRevocationStatements,
  revokeAllCliRefreshCredentialFamiliesForMember as revokeMemberCliFamilies,
} from '~/services/cli/cli-refresh-credentials.server'
import { deleteContentsOfMeetings } from '~/services/meeting/meeting-content.server'
import type { DB } from '~/types/db'

export { WORKSPACE_NAME_MAX_LENGTH } from '~/lib/team-management'
export type {
  TeamMember,
  RemovedTeamMember,
  TeamMutationResult,
} from '~/lib/team-management'

export async function revokeWorkspaceMemberCliSessions(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized
  return { kind: await revokeMemberCliFamilies(db, actor, targetUserId) }
}

const PERSONAL_WORKSPACE_DEFAULTS = {
  plan: 'free',
  self_upload_enabled: 1,
  link_sharing_enabled: LINK_SHARING_PLAN_DEFAULTS.free.linkSharingEnabled
    ? 1
    : 0,
  ...linkExpiryStartingColumns(),
} as const

export function parseMembersPageFilters(
  searchParams: URLSearchParams,
): MembersPageFilters {
  const role = searchParams.get('role')
  const activity = searchParams.get('activity')
  return {
    query: searchParams.get('q')?.trim() ?? '',
    role:
      role === 'owner' || role === 'admin' || role === 'member' ? role : 'all',
    activity:
      activity === 'active' || activity === 'inactive' ? activity : 'all',
    page: parsePageParam(searchParams),
  }
}

export async function loadWorkspaceOwner(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<TeamMember | null> {
  const owner = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select(['users.id', 'users.email', 'users.name', 'users.image'])
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.role', '=', 'owner')
    .where('workspace_members.status', '=', 'active')
    .executeTakeFirst()
  return owner ?? null
}

// SQLite の lower() は ASCII のみ折り畳む。非 ASCII の大文字小文字は一致しない。
function nameOrEmailCondition(query: string): Expression<SqlBool> {
  const eb = expressionBuilder<DB, 'users'>()
  const normalizedQuery = query.toLowerCase()
  return eb.or([
    eb(sql<number>`instr(lower(users.email), ${normalizedQuery})`, '>', 0),
    eb(
      sql<number>`instr(lower(coalesce(users.name, '')), ${normalizedQuery})`,
      '>',
      0,
    ),
  ])
}

function liveReservationSql(now: string) {
  return sql<SqlBool>`EXISTS (SELECT 1 FROM contributor_slot_reservations reservation WHERE reservation.workspace_id = workspace_members.workspace_id AND reservation.user_id = workspace_members.user_id AND reservation.expires_at > ${now})`
}

function memberFilterConditions(
  filters: Pick<MembersPageFilters, 'query' | 'role' | 'activity'>,
): Expression<SqlBool>[] {
  const eb = expressionBuilder<DB, 'workspace_members' | 'users'>()
  const conditions: Expression<SqlBool>[] = []
  if (filters.query) {
    conditions.push(nameOrEmailCondition(filters.query))
  }
  if (filters.role !== 'all') {
    conditions.push(eb('workspace_members.role', '=', filters.role))
  }
  if (filters.activity === 'active') {
    conditions.push(
      eb.or([
        eb('workspace_members.first_contributed_at', 'is not', null),
        liveReservationSql(nowIso()),
      ]),
    )
  }
  if (filters.activity === 'inactive') {
    conditions.push(
      eb.and([
        eb('workspace_members.first_contributed_at', 'is', null),
        eb.not(liveReservationSql(nowIso())),
      ]),
    )
  }
  return conditions
}

export async function loadWorkspaceMembersPage(
  db: Kysely<DB>,
  workspaceId: string,
  filters: MembersPageFilters,
): Promise<MembersPageResult> {
  const base = db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('users.workspace_id', '=', workspaceId)
    .where('users.kind', '=', 'human')
    .where('workspace_members.status', '!=', 'removed')
    .where((eb) => eb.and(memberFilterConditions(filters)))

  const totalRow = await base
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .executeTakeFirstOrThrow()
  const total = Number(totalRow.count)
  if (total === 0) return { members: [], total: 0, page: 1 }
  const pageCount = Math.max(1, Math.ceil(total / MEMBERS_PAGE_SIZE))
  const page = Math.min(filters.page, pageCount)

  const rows = await base
    .select([
      'users.id',
      'users.email',
      'users.name',
      'users.image',
      'workspace_members.first_contributed_at',
      'workspace_members.last_contributed_at',
      sql<number>`(SELECT COUNT(*) FROM contributor_slot_reservations reservation WHERE reservation.workspace_id = workspace_members.workspace_id AND reservation.user_id = workspace_members.user_id AND reservation.expires_at > ${nowIso()})`.as(
        'live_reservations',
      ),
      'workspace_members.role',
    ])
    .orderBy('workspace_members.last_contributed_at', 'desc')
    .orderBy('users.email', 'asc')
    .limit(MEMBERS_PAGE_SIZE)
    .offset((page - 1) * MEMBERS_PAGE_SIZE)
    .execute()

  return {
    members: rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      image: row.image,
      firstContributedAt: row.first_contributed_at,
      lastContributedAt: row.last_contributed_at,
      pendingUploads: Number(row.live_reservations),
      isAdmin: row.role === 'owner',
      role: row.role as WorkspaceMemberRole,
    })),
    total,
    page,
  }
}

export async function countWorkspaceContributors(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<number> {
  const row = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .where('users.kind', '=', 'human')
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('users.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '!=', 'removed')
    .where((eb) =>
      eb.or([
        eb('workspace_members.first_contributed_at', 'is not', null),
        liveReservationSql(nowIso()),
      ]),
    )
    .executeTakeFirstOrThrow()
  return Number(row.count)
}

const RECIPIENT_SEARCH_LIMIT = 20

export async function searchAssetTransferRecipients(
  db: Kysely<DB>,
  workspaceId: string,
  options: { query: string; excludeUserIds?: string[] },
): Promise<{ recipients: TeamMember[]; total: number }> {
  let base = db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '=', 'active')
    .where('users.workspace_id', '=', workspaceId)
    .where('users.kind', '=', 'human')
  const excludeUserIds = options.excludeUserIds?.filter(Boolean) ?? []
  if (excludeUserIds.length > 0) {
    base = base.where('users.id', 'not in', excludeUserIds)
  }
  if (options.query) {
    base = base.where(() => nameOrEmailCondition(options.query))
  }

  const [totalRow, recipients] = await Promise.all([
    base
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow(),
    base
      .select(['users.id', 'users.email', 'users.name', 'users.image'])
      .orderBy('users.email', 'asc')
      .limit(RECIPIENT_SEARCH_LIMIT)
      .execute(),
  ])

  return { recipients, total: Number(totalRow.count) }
}

function removedMemberGuard(
  db: Kysely<DB>,
  workspaceId: string,
  targetUserId: string,
  actorId: string,
) {
  return db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', targetUserId)
    .where('status', '=', 'removed')
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('users')
          .select('id')
          .where('id', '=', targetUserId)
          .where('kind', '=', 'human'),
      ),
    )
    .where(({ exists }) =>
      exists(workspaceAdminQuery(db, actorId, workspaceId)),
    )
}

function eligibleAssetRecipient(
  db: Kysely<DB>,
  workspaceId: string,
  recipientUserId: string,
) {
  return db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('users.id')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.user_id', '=', recipientUserId)
    .where('workspace_members.status', '=', 'active')
    .where('users.workspace_id', '=', workspaceId)
    .where('users.kind', '=', 'human')
}

export async function transferRemovedMemberAssets(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
  recipientUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized

  const [target, recipient, owned] = await Promise.all([
    db
      .selectFrom('workspace_members')
      .select('user_id')
      .where('workspace_id', '=', actor.workspaceId)
      .where('user_id', '=', targetUserId)
      .where('status', '=', 'removed')
      .executeTakeFirst(),
    eligibleAssetRecipient(
      db,
      actor.workspaceId,
      recipientUserId,
    ).executeTakeFirst(),
    db
      .selectFrom('shareables')
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .where('workspace_id', '=', actor.workspaceId)
      .where('owner_user_id', '=', targetUserId)
      .executeTakeFirstOrThrow(),
  ])
  if (!target || !recipient) {
    return { kind: 'not-found' }
  }
  if (Number(owned.count) === 0) return { kind: 'ok' }

  const meetings = await db
    .selectFrom('meetings')
    .innerJoin('shareables', 'shareables.id', 'meetings.shareable_id')
    .select('shareables.id')
    .where('shareables.workspace_id', '=', actor.workspaceId)
    .where('shareables.owner_user_id', '=', targetUserId)
    .execute()

  const now = nowIso()
  const inboxId = nanoid()
  const commonGuard = () =>
    removedMemberGuard(db, actor.workspaceId, targetUserId, actor.id)

  await runD1Batch(
    db,
    db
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
          .where('id', '=', recipientUserId)
          .where(({ exists }) => exists(commonGuard()))
          .where(({ exists }) =>
            exists(
              eligibleAssetRecipient(db, actor.workspaceId, recipientUserId),
            ),
          )
          .where(({ exists }) =>
            exists(
              db
                .selectFrom('shareables')
                .select('id')
                .where('workspace_id', '=', actor.workspaceId)
                .where('owner_user_id', '=', targetUserId),
            ),
          )
          .select([
            eb.val(nanoid(16)).as('id'),
            eb.val(actor.workspaceId).as('workspace_id'),
            eb.val(actor.id).as('actor_user_id'),
            eb.val('assets.transfer').as('type'),
            eb.val('user').as('subject_type'),
            eb.val(targetUserId).as('subject_id'),
            sql<string>`json_object('recipient_user_id', ${recipientUserId}, 'recipient_email', users.email, 'artifact_count', (SELECT COUNT(*) FROM shareables WHERE workspace_id = ${actor.workspaceId} AND owner_user_id = ${targetUserId}))`.as(
              'payload',
            ),
            eb.val(now).as('created_at'),
          ]),
      ),
    db
      .insertInto('artifact_containers')
      .columns([
        'id',
        'workspace_id',
        'kind',
        'owner_user_id',
        'created_by_id',
        'name',
        'created_at',
        'updated_at',
      ])
      .expression((eb) =>
        eb
          .selectFrom('users')
          .where('id', '=', recipientUserId)
          .where(({ exists }) => exists(commonGuard()))
          .where(({ exists }) =>
            exists(
              eligibleAssetRecipient(db, actor.workspaceId, recipientUserId),
            ),
          )
          .where(({ exists }) =>
            exists(
              db
                .selectFrom('shareables')
                .innerJoin(
                  'artifact_containers',
                  'artifact_containers.id',
                  'shareables.container_id',
                )
                .select('shareables.id')
                .where('shareables.workspace_id', '=', actor.workspaceId)
                .where('shareables.owner_user_id', '=', targetUserId)
                .where('artifact_containers.kind', '=', 'inbox')
                .where('artifact_containers.owner_user_id', '=', targetUserId),
            ),
          )
          .where(({ not, exists }) =>
            not(
              exists(
                db
                  .selectFrom('artifact_containers')
                  .select('id')
                  .where('workspace_id', '=', actor.workspaceId)
                  .where('kind', '=', 'inbox')
                  .where('owner_user_id', '=', recipientUserId),
              ),
            ),
          )
          .select([
            eb.val(inboxId).as('id'),
            eb.val(actor.workspaceId).as('workspace_id'),
            eb.val('inbox').as('kind'),
            eb.val(recipientUserId).as('owner_user_id'),
            eb.val(recipientUserId).as('created_by_id'),
            eb.val(INBOX_CONTAINER_NAME).as('name'),
            eb.val(now).as('created_at'),
            eb.val(now).as('updated_at'),
          ]),
      ),
    db
      .deleteFrom('artifact_keys')
      .where('owner_user_id', '=', targetUserId)
      .where('workspace_id', '=', actor.workspaceId)
      .where(
        'shareable_id',
        'in',
        db
          .selectFrom('shareables')
          .select('id')
          .where('owner_user_id', '=', targetUserId)
          .where('workspace_id', '=', actor.workspaceId),
      )
      .where(({ exists }) => exists(commonGuard()))
      .where(({ exists }) =>
        exists(eligibleAssetRecipient(db, actor.workspaceId, recipientUserId)),
      ),
    db
      .updateTable('shareables')
      .set({
        container_id: sql<string>`(SELECT id FROM artifact_containers WHERE workspace_id = ${actor.workspaceId} AND kind = 'inbox' AND owner_user_id = ${recipientUserId})`,
        updated_at: now,
      })
      .where('workspace_id', '=', actor.workspaceId)
      .where('owner_user_id', '=', targetUserId)
      .where(
        'container_id',
        'in',
        db
          .selectFrom('artifact_containers')
          .select('id')
          .where('workspace_id', '=', actor.workspaceId)
          .where('kind', '=', 'inbox')
          .where('owner_user_id', '=', targetUserId),
      )
      .where(({ exists }) => exists(commonGuard()))
      .where(({ exists }) =>
        exists(eligibleAssetRecipient(db, actor.workspaceId, recipientUserId)),
      ),
    db
      .updateTable('access_requests')
      .set({ handler_user_id: recipientUserId, updated_at: now })
      .where('status', '=', 'pending')
      .where('handler_user_id', '=', targetUserId)
      .where(
        'shareable_id',
        'in',
        db
          .selectFrom('shareables')
          .select('id')
          .where('workspace_id', '=', actor.workspaceId)
          .where('owner_user_id', '=', targetUserId),
      )
      .where(({ exists }) => exists(commonGuard()))
      .where(({ exists }) =>
        exists(eligibleAssetRecipient(db, actor.workspaceId, recipientUserId)),
      ),
    db
      .deleteFrom('meetings')
      .where(
        'shareable_id',
        'in',
        db
          .selectFrom('shareables')
          .select('id')
          .where('workspace_id', '=', actor.workspaceId)
          .where('owner_user_id', '=', targetUserId),
      )
      .where(({ exists }) => exists(commonGuard()))
      .where(({ exists }) =>
        exists(eligibleAssetRecipient(db, actor.workspaceId, recipientUserId)),
      ),
    db
      .updateTable('shareables')
      .set({ owner_user_id: recipientUserId, updated_at: now })
      .where('workspace_id', '=', actor.workspaceId)
      .where('owner_user_id', '=', targetUserId)
      .where(({ exists }) => exists(commonGuard()))
      .where(({ exists }) =>
        exists(eligibleAssetRecipient(db, actor.workspaceId, recipientUserId)),
      ),
  )

  const remaining = await db
    .selectFrom('shareables')
    .select('id')
    .where('workspace_id', '=', actor.workspaceId)
    .where('owner_user_id', '=', targetUserId)
    .executeTakeFirst()
  if (remaining) return { kind: 'not-found' }
  await deleteContentsOfMeetings(meetings.map(({ id }) => id))
  return { kind: 'ok' }
}

export async function restoreWorkspaceMember(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized
  const target = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select(['users.workspace_id', 'users.email', 'users.name'])
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('workspace_members.status', '=', 'removed')
    .where('users.kind', '=', 'human')
    .executeTakeFirst()
  if (!target) {
    const alreadyRestored = await db
      .selectFrom('workspace_members')
      .innerJoin('users', 'users.id', 'workspace_members.user_id')
      .select('workspace_members.user_id')
      .where('workspace_members.workspace_id', '=', actor.workspaceId)
      .where('workspace_members.user_id', '=', targetUserId)
      .where('workspace_members.status', '=', 'active')
      .where('users.workspace_id', '=', actor.workspaceId)
      .executeTakeFirst()
    return alreadyRestored ? { kind: 'ok' } : { kind: 'not-found' }
  }

  const sourceWorkspaceId = target.workspace_id
  const now = nowIso()
  const restoreGuard = () =>
    workspaceMemberRestoreGuard(db, actor, targetUserId, sourceWorkspaceId)
  const detail = JSON.stringify({ email: target.email, name: target.name })
  await runD1Batch(
    db,
    db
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
          .where('id', '=', targetUserId)
          .where(restoreGuard())
          .select([
            eb.val(nanoid(16)).as('id'),
            eb.val(actor.workspaceId).as('workspace_id'),
            eb.val(actor.id).as('actor_user_id'),
            eb.val('member.restore').as('type'),
            eb.val('user').as('subject_type'),
            eb.val(targetUserId).as('subject_id'),
            eb.val(detail).as('payload'),
            eb.val(now).as('created_at'),
          ]),
      ),
    db
      .updateTable('users')
      .set({ workspace_id: actor.workspaceId, updated_at: now })
      .where('id', '=', targetUserId)
      .where('workspace_id', '=', sourceWorkspaceId)
      .where(restoreGuard()),
    db
      .updateTable('workspace_members')
      .set({
        status: 'active',
        removed_at: null,
        removed_by: null,
        updated_at: now,
      })
      .where('workspace_id', '=', actor.workspaceId)
      .where('user_id', '=', targetUserId)
      .where('status', '=', 'removed')
      .where(restoreGuard()),
  )
  const restored = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('workspace_members.status')
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('users.workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()
  return restored?.status === 'active' ? { kind: 'ok' } : { kind: 'not-found' }
}

function workspaceMemberRestoreGuard(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
  sourceWorkspaceId: string,
): Expression<SqlBool> {
  const eb = expressionBuilder<DB>()
  return eb.and([
    eb.exists(workspaceAdminQuery(db, actor.id, actor.workspaceId)),
    eb.exists(
      db
        .selectFrom('workspace_members')
        .select('user_id')
        .where('workspace_id', '=', actor.workspaceId)
        .where('user_id', '=', targetUserId)
        .where('status', '=', 'removed'),
    ),
    eb.not(
      eb.exists(
        db
          .selectFrom('users')
          .select('id')
          .where('workspace_id', '=', sourceWorkspaceId)
          .where('id', '!=', targetUserId),
      ),
    ),
    eb.exists(
      db
        .selectFrom('users')
        .select('id')
        .where('id', '=', targetUserId)
        .where('kind', '=', 'human')
        .where('workspace_id', 'in', [sourceWorkspaceId, actor.workspaceId]),
    ),
  ])
}

export async function updateWorkspaceName(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  name: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized

  const trimmed = name.trim()
  if (!trimmed || trimmed.length > WORKSPACE_NAME_MAX_LENGTH) {
    return { kind: 'invalid' }
  }

  await db
    .updateTable('workspaces')
    .set({ name: trimmed })
    .where('id', '=', actor.workspaceId)
    .execute()

  return { kind: 'ok' }
}

export async function transferWorkspaceOwner(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceOwner(db, actor)
  if (authorized.kind !== 'ok') return authorized
  if (targetUserId === actor.id) return { kind: 'self-forbidden' }
  const now = nowIso()
  const auditId = nanoid(16)
  const transferDetail = JSON.stringify({
    from_user_id: actor.id,
    to_user_id: targetUserId,
  })
  const targetBeforeTransfer = await db
    .selectFrom('workspace_members')
    .select('role')
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', targetUserId)
    .where('status', '=', 'active')
    .executeTakeFirst()
  if (
    !targetBeforeTransfer ||
    !['member', 'admin'].includes(targetBeforeTransfer.role)
  ) {
    return { kind: 'not-found' }
  }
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
        .selectFrom('workspace_members')
        .where('workspace_id', '=', actor.workspaceId)
        .where('user_id', '=', targetUserId)
        .where('status', '=', 'active')
        .where(({ exists }) =>
          exists(activeWorkspaceOwnerQuery(db, actor.id, actor.workspaceId)),
        )
        .where(({ exists }) =>
          exists(eligibleAdminTarget(db, actor, targetUserId)),
        )
        .where(({ eb: condition }) =>
          condition('role', 'in', ['member', 'admin']),
        )
        .select([
          eb.val(auditId).as('id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(actor.id).as('actor_user_id'),
          eb.val('owner.transfer').as('type'),
          eb.val('user').as('subject_type'),
          eb.val(targetUserId).as('subject_id'),
          eb.val(transferDetail).as('payload'),
          eb.val(now).as('created_at'),
        ]),
    )
  const demoteActor = db
    .updateTable('workspace_members')
    .set({ role: 'admin', updated_at: now })
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', actor.id)
    .where('role', '=', 'owner')
    .where(({ exists }) =>
      exists(activeWorkspaceOwnerQuery(db, actor.id, actor.workspaceId)),
    )
    .where(({ exists }) => exists(eligibleAdminTarget(db, actor, targetUserId)))
  const promoteTarget = db
    .updateTable('workspace_members')
    .set({ role: 'owner', updated_at: now })
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', targetUserId)
    .where('status', '=', 'active')
    .where('role', 'in', ['member', 'admin'])
    .where(({ exists }) => exists(eligibleAdminTarget(db, actor, targetUserId)))
    .where(({ exists }) =>
      exists(
        db
          .selectFrom('workspace_members')
          .select('user_id')
          .where('workspace_id', '=', actor.workspaceId)
          .where('user_id', '=', actor.id)
          .where('role', '=', 'admin'),
      ),
    )
    .where(({ exists }) =>
      exists(
        db
          .selectFrom('activities')
          .select('id')
          .where('id', '=', auditId)
          .where('workspace_id', '=', actor.workspaceId)
          .where('actor_user_id', '=', actor.id)
          .where('type', '=', 'owner.transfer'),
      ),
    )

  await runD1Batch(db, auditInsert, demoteActor, promoteTarget)

  const [promoted, audited] = await Promise.all([
    db
      .selectFrom('workspace_members')
      .select('user_id')
      .where('workspace_id', '=', actor.workspaceId)
      .where('user_id', '=', targetUserId)
      .where('role', '=', 'owner')
      .executeTakeFirst(),
    db
      .selectFrom('activities')
      .select('id')
      .where('id', '=', auditId)
      .executeTakeFirst(),
  ])
  if (!promoted || !audited) {
    const stillOwner = await activeWorkspaceOwnerQuery(
      db,
      actor.id,
      actor.workspaceId,
    ).executeTakeFirst()
    if (!stillOwner) return { kind: 'forbidden' }
    const stillAdmin = await requireWorkspaceAdmin(db, actor)
    return stillAdmin.kind === 'ok' ? { kind: 'not-found' } : stillAdmin
  }
  return { kind: 'ok' }
}

function removableMembershipGuard(
  db: Kysely<DB>,
  workspaceId: string,
  targetUserId: string,
  actorId: string,
) {
  return db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', targetUserId)
    .where('role', '=', 'member')
    .where('status', '!=', 'removed')
    .where(({ exists }) =>
      exists(workspaceAdminQuery(db, actorId, workspaceId)),
    )
}

export async function removeWorkspaceMember(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceAdmin(db, actor)
  if (authorized.kind !== 'ok') return authorized

  const target = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select([
      'workspace_members.role',
      'workspace_members.status',
      'users.email',
      'users.name',
      'users.workspace_id',
      'users.oauth_token_version',
    ])
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('users.kind', '=', 'human')
    .executeTakeFirst()

  if (!target) return { kind: 'not-found' }
  // A retried removal converges: the target query already proves this
  // workspace holds a removed human membership for the target, which is the
  // end state the caller asked for. requireWorkspaceAdmin above needs the
  // actor's own membership to be active, so the target is never the actor
  // here, and the guarded batch below would write nothing anyway.
  if (target.status === 'removed') return { kind: 'ok' }
  if (targetUserId === actor.id) return { kind: 'self-forbidden' }
  if (target.role === 'owner' || target.role === 'admin') {
    return { kind: 'not-found' }
  }

  const oldWorkspaceId = actor.workspaceId
  const now = nowIso()
  const targetCurrentlyInWorkspace = target.workspace_id === oldWorkspaceId

  const removalAuditId = nanoid(16)
  const removalDetail = sql<string>`json_object(
    'email', ${target.email}, 'name', ${target.name},
    'revoked_api_token_count', ${targetCurrentlyInWorkspace ? sql`(select count(*) from api_tokens where user_id = ${targetUserId} and revoked_at is null)` : sql`0`},
    'revoked_oauth_token_count', ${targetCurrentlyInWorkspace ? sql`((select count(*) from oauthAccessToken where userId = ${targetUserId}) + (select count(*) from oauthRefreshToken where userId = ${targetUserId}))` : sql`0`}
  )`
  const membershipGuard = sql<boolean>`exists ${removableMembershipGuard(
    db,
    oldWorkspaceId,
    targetUserId,
    actor.id,
  )}`
  // Check the snapshot once, before this batch changes the workspace/version.
  // A completed removal and restoration invalidates a delayed request too.
  const startingGuard = sql<boolean>`${membershipGuard} and exists (
    select 1 from users where id = ${targetUserId}
      and workspace_id = ${target.workspace_id}
      and oauth_token_version = ${target.oauth_token_version}
  )`
  // The guarded audit is in this same transaction. It keeps the decision valid
  // after our own version increment and workspace move, without admitting a
  // request whose initial guard failed.
  const removalGuard = sql<boolean>`${membershipGuard} and exists (
    select 1 from activities where id = ${removalAuditId}
  )`
  const removalBatch: Compilable<unknown>[] = [
    db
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
          .selectFrom('workspace_members')
          .where(startingGuard)
          .where('workspace_id', '=', oldWorkspaceId)
          .where('user_id', '=', targetUserId)
          .where('role', '=', 'member')
          .where('status', '!=', 'removed')
          .where(({ exists }) =>
            exists(workspaceAdminQuery(db, actor.id, oldWorkspaceId)),
          )
          .select([
            eb.val(removalAuditId).as('id'),
            eb.val(oldWorkspaceId).as('workspace_id'),
            eb.val(actor.id).as('actor_user_id'),
            eb.val('member.remove').as('type'),
            eb.val('user').as('subject_type'),
            eb.val(targetUserId).as('subject_id'),
            removalDetail.as('payload'),
            eb.val(now).as('created_at'),
          ]),
      ),
  ]
  if (targetCurrentlyInWorkspace) {
    const oauthDb = db.withTables<{
      oauthAccessToken: { userId: string | null }
      oauthRefreshToken: { userId: string }
    }>()
    removalBatch.push(
      db
        .updateTable('api_tokens')
        .set({ revoked_at: now })
        .where('user_id', '=', targetUserId)
        .where('revoked_at', 'is', null)
        .where(removalGuard),
      oauthDb
        .deleteFrom('oauthAccessToken')
        .where('userId', '=', targetUserId)
        .where(removalGuard),
      oauthDb
        .deleteFrom('oauthRefreshToken')
        .where('userId', '=', targetUserId)
        .where(removalGuard),
      db
        .updateTable('users')
        .set({ oauth_token_version: sql`oauth_token_version + 1` })
        .where('id', '=', targetUserId)
        .where(removalGuard),
      ...buildCliRefreshCredentialRevocationStatements(db, {
        actorUserId: actor.id,
        targetUserId,
        workspaceId: oldWorkspaceId,
        reason: 'member_removal',
        guard: removalGuard,
        deleteSessions: false,
      }),
      db
        .deleteFrom('sessions')
        .where('user_id', '=', targetUserId)
        .where(removalGuard),
    )
  }
  if (targetCurrentlyInWorkspace) {
    const newWorkspaceId = nanoid()
    const workspaceName = `${target.email}'s workspace`
    removalBatch.push(
      db
        .insertInto('workspaces')
        .columns([
          'id',
          'hd',
          'name',
          'created_at',
          'plan',
          'self_upload_enabled',
          'link_sharing_enabled',
          'link_expiry_default_days',
          'link_expiry_max_days',
        ])
        .expression((eb) =>
          eb
            .selectFrom('users')
            .where('id', '=', targetUserId)
            .where('workspace_id', '=', oldWorkspaceId)
            .where(removalGuard)
            .select([
              eb.val(newWorkspaceId).as('id'),
              eb.val(null).as('hd'),
              eb.val(workspaceName).as('name'),
              eb.val(now).as('created_at'),
              eb.val(PERSONAL_WORKSPACE_DEFAULTS.plan).as('plan'),
              eb
                .val(PERSONAL_WORKSPACE_DEFAULTS.self_upload_enabled)
                .as('self_upload_enabled'),
              eb
                .val(PERSONAL_WORKSPACE_DEFAULTS.link_sharing_enabled)
                .as('link_sharing_enabled'),
              eb
                .val(PERSONAL_WORKSPACE_DEFAULTS.link_expiry_default_days)
                .as('link_expiry_default_days'),
              eb
                .val(PERSONAL_WORKSPACE_DEFAULTS.link_expiry_max_days)
                .as('link_expiry_max_days'),
            ]),
        ),
      db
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
            .where('id', '=', targetUserId)
            .where('workspace_id', '=', oldWorkspaceId)
            .where(removalGuard)
            .select([
              eb.val(newWorkspaceId).as('workspace_id'),
              eb.val(targetUserId).as('user_id'),
              eb.val('owner').as('role'),
              eb.val('active').as('status'),
              eb.val(now).as('created_at'),
              eb.val(now).as('updated_at'),
            ]),
        ),
      db
        .updateTable('users')
        .set({ workspace_id: newWorkspaceId, updated_at: now })
        .where('id', '=', targetUserId)
        .where('workspace_id', '=', oldWorkspaceId)
        .where(removalGuard),
    )
  }

  removalBatch.push(
    db
      .updateTable('workspace_members')
      .where(removalGuard)
      .set({
        status: 'removed',
        removed_at: now,
        removed_by: actor.id,
        updated_at: now,
      })
      .where('workspace_id', '=', oldWorkspaceId)
      .where('user_id', '=', targetUserId)
      .where('role', '=', 'member')
      .where('status', '!=', 'removed')
      .where(({ exists }) =>
        exists(workspaceAdminQuery(db, actor.id, oldWorkspaceId)),
      ),
  )
  await runD1Batch(db, ...removalBatch)

  const removed = await db
    .selectFrom('workspace_members')
    .select('status')
    .where('workspace_id', '=', oldWorkspaceId)
    .where('user_id', '=', targetUserId)
    .executeTakeFirst()
  if (removed?.status !== 'removed') {
    const stillAdmin = await requireWorkspaceAdmin(db, actor)
    return stillAdmin.kind === 'ok' ? { kind: 'not-found' } : stillAdmin
  }
  return { kind: 'ok' }
}

function eligibleAdminTarget(
  db: Kysely<DB>,
  actor: { workspaceId: string },
  targetUserId: string,
) {
  return db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('users.id')
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('users.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.status', '=', 'active')
    .where('users.kind', '=', 'human')
}

export async function grantWorkspaceAdmin(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceOwner(db, actor)
  if (authorized.kind !== 'ok') return authorized
  const target = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select(['workspace_members.role', 'workspace_members.status'])
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('users.workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()
  if (target?.status === 'active' && target.role === 'admin')
    return { kind: 'ok' }
  if (!target || target.status !== 'active' || target.role !== 'member') {
    return { kind: 'not-found' }
  }
  return runRoleMutationBatch(
    db,
    actor,
    targetUserId,
    'admin.grant',
    'member',
    'admin',
  )
}

export async function revokeWorkspaceAdmin(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
): Promise<TeamMutationResult> {
  const authorized = await requireWorkspaceOwner(db, actor)
  if (authorized.kind !== 'ok') return authorized
  const target = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select(['workspace_members.role', 'workspace_members.status'])
    .where('workspace_members.workspace_id', '=', actor.workspaceId)
    .where('workspace_members.user_id', '=', targetUserId)
    .where('users.workspace_id', '=', actor.workspaceId)
    .executeTakeFirst()
  if (target?.status === 'active' && target.role === 'member')
    return { kind: 'ok' }
  if (!target || target.status !== 'active' || target.role !== 'admin') {
    return { kind: 'not-found' }
  }
  return runRoleMutationBatch(
    db,
    actor,
    targetUserId,
    'admin.revoke',
    'admin',
    'member',
  )
}

async function runRoleMutationBatch(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
  targetUserId: string,
  action: 'admin.grant' | 'admin.revoke',
  fromRole: 'member' | 'admin',
  toRole: 'admin' | 'member',
): Promise<TeamMutationResult> {
  const now = nowIso()
  const auditId = nanoid(16)
  const detail = JSON.stringify({
    from_role: fromRole,
    to_role: toRole,
    target_user_id: targetUserId,
  })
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
        .selectFrom('workspace_members')
        .where('workspace_id', '=', actor.workspaceId)
        .where('user_id', '=', targetUserId)
        .where('role', '=', fromRole)
        .where('status', '=', 'active')
        .where(({ exists }) =>
          exists(activeWorkspaceOwnerQuery(db, actor.id, actor.workspaceId)),
        )
        .where(({ exists }) =>
          exists(eligibleAdminTarget(db, actor, targetUserId)),
        )
        .select([
          eb.val(auditId).as('id'),
          eb.val(actor.workspaceId).as('workspace_id'),
          eb.val(actor.id).as('actor_user_id'),
          eb.val(action).as('type'),
          eb.val('user').as('subject_type'),
          eb.val(targetUserId).as('subject_id'),
          eb.val(detail).as('payload'),
          eb.val(now).as('created_at'),
        ]),
    )
  const update = db
    .updateTable('workspace_members')
    .set({ role: toRole, updated_at: now })
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', targetUserId)
    .where('role', '=', fromRole)
    .where('status', '=', 'active')
    .where(({ exists }) =>
      exists(
        db.selectFrom('activities').select('id').where('id', '=', auditId),
      ),
    )
  await runD1Batch(db, audit, update)
  const changed = await db
    .selectFrom('workspace_members')
    .select('role')
    .where('workspace_id', '=', actor.workspaceId)
    .where('user_id', '=', targetUserId)
    .where('status', '=', 'active')
    .executeTakeFirst()
  if (changed?.role === toRole) return { kind: 'ok' }
  const stillOwner = (await requireWorkspaceOwner(db, actor)).kind === 'ok'
  if (!stillOwner) return { kind: 'forbidden' }
  return { kind: 'not-found' }
}

async function loadUser(db: Kysely<DB>, userId: string): Promise<TeamMember> {
  const row = await db
    .selectFrom('users')
    .select(['id', 'email', 'name', 'image'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  return row
}

export async function workspaceHasMeetings(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('meetings')
    .innerJoin(
      'workspace_members',
      'workspace_members.user_id',
      'meetings.recorder_user_id',
    )
    .select('meetings.shareable_id')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .limit(1)
    .executeTakeFirst()
  return row !== undefined
}

export async function loadRemovedWorkspaceMembers(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<RemovedTeamMember[]> {
  const rows = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select(['users.id', 'users.email', 'users.name', 'users.image'])
    .select((eb) =>
      eb
        .selectFrom('shareables')
        .select(({ fn }) => fn.countAll<number>().as('count'))
        .whereRef('shareables.owner_user_id', '=', 'users.id')
        .where('shareables.workspace_id', '=', workspaceId)
        .as('owned_artifact_count'),
    )
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '=', 'removed')
    .where('users.kind', '=', 'human')
    .orderBy('users.email', 'asc')
    .execute()

  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    image: row.image,
    ownedArtifactCount: Number(row.owned_artifact_count),
  }))
}
