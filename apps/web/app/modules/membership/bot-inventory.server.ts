import { sql, type Kysely } from 'kysely'
import {
  BOT_UNUSED_NOTICE_DAYS,
  BOT_UNUSED_STOP_DAYS,
  daysAfter,
  daysBefore,
} from '~/lib/bot-inventory'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { lowerEmail } from '~/lib/grant-emails.server'
import type { DB } from '~/types/db'
import { stopBot, type BotStopReason } from './bot-members.server'

const BOTS_PER_STEP = 100

type BotNoticeEmail = { to: string; subject: string; text: string }

type InventoryRun = {
  now: Date
  origin: string
  sendEmail: ((message: BotNoticeEmail) => Promise<void>) | null
}

type Bot = {
  id: string
  email: string
  name: string | null
  workspaceId: string
}

const lastUsedSql = sql<string>`coalesce(inventory.last_used_at, users.created_at)`

function activeBots(db: Kysely<DB>) {
  return db
    .selectFrom('users')
    .leftJoin('bot_inventory as inventory', 'inventory.bot_user_id', 'users.id')
    .select([
      'users.id',
      'users.email',
      'users.name',
      'users.workspace_id as workspaceId',
      lastUsedSql.as('lastUsedAt'),
      'inventory.unused_notice_at as unusedNoticeAt',
    ])
    .where('users.kind', '=', 'bot')
    .where('users.bot_stopped_at', 'is', null)
    .limit(BOTS_PER_STEP)
}

export async function runBotInventory(
  db: Kysely<DB>,
  run: InventoryRun,
): Promise<void> {
  await stopBotsWithArchivedDestinations(db, run)
  await stopUnusedBots(db, run)
  await noticeUnusedBots(db, run)
  await noticeBotsWhoseCreatorLeft(db, run)
}

