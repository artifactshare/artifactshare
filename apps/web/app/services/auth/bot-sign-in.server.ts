import { APIError } from 'better-auth/api'
import { sql, type Kysely } from 'kysely'
import { isReservedBotEmailDomain } from '~/lib/bot-account'
import type { DB } from '~/types/db'

export function botSignInRejectedError(): APIError {
  return new APIError('FORBIDDEN', {
    message: 'Bot accounts cannot sign in.',
    code: 'bot-sign-in-rejected',
  })
}

export async function assertBotSignInAllowedForEmail(
  db: Kysely<DB>,
  email: string,
): Promise<void> {
  if (isReservedBotEmailDomain(email)) throw botSignInRejectedError()
  const row = await db
    .selectFrom('users')
    .select('kind')
    .where(sql<boolean>`lower(email) = ${email.toLowerCase()}`)
    .executeTakeFirst()
  if (row?.kind === 'bot') throw botSignInRejectedError()
}

export async function assertBotSignInAllowedForUserId(
  db: Kysely<DB>,
  userId: unknown,
): Promise<void> {
  if (typeof userId !== 'string' || !userId) return
  const row = await db
    .selectFrom('users')
    .select('kind')
    .where('id', '=', userId)
    .executeTakeFirst()
  if (row?.kind === 'bot') throw botSignInRejectedError()
}
