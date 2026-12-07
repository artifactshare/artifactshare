import { sql, type Kysely } from 'kysely'
import {
  BOT_OWNER_LEFT_STOP_DAYS,
  BOT_UNUSED_NOTICE_DAYS,
  BOT_UNUSED_STOP_DAYS,
  daysAfter,
  daysBefore,
} from '~/lib/bot-inventory'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { lowerEmail } from '~/lib/grant-emails.server'
import type { DB } from '~/types/db'
import { botOwnerActiveSql } from './bot-owners.server'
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
  await stopBotsNobodyTookOver(db, run)
  await rearmOwnerNotice(db)
  await noticeUnusedBots(db, run)
  await noticeBotsWithoutActiveOwner(db, run)
}

const noActiveOwnerSql = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM bot_owners owned
  WHERE owned.bot_user_id = users.id
    AND owned.owner_user_id IS NOT NULL
    AND ${botOwnerActiveSql(sql.ref('owned.owner_user_id'), sql.ref('users.workspace_id'))}
)`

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
      claim: () => claimUnusedNotice(db, bot.id, bot.unusedNoticeAt, noticeAt),
      rollback: () =>
        db
          .updateTable('bot_inventory')
          .set({ unused_notice_at: bot.unusedNoticeAt })
          .where('bot_user_id', '=', bot.id)
          .where('unused_notice_at', '=', noticeAt)
          .execute()
          .then(() => undefined),
      email: unusedEmail(run, bot, daysAfter(noticeAt, BOT_UNUSED_STOP_DAYS)),
    })
  }
}

async function stopBotsNobodyTookOver(db: Kysely<DB>, run: InventoryRun) {
  const stopBefore = daysBefore(run.now, BOT_OWNER_LEFT_STOP_DAYS)
  const unclaimedSinceNotice = sql<boolean>`${noActiveOwnerSql} AND EXISTS (
    SELECT 1 FROM bot_owners owned
    WHERE owned.bot_user_id = users.id AND owned.owner_left_notice_at <= ${stopBefore}
  )`
  const bots = await activeBots(db).where(unclaimedSinceNotice).execute()
  for (const bot of bots) {
    await stopAndTell(db, run, bot, 'owner-left', unclaimedSinceNotice)
  }
}

function rearmOwnerNotice(db: Kysely<DB>) {
  return db
    .updateTable('bot_owners')
    .set({ owner_left_notice_at: null })
    .where('owner_left_notice_at', 'is not', null)
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('users')
          .select('users.id')
          .whereRef('users.id', '=', 'bot_owners.bot_user_id')
          .where(({ not }) => not(noActiveOwnerSql)),
      ),
    )
    .execute()
}

async function noticeBotsWithoutActiveOwner(db: Kysely<DB>, run: InventoryRun) {
  const bots = await activeBots(db)
    .leftJoin('bot_owners as owned', 'owned.bot_user_id', 'users.id')
    .leftJoin('users as owner', 'owner.id', 'owned.owner_user_id')
    .select(['owner.name as ownerName', 'owner.email as ownerEmail'])
    .where(noActiveOwnerSql)
    .where(({ eb, or }) =>
      or([
        eb('owned.owner_left_notice_at', 'is', null),
        eb('owned.bot_user_id', 'is', null),
      ]),
    )
    .execute()
  const at = run.now.toISOString()
  for (const bot of bots) {
    await noticeOnce(db, run, bot, {
      claim: () => claimOwnerLeftNotice(db, bot.id, at),
      rollback: () => releaseOwnerLeftNotice(db, bot.id, at),
      email: ownerLeftEmail(run, bot, {
        name: bot.ownerName,
        email: bot.ownerEmail,
        stopAt: daysAfter(at, BOT_OWNER_LEFT_STOP_DAYS),
      }),
    })
  }
}

async function claimOwnerLeftNotice(db: Kysely<DB>, botId: string, at: string) {
  const claim = await db
    .insertInto('bot_owners')
    .values({ bot_user_id: botId, owner_left_notice_at: at })
    .onConflict((conflict) =>
      conflict
        .column('bot_user_id')
        .doUpdateSet({ owner_left_notice_at: at })
        .where('bot_owners.owner_left_notice_at', 'is', null),
    )
    .executeTakeFirst()
  return Boolean(claim.numInsertedOrUpdatedRows)
}

async function releaseOwnerLeftNotice(
  db: Kysely<DB>,
  botId: string,
  at: string,
) {
  await db
    .updateTable('bot_owners')
    .set({ owner_left_notice_at: null })
    .where('bot_user_id', '=', botId)
    .where('owner_left_notice_at', '=', at)
    .execute()
}

async function claimUnusedNotice(
  db: Kysely<DB>,
  botId: string,
  previous: string | null,
  at: string,
) {
  const claim = await db
    .insertInto('bot_inventory')
    .values({ bot_user_id: botId, unused_notice_at: at })
    .onConflict((conflict) =>
      conflict
        .column('bot_user_id')
        .doUpdateSet({ unused_notice_at: at })
        .where('bot_inventory.unused_notice_at', 'is', previous),
    )
    .executeTakeFirst()
  return Boolean(claim.numInsertedOrUpdatedRows)
}

async function noticeOnce(
  db: Kysely<DB>,
  run: InventoryRun,
  bot: Bot,
  notice: {
    claim: () => Promise<boolean>
    rollback: () => Promise<void>
    email: Omit<BotNoticeEmail, 'to'>
  },
) {
  if (!(await notice.claim())) return
  const delivered = await tellAdmins(db, run, bot.workspaceId, notice.email)
  if (delivered !== 'failed') return
  await notice.rollback()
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
      : reason === 'owner-left'
        ? [
            `責任者がワークスペースを離れてから ${BOT_OWNER_LEFT_STOP_DAYS} 日のあいだ、引き継ぐ人がいなかったためです。`,
            `nobody took it over in the ${BOT_OWNER_LEFT_STOP_DAYS} days after its owner left the workspace`,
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

function ownerLeftEmail(
  run: InventoryRun,
  bot: Bot,
  former: { name: string | null; email: string | null; stopAt: string },
) {
  const name = displayName(bot)
  const date = former.stopAt.slice(0, 10)
  const who = former.email
    ? former.name?.trim()
      ? `${former.name.trim()} (${former.email})`
      : former.email
    : null
  return {
    subject: `責任者がいない bot / Bot without an owner: ${name}`,
    text: [
      who
        ? `bot「${name}」の責任者だった ${who} がワークスペースを離れました。${date} までに責任者を引き継がなければ、自動で停止します。`
        : `bot「${name}」には責任者がいません。${date} までに責任者を決めなければ、自動で停止します。`,
      who
        ? `${who}, who was responsible for the bot “${name}”, has left the workspace. It will be stopped on ${date} unless someone takes it over.`
        : `The bot “${name}” has nobody responsible for it. It will be stopped on ${date} unless someone takes it over.`,
      '',
      `責任者を変更: ${botsUrl(run)}`,
      `Change the owner: ${botsUrl(run)}`,
    ].join('\n'),
  }
}