function botRoleProjectSql(archived: 'any' | 'live') {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM project_share_defaults g
    JOIN artifact_containers p ON p.id = g.project_container_id
    WHERE ${lowerEmail('g.email')} = ${lowerEmail('users.email')}
      AND p.workspace_id = users.workspace_id AND p.kind = 'project'
      ${archived === 'live' ? sql`AND p.archived_at IS NULL` : sql``}
  )`
}

async function stopBotsWithArchivedDestinations(
  db: Kysely<DB>,
  run: InventoryRun,
) {
  const allArchived = sql<boolean>`${botRoleProjectSql('any')} AND NOT ${botRoleProjectSql('live')}`
  const bots = await activeBots(db).where(allArchived).execute()
  for (const bot of bots) {
    await stopAndTell(db, run, bot, 'destinations-archived', allArchived)
  }
}

async function stopUnusedBots(db: Kysely<DB>, run: InventoryRun) {
  const stopBefore = daysBefore(run.now, BOT_UNUSED_STOP_DAYS)
  const unusedSinceNotice = sql<boolean>`EXISTS (
    SELECT 1 FROM bot_inventory inventory
    WHERE inventory.bot_user_id = users.id
      AND inventory.unused_notice_at <= ${stopBefore}
      AND ${lastUsedSql} < inventory.unused_notice_at
  )`
  const bots = await activeBots(db).where(unusedSinceNotice).execute()
  for (const bot of bots) {
    await stopAndTell(db, run, bot, 'unused', unusedSinceNotice)
  }
}

async function stopAndTell(
  db: Kysely<DB>,
  run: InventoryRun,
  bot: Bot,
  reason: BotStopReason,
  stillApplies: ReturnType<typeof sql<boolean>>,
) {
  const stopped = await stopBot(db, {
    workspaceId: bot.workspaceId,
    actorUserId: null,
    bot,
    reason,
    when: sql<boolean>`EXISTS (SELECT 1 FROM users WHERE users.id = ${bot.id} AND ${stillApplies})`,
  })
  if (!stopped) return
  await tellAdmins(db, run, bot.workspaceId, stoppedEmail(run, bot, reason))
}

async function noticeUnusedBots(db: Kysely<DB>, run: InventoryRun) {
  const noticeBefore = daysBefore(run.now, BOT_UNUSED_NOTICE_DAYS)
  const bots = await activeBots(db)
    .where(lastUsedSql, '<=', noticeBefore)
    .where((eb) =>
      eb.or([
        eb('inventory.unused_notice_at', 'is', null),
        eb('inventory.unused_notice_at', '<', lastUsedSql),
      ]),
    )
    .execute()
  const noticeAt = run.now.toISOString()
  for (const bot of bots) {
    await noticeOnce(db, run, bot, {
      column: 'unused_notice_at',
      previous: bot.unusedNoticeAt,
      at: noticeAt,
      email: unusedEmail(run, bot, daysAfter(noticeAt, BOT_UNUSED_STOP_DAYS)),
    })
  }
}

async function noticeBotsWhoseCreatorLeft(db: Kysely<DB>, run: InventoryRun) {
  const creator = sql`(
    SELECT a.actor_user_id FROM activities a
    WHERE a.workspace_id = users.workspace_id
      AND a.created_at >= users.created_at
      AND a.type = 'bot.create' AND a.subject_id = users.id
    ORDER BY a.created_at LIMIT 1
  )`
  const bots = await activeBots(db)
    .innerJoin('users as creator', (join) =>
      join.on(sql.ref('creator.id'), '=', creator),
    )
    .select(['creator.name as creatorName', 'creator.email as creatorEmail'])
    .where('inventory.creator_left_notice_at', 'is', null)
    .where(
      sql<boolean>`NOT EXISTS (
        SELECT 1 FROM workspace_members m
        WHERE m.workspace_id = users.workspace_id AND m.user_id = creator.id
          AND m.status = 'active'
      )`,
    )
    .execute()
  for (const bot of bots) {
    await noticeOnce(db, run, bot, {
      column: 'creator_left_notice_at',
      previous: null,
      at: run.now.toISOString(),
      email: creatorLeftEmail(run, bot, {
        name: bot.creatorName,
        email: bot.creatorEmail,
      }),
    })
  }
}

async function noticeOnce(
  db: Kysely<DB>,
  run: InventoryRun,
  bot: Bot,
  notice: {
    column: 'unused_notice_at' | 'creator_left_notice_at'
    previous: string | null
    at: string
    email: Omit<BotNoticeEmail, 'to'>
  },
) {
  const { column, previous, at } = notice
  const claim = await db
    .insertInto('bot_inventory')
    .values({ bot_user_id: bot.id, [column]: at })
    .onConflict((conflict) =>
      conflict
        .column('bot_user_id')
        .doUpdateSet({ [column]: at })
        .where(sql.ref(`bot_inventory.${column}`), 'is', previous),
    )
    .executeTakeFirst()
  if (!claim.numInsertedOrUpdatedRows) return
  const delivered = await tellAdmins(db, run, bot.workspaceId, notice.email)
  if (delivered !== 'failed') return
  await db
    .updateTable('bot_inventory')
    .set({ [column]: previous })
    .where('bot_user_id', '=', bot.id)
    .where(column, '=', at)
    .execute()
}

async function tellAdmins(
  db: Kysely<DB>,
  run: InventoryRun,
  workspaceId: string,
  email: Omit<BotNoticeEmail, 'to'>,
): Promise<'sent' | 'failed' | 'not-attempted'> {
  const send = run.sendEmail
  if (!send) return 'not-attempted'
  const admins = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('users.email')
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '=', 'active')
    .where('workspace_members.role', 'in', ['owner', 'admin'])
    .where('users.kind', '=', 'human')
    .execute()
  if (!admins.length) return 'not-attempted'
  const results = await Promise.allSettled(
    admins.map((admin) => send({ ...email, to: admin.email })),
  )
  const failed = results.filter((r) => r.status === 'rejected')
  if (failed.length)
    logErrorDiagnostic('bot.inventory.email', failed[0]!.reason)
  return failed.length === results.length ? 'failed' : 'sent'
}

function botsUrl(run: InventoryRun) {
  return new URL('/settings/bots', run.origin).toString()
}

function displayName(bot: Bot) {
  return (bot.name ?? bot.email).replace(/[\r\n]+/g, ' ')
}

function unusedEmail(run: InventoryRun, bot: Bot, stopAt: string) {
  const name = displayName(bot)
  const date = stopAt.slice(0, 10)
  return {
    subject: `使われていない bot / Unused bot: ${name}`,
    text: [
      `bot「${name}」は ${BOT_UNUSED_NOTICE_DAYS} 日間使われていません。${date} までに使われなければ、自動で停止します。`,
      `The bot “${name}” has not been used for ${BOT_UNUSED_NOTICE_DAYS} days. It will be stopped on ${date} unless it is used before then.`,
      '',
      `bot を確認: ${botsUrl(run)}`,
      `Review bots: ${botsUrl(run)}`,
    ].join('\n'),
  }
}

function stoppedEmail(run: InventoryRun, bot: Bot, reason: BotStopReason) {
  const name = displayName(bot)
  const unusedDays = BOT_UNUSED_NOTICE_DAYS + BOT_UNUSED_STOP_DAYS
  const why =
    reason === 'unused'
      ? [
          `${unusedDays} 日間使われなかったためです。`,
          `it was not used for ${unusedDays} days`,
        ]
      : [
          '入っているプロジェクトがすべてアーカイブされたためです。',
          'every project it belongs to is archived',
        ]
  return {
    subject: `bot を停止しました / Bot stopped: ${name}`,
    text: [
      `bot「${name}」を停止しました。${why[0]}`,
      `The bot “${name}” was stopped because ${why[1]}.`,
      '',
      `必要なら、新しい bot を作成してください: ${botsUrl(run)}`,
      `If you still need it, create a new bot: ${botsUrl(run)}`,
    ].join('\n'),
  }
}

function creatorLeftEmail(
  run: InventoryRun,
  bot: Bot,
  creator: { name: string | null; email: string },
) {
  const name = displayName(bot)
  const who = creator.name?.trim()
    ? `${creator.name.trim()} (${creator.email})`
    : creator.email
  return {
    subject: `作成者が離れた bot / Bot creator left: ${name}`,
    text: [
      `bot「${name}」を作成した ${who} がワークスペースを離れました。この bot が今も必要か確認してください。`,
      `${who}, who created the bot “${name}”, has left the workspace. Check whether the bot is still needed.`,
      '',
      `bot を確認: ${botsUrl(run)}`,
      `Review bots: ${botsUrl(run)}`,
    ].join('\n'),
  }
}
