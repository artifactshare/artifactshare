import { sql, type Kysely } from 'kysely'
import {
  API_TOKEN_NOTICE_PERIOD_DAYS,
  API_TOKEN_UNUSED_EXPIRY_DAYS,
  API_TOKEN_UNUSED_NOTICE_DAYS,
} from '~/lib/api-token-expiry'
import { daysAfter, daysBefore } from '~/lib/bot-inventory'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import type { DB } from '~/types/db'

const TOKENS_PER_STEP = 100

type TokenEmail = { to: string; subject: string; text: string }

type ExpiryRun = {
  now: Date
  origin: string
  sendEmail: ((message: TokenEmail) => Promise<void>) | null
}

type UnusedToken = {
  id: string
  name: string
  ownerEmail: string
  unusedNoticeAt: string | null
}

const lastUsedSql = sql<string>`coalesce(api_tokens.last_used_at, api_tokens.created_at)`

export async function expireUnusedApiTokens(
  db: Kysely<DB>,
  run: ExpiryRun,
): Promise<void> {
  await revokeTokensUnusedSinceNotice(db, run)
  await noticeUnusedTokens(db, run)
}

function liveTokens(db: Kysely<DB>) {
  return db
    .selectFrom('api_tokens')
    .innerJoin('users', 'users.id', 'api_tokens.user_id')
    .select([
      'api_tokens.id',
      'api_tokens.name',
      'users.email as ownerEmail',
      'api_tokens.unused_notice_at as unusedNoticeAt',
    ])
    .where('api_tokens.revoked_at', 'is', null)
    .orderBy('api_tokens.created_at')
    .limit(TOKENS_PER_STEP)
}

async function revokeTokensUnusedSinceNotice(db: Kysely<DB>, run: ExpiryRun) {
  const noticedBefore = daysBefore(run.now, API_TOKEN_NOTICE_PERIOD_DAYS)
  const unusedSinceNotice = sql<boolean>`api_tokens.unused_notice_at <= ${noticedBefore}
    AND ${lastUsedSql} < api_tokens.unused_notice_at`
  const tokens = await liveTokens(db).where(unusedSinceNotice).execute()
  for (const token of tokens) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one token at a time keeps the email sends sequential
    await revokeAndTell(db, run, token, unusedSinceNotice)
  }
}

async function revokeAndTell(
  db: Kysely<DB>,
  run: ExpiryRun,
  token: UnusedToken,
  stillApplies: ReturnType<typeof sql<boolean>>,
) {
  const revoked = await db
    .updateTable('api_tokens')
    .set({ revoked_at: run.now.toISOString() })
    .where('id', '=', token.id)
    .where('revoked_at', 'is', null)
    .where(stillApplies)
    .executeTakeFirst()
  if (!revoked.numUpdatedRows) return
  await deliver(run, expiredEmail(run, token))
}

async function noticeUnusedTokens(db: Kysely<DB>, run: ExpiryRun) {
  if (!run.sendEmail) return
  const unusedSince = daysBefore(run.now, API_TOKEN_UNUSED_NOTICE_DAYS)
  const tokens = await liveTokens(db)
    .where(lastUsedSql, '<=', unusedSince)
    .where((eb) =>
      eb.or([
        eb('api_tokens.unused_notice_at', 'is', null),
        eb('api_tokens.unused_notice_at', '<=', lastUsedSql),
      ]),
    )
    .execute()
  for (const token of tokens) {
    await noticeOnce(db, run, token, unusedSince)
  }
}

async function noticeOnce(
  db: Kysely<DB>,
  run: ExpiryRun,
  token: UnusedToken,
  unusedSince: string,
) {
  const noticeAt = run.now.toISOString()
  const claimed = await db
    .updateTable('api_tokens')
    .set({ unused_notice_at: noticeAt })
    .where('id', '=', token.id)
    .where('revoked_at', 'is', null)
    .where('unused_notice_at', 'is', token.unusedNoticeAt)
    .where(lastUsedSql, '<=', unusedSince)
    .executeTakeFirst()
  if (!claimed.numUpdatedRows) return
  if (await deliver(run, noticeEmail(run, token, noticeAt))) return
  await db
    .updateTable('api_tokens')
    .set({ unused_notice_at: token.unusedNoticeAt })
    .where('id', '=', token.id)
    .where('unused_notice_at', '=', noticeAt)
    .execute()
}

async function deliver(run: ExpiryRun, email: TokenEmail): Promise<boolean> {
  try {
    await run.sendEmail?.(email)
    return true
  } catch (error) {
    logErrorDiagnostic('api-token.expiry.email', error)
    return false
  }
}

function tokensUrl(run: ExpiryRun) {
  return new URL('/settings/tokens', run.origin).toString()
}

function displayName(token: UnusedToken) {
  return token.name.replace(/[\r\n]+/g, ' ')
}

function noticeEmail(
  run: ExpiryRun,
  token: UnusedToken,
  noticeAt: string,
): TokenEmail {
  const name = displayName(token)
  const date = daysAfter(noticeAt, API_TOKEN_NOTICE_PERIOD_DAYS).slice(0, 10)
  return {
    to: token.ownerEmail,
    subject: `API トークンがまもなく失効します / API token expiring: ${name}`,
    text: [
      `Artifact Share の API トークン「${name}」は ${API_TOKEN_UNUSED_NOTICE_DAYS} 日以上使われていません。${date} までに使われなければ、自動で失効します。`,
      '使い続ける場合は、その日までに一度このトークンで CLI を実行してください。使わない場合は、何もする必要はありません。',
      `API トークンを確認: ${tokensUrl(run)}`,
      '',
      `Your Artifact Share API token “${name}” has not been used for at least ${API_TOKEN_UNUSED_NOTICE_DAYS} days. It will expire on ${date} unless it is used before then.`,
      'To keep it, run the CLI with this token once before that date. If you no longer need it, you do not have to do anything.',
      `Review API tokens: ${tokensUrl(run)}`,
    ].join('\n'),
  }
}

function expiredEmail(run: ExpiryRun, token: UnusedToken): TokenEmail {
  const name = displayName(token)
  return {
    to: token.ownerEmail,
    subject: `API トークンが失効しました / API token expired: ${name}`,
    text: [
      `Artifact Share の API トークン「${name}」は、${API_TOKEN_UNUSED_EXPIRY_DAYS} 日以上使われなかったため失効しました。`,
      `必要なら、新しいトークンを発行してください: ${tokensUrl(run)}`,
      '',
      `Your Artifact Share API token “${name}” expired because it was not used for at least ${API_TOKEN_UNUSED_EXPIRY_DAYS} days.`,
      `If you still need it, issue a new token: ${tokensUrl(run)}`,
    ].join('\n'),
  }
}
