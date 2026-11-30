import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { runD1Batch } from '~/lib/d1-batch.server'
import type { TeamMutationResult } from '~/lib/team-management'
import { workspaceAdminQuery } from '~/services/access.server'

export async function ensureActiveWorkspaceMembership(
  db: Kysely<DB>,
  userId: string,
  workspaceId: string | null,
  now: string,
  options: {
    reactivateRemoved?: boolean
    personalWorkspaceOwner?: boolean
  } = {},
): Promise<void> {
  const query = db
    .insertInto('workspace_members')
    .values({
      workspace_id:
        workspaceId ??
        db
          .selectFrom('users')
          .select('workspace_id')
          .where('id', '=', userId)
          .where('kind', '=', 'human'),
      user_id: userId,
      role: options.personalWorkspaceOwner ? 'owner' : 'member',
      status: 'active',
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) =>
      options.reactivateRemoved
        ? oc.columns(['workspace_id', 'user_id']).doUpdateSet({
            role: sql<
              'admin' | 'member' | 'owner'
            >`CASE WHEN status = 'removed' THEN 'member' ELSE role END`,
            status: 'active',
            removed_at: null,
            removed_by: null,
            updated_at: now,
          })
        : oc.columns(['workspace_id', 'user_id']).doNothing(),
    )
  if (options.personalWorkspaceOwner) await runD1Batch(db, query)
  else await query.execute()
}

export async function ensureWorkspaceAdmin(
  db: Kysely<DB>,
  workspaceId: string,
  now: string,
): Promise<string | null> {
  const owner = db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('role', '=', 'owner')
    .where('status', '=', 'active')
  const existing = await owner.executeTakeFirst()
  if (existing) return existing.user_id

  const candidate = db
    .selectFrom('users as u')
    .leftJoin('workspace_members as m', (join) =>
      join
        .onRef('m.user_id', '=', 'u.id')
        .on('m.workspace_id', '=', workspaceId),
    )
    .where('u.kind', '=', 'human')
    .where((eb) =>
      eb.or([
        eb('u.workspace_id', '=', workspaceId),
        eb('m.role', '=', 'admin'),
      ]),
    )
    .where((eb) =>
      eb.or([eb('m.status', 'is', null), eb('m.status', '=', 'active')]),
    )
    .where((eb) => eb.not(eb.exists(owner)))
  const selected = candidate
    .select((eb) => [
      eb.val(workspaceId).as('workspace_id'),
      'u.id as user_id',
      eb.val('owner' as const).as('role'),
      eb.val('active' as const).as('status'),
      eb.val(now).as('created_at'),
      eb.val(now).as('updated_at'),
    ])
    .orderBy(sql`CASE WHEN m.role = 'admin' THEN 0 ELSE 1 END`)
    .orderBy(sql`m.first_contributed_at ASC NULLS LAST`)
    .orderBy('u.created_at')
    .orderBy('u.id')
    .limit(1)
  const release = db
    .updateTable('workspace_members')
    .set({ role: 'member' })
    .where('workspace_id', '=', workspaceId)
    .where('role', '=', 'owner')
    .where('status', '=', 'removed')
    .where((eb) => eb.exists(candidate.select('u.id')))
  const promotion = db
    .insertInto('workspace_members')
    .columns([
      'workspace_id',
      'user_id',
      'role',
      'status',
      'created_at',
      'updated_at',
    ])
    .expression(selected)
    .onConflict((oc) =>
      oc
        .columns(['workspace_id', 'user_id'])
        .doUpdateSet({ role: 'owner', updated_at: now }),
    )
  await runD1Batch(db, release, promotion)
  return (await owner.executeTakeFirst())?.user_id ?? null
}

export async function requireWorkspaceAdmin(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
): Promise<TeamMutationResult> {
  const actorMembership = await workspaceAdminQuery(
    db,
    actor.id,
    actor.workspaceId,
  ).executeTakeFirst()
  return { kind: actorMembership ? 'ok' : 'forbidden' }
}

export async function requireWorkspaceOwner(
  db: Kysely<DB>,
  actor: { id: string; workspaceId: string },
): Promise<TeamMutationResult> {
  const owner = await activeWorkspaceOwnerQuery(
    db,
    actor.id,
    actor.workspaceId,
  ).executeTakeFirst()
  return owner ? { kind: 'ok' } : { kind: 'forbidden' }
}

export function activeWorkspaceOwnerQuery(
  db: Kysely<DB>,
  userId: string,
  workspaceId: string,
) {
  return db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', userId)
    .where('role', '=', 'owner')
    .where('status', '=', 'active')
}
