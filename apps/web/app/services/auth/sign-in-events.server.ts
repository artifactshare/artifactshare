import type { GenericEndpointContext } from '@better-auth/core'
import { isAPIError } from 'better-auth/api'
import { type Insertable, type Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { waitUntil } from 'cloudflare:workers'
import { nowIso } from '~/lib/datetime'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { recordSignInAudit } from '~/services/audit/access-log.server'
import type { DB } from '~/types/db'

const SIGN_IN_EVENT_RETENTION_DAYS = 400
const SIGN_OUT_PATHS = new Set([
  '/sign-out',
  '/oauth2/end-session',
  '/oauth2/end-session/confirm',
])

type AfterHookContext = GenericEndpointContext & {
  context: { returned?: unknown }
}
type SignInMethod = 'google' | 'microsoft' | 'email'

export async function recordSignInAttempt(
  db: Kysely<DB>,
  ctx: AfterHookContext,
): Promise<void> {
  const method = attemptedMethod(ctx)
  if (!method) return
  const signedIn = ctx.context.newSession
  await insertEvent(db, ctx, async () =>
    signedIn
      ? { kind: 'sign_in', method, user_id: signedIn.user.id }
      : {
          kind: 'sign_in_failed',
          method,
          user_id: await findUserIdByEmail(db, ctx.body?.email),
          reason: failureReason(ctx.context.returned),
        },
  )
}

export async function recordSignOut(
  db: Kysely<DB>,
  userId: string,
  ctx: GenericEndpointContext | null,
): Promise<void> {
  if (!ctx?.path || !SIGN_OUT_PATHS.has(ctx.path)) return
  await insertEvent(db, ctx, () =>
    Promise.resolve({ kind: 'sign_out', user_id: userId }),
  )
}

export async function cleanupExpiredSignInEvents(
  db: Kysely<DB>,
  now: Date,
): Promise<void> {
  const cutoff = new Date(
    now.getTime() - SIGN_IN_EVENT_RETENTION_DAYS * 86_400_000,
  ).toISOString()
  await db
    .deleteFrom('sign_in_events')
    .where('created_at', '<=', cutoff)
    .execute()
}

function attemptedMethod(ctx: GenericEndpointContext): SignInMethod | null {
  switch (ctx.path) {
    case '/sign-in/email-otp':
      return 'email'
    case '/callback/:id':
      return ctx.method === 'GET' ? oauthMethod(ctx.params?.id) : null
    case '/sign-in/social':
      return ctx.body?.idToken ? oauthMethod(ctx.body.provider) : null
    default:
      return null
  }
}

function oauthMethod(provider: unknown): SignInMethod | null {
  return provider === 'google' || provider === 'microsoft' ? provider : null
}

function failureReason(returned: unknown): string {
  if (!isAPIError(returned)) return 'unknown'
  const location = new Headers(returned.headers).get('location')
  const reason = location
    ? new URL(location, 'https://redirect.invalid').searchParams.get('error')
    : returned.body?.code
  return reason && /^[\w-]{1,64}$/.test(reason) ? reason : 'unknown'
}

async function findUserIdByEmail(
  db: Kysely<DB>,
  email: unknown,
): Promise<string | null> {
  if (typeof email !== 'string') return null
  const user = await db
    .selectFrom('users')
    .select('id')
    .where(sql<boolean>`lower(email) = ${email.toLowerCase()}`)
    .executeTakeFirst()
  return user?.id ?? null
}

async function insertEvent(
  db: Kysely<DB>,
  ctx: GenericEndpointContext,
  event: () => Promise<
    Omit<Insertable<DB['sign_in_events']>, 'id' | 'ip_address' | 'created_at'>
  >,
): Promise<void> {
  try {
    const values = await event()
    const at = nowIso()
    await db
      .insertInto('sign_in_events')
      .values({
        ...values,
        id: nanoid(),
        ip_address: ctx.headers?.get('cf-connecting-ip') ?? null,
        created_at: at,
      })
      .execute()
    if (values.user_id)
      waitUntil(
        recordSignInAudit(db, {
          kind: values.kind,
          userId: values.user_id,
          method: values.method ?? null,
          reason: values.reason ?? null,
          at,
        }),
      )
  } catch (error) {
    logErrorDiagnostic('sign_in_event_insert_failed', error)
  }
}
