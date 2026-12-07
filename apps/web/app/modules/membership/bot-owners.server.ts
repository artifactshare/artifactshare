import { sql, type Kysely, type RawBuilder } from 'kysely'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import { runD1Batch } from '~/lib/d1-batch.server'
import { activeWorkspaceAdminSql } from '~/modules/access'
import type { DB } from '~/types/db'

type Actor = { id: string; workspaceId: string }

export type TransferBotOwnerResult =
  | { kind: 'ok' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  | { kind: 'bot-owner-invalid' }

export function botOwnerActiveSql(
  ownerUserId: string | RawBuilder<unknown>,
  workspaceId: string | RawBuilder<unknown>,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM workspace_members owner_member
    JOIN users owner_user ON owner_user.id = owner_member.user_id AND owner_user.kind = 'human'
    WHERE owner_member.user_id = ${ownerUserId}
      AND owner_member.workspace_id = ${workspaceId}
      AND owner_member.status = 'active'
  )`
}

// invariant: only the owner and the workspace admins give a bot a new token,
// stop it or hand it over (test: apps/web/app/modules/membership/bot-members.server.test.ts)
export function botOwnerOrAdminSql(
  actor: Actor,
  botUserId: string | RawBuilder<unknown>,
): RawBuilder<boolean> {
  return sql<boolean>`(${activeWorkspaceAdminSql({
    workspaceId: actor.workspaceId,
    userId: actor.id,
  })}
    OR EXISTS (
      SELECT 1 FROM bot_owners owned
      JOIN users owned_bot ON owned_bot.id = owned.bot_user_id
        AND owned_bot.kind = 'bot'
        AND owned_bot.workspace_id = ${actor.workspaceId}
      WHERE owned.bot_user_id = ${botUserId}
        AND owned.owner_user_id = ${actor.id}
        AND ${botOwnerActiveSql(sql.ref('owned.owner_user_id'), actor.workspaceId)}
    ))`
}

export async function viewerControlsBot(
  db: Kysely<DB>,
  actor: Actor,
  botUserId: string,
): Promise<boolean> {
  return Boolean(
    await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.id)
      .where('kind', '=', 'human')
      .where(botOwnerOrAdminSql(actor, botUserId))
      .executeTakeFirst(),
  )
}

export async function transferBotOwnership(
  db: Kysely<DB>,
  actor: Actor,
  input: { botUserId: string; ownerUserId: string },
): Promise<TransferBotOwnerResult> {
  const authority = botOwnerOrAdminSql(actor, input.botUserId)
  if (
    !(await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.id)
      .where('kind', '=', 'human')
      .where(authority)
      .executeTakeFirst())
  )
    return { kind: 'forbidden' }
  const bot = await db
    .selectFrom('users')
    .leftJoin('bot_owners as owned', 'owned.bot_user_id', 'users.id')
    .select(['users.name', 'owned.owner_user_id as ownerUserId'])
    .where('users.id', '=', input.botUserId)
    .where('users.workspace_id', '=', actor.workspaceId)
    .where('users.kind', '=', 'bot')
    .executeTakeFirst()
  if (!bot) return { kind: 'not-found' }
  const owner = await db
    .selectFrom('users')
    .select('email')
    .where('id', '=', input.ownerUserId)
    .where('kind', '=', 'human')
    .where(botOwnerActiveSql(input.ownerUserId, actor.workspaceId))
    .executeTakeFirst()
  if (!owner) return { kind: 'bot-owner-invalid' }
  if (bot.ownerUserId === input.ownerUserId) return { kind: 'ok' }

  const now = nowIso()
  const eligible = sql<boolean>`${authority} AND ${botOwnerActiveSql(input.ownerUserId, actor.workspaceId)}`
  const claim = db
    .insertInto('bot_owners')
    .columns(['bot_user_id', 'owner_user_id', 'owner_left_notice_at'])
    .expression((eb) =>
      eb
        .selectFrom('users')
        .where('users.id', '=', input.botUserId)
        .where('users.kind', '=', 'bot')
        .where(eligible)
        .select([
          eb.val(input.botUserId).as('bot_user_id'),
          eb.val(input.ownerUserId).as('owner_user_id'),
          eb.val(null).as('owner_left_notice_at'),
        ]),
    )
    .onConflict((conflict) =>
      conflict
        .column('bot_user_id')
        .doUpdateSet({
          owner_user_id: input.ownerUserId,
          owner_left_notice_at: null,
        })
        .where(eligible),
    )

  await runD1Batch(
    db,
    claim,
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
          .selectFrom('bot_owners')
          .where('bot_user_id', '=', input.botUserId)
          .where('owner_user_id', '=', input.ownerUserId)
          .select([
            eb.val(nanoid()).as('id'),
            eb.val(actor.workspaceId).as('workspace_id'),
            eb.val(actor.id).as('actor_user_id'),
            eb.val('bot.owner.transfer').as('type'),
            eb.val('user').as('subject_type'),
            eb.val(input.botUserId).as('subject_id'),
            eb
              .val(
                JSON.stringify({
                  name: bot.name,
                  recipient_email: owner.email,
                }),
              )
              .as('payload'),
            eb.val(now).as('created_at'),
          ]),
      ),
  )
  const settled = await db
    .selectFrom('bot_owners')
    .select('owner_user_id')
    .where('bot_user_id', '=', input.botUserId)
    .where('owner_user_id', '=', input.ownerUserId)
    .executeTakeFirst()
  return settled ? { kind: 'ok' } : { kind: 'forbidden' }
}
