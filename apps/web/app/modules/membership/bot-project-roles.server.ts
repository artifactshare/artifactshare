import { sql, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import type { ProjectShareRole } from '~/lib/shareable-types'
import type { DB } from '~/types/db'
import { activeWorkspaceAdminSql, projectPlacementSql } from '~/modules/access'

type Actor = { id: string; workspaceId: string }

export type BotProjectRole = {
  id: string
  name: string
  role: ProjectShareRole
  archived: boolean
}

export type RemoveBotProjectRoleResult =
  | { kind: 'ok' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }

export function canAddBotToProjectSql(
  actor: Actor,
  projectId: string,
  email: string,
) {
  return sql<boolean>`${projectPlacementSql(actor, projectId)} AND ${botAudienceRoomSql(actor, projectId, email)}`
}

function botAudienceRoomSql(actor: Actor, projectId: string, email: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM artifact_containers p WHERE p.id = ${projectId} AND p.workspace_id = ${actor.workspaceId}
      AND p.kind = 'project' AND p.archived_at IS NULL
      AND (EXISTS (
        SELECT 1 FROM project_share_defaults g WHERE g.project_container_id = p.id AND ${lowerEmail('g.email')} = ${email.toLowerCase()}
      ) OR (SELECT count(*) FROM project_share_defaults g WHERE g.project_container_id = p.id) < ${MAX_GRANT_EMAILS})
  )`
}

export function listBotProjectRoles(
  db: Kysely<DB>,
  workspaceId: string,
  botEmail: string,
): Promise<BotProjectRole[]> {
  return db
    .selectFrom('project_share_defaults as g')
    .innerJoin('artifact_containers as p', 'p.id', 'g.project_container_id')
    .select([
      'p.id',
      'p.name',
      'g.role',
      sql<number>`(p.archived_at IS NOT NULL)`.as('archivedFlag'),
    ])
    .where(lowerEmail('g.email'), '=', botEmail.toLowerCase())
    .where('p.workspace_id', '=', workspaceId)
    .where('p.kind', '=', 'project')
    .orderBy('p.name')
    .orderBy('p.id')
    .execute()
    .then((rows) =>
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        archived: Boolean(row.archivedFlag),
      })),
    )
}

export async function removeBotProjectRole(
  db: Kysely<DB>,
  actor: Actor,
  input: { botUserId: string; projectId: string },
): Promise<RemoveBotProjectRoleResult> {
  const admin = activeWorkspaceAdminSql({
    workspaceId: actor.workspaceId,
    userId: actor.id,
  })
  if (
    !(await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.id)
      .where('kind', '=', 'human')
      .where(admin)
      .executeTakeFirst())
  )
    return { kind: 'forbidden' }
  const bot = await db
    .selectFrom('users')
    .select(['id', 'email', 'name'])
    .where('id', '=', input.botUserId)
    .where('workspace_id', '=', actor.workspaceId)
    .where('kind', '=', 'bot')
    .executeTakeFirst()
  if (!bot) return { kind: 'not-found' }
  const role = await db
    .selectFrom('project_share_defaults as g')
    .innerJoin('artifact_containers as p', 'p.id', 'g.project_container_id')
    .select(['g.id', 'g.role', 'p.name'])
    .where('p.id', '=', input.projectId)
    .where('p.workspace_id', '=', actor.workspaceId)
    .where('p.kind', '=', 'project')
    .where(lowerEmail('g.email'), '=', bot.email.toLowerCase())
    .executeTakeFirst()
  if (!role) return { kind: 'not-found' }
  const now = nowIso()
  await runD1Batch(
    db,
    db
      .deleteFrom('project_share_defaults')
      .where('id', '=', role.id)
      .where(admin),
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
          .where('users.id', '=', bot.id)
          .where(admin)
          .where(
            sql<boolean>`NOT EXISTS (SELECT 1 FROM project_share_defaults g WHERE g.id = ${role.id})`,
          )
          .select([
            eb.val(nanoid()).as('id'),
            eb.val(actor.workspaceId).as('workspace_id'),
            eb.val(actor.id).as('actor_user_id'),
            eb.val('bot.project.remove').as('type'),
            eb.val('user').as('subject_type'),
            eb.val(bot.id).as('subject_id'),
            eb
              .val(
                JSON.stringify({
                  name: bot.name,
                  project_id: input.projectId,
                  project_name: role.name,
                  role: role.role,
                }),
              )
              .as('payload'),
            eb.val(now).as('created_at'),
          ]),
      ),
  )
  const remains = await db
    .selectFrom('project_share_defaults')
    .select('id')
    .where('id', '=', role.id)
    .executeTakeFirst()
  return remains ? { kind: 'forbidden' } : { kind: 'ok' }
}
