import {
  type AuthRouteMarker,
  workspaceCreationPolicyForAuthRoute,
  ensureWorkspace,
  resolveOAuthWorkspaceAfterAccountCreate,
} from './auth-workspace-provisioning.server'

import { runWithAuditSource } from '~/lib/audit-source.server'
import { getMicrosoftUserInfo } from './oauth-identity.server'
import { createDb } from '../db.server'
import { createSessionDb } from './auth-session-db.server'
import {
  assertBotSignInAllowedForEmail,
  assertBotSignInAllowedForUserId,
  botSignInRejectedError,
} from './bot-sign-in.server'
import { devSignInPlugin } from './dev-sign-in.server'
import { recordSignInAttempt, recordSignOut } from './sign-in-events.server'
import {
  oauthProvider,
  oauthProviderAuthServerMetadata,
} from '@better-auth/oauth-provider'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { betterAuth, type BetterAuthPlugin } from 'better-auth'
import {
  deviceAuthorization,
  emailOTP,
  jwt,
  lastLoginMethod,
} from 'better-auth/plugins'
import { env } from 'cloudflare:workers'
import { Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { PUBLIC_CACHEABLE_CORS_HEADERS } from '~/lib/agent-surface'
import { APEX_HOST } from '~/lib/hosts'
import {
  MCP_OAUTH_SCOPES,
  mcpResourceUrl,
  oauthAuthorizePath,
} from '~/lib/mcp-metadata'
import { nowIso } from '~/lib/datetime'
import { normalizeLocaleTag } from '~/lib/i18n.server'
import { associateD1Database } from '~/lib/d1-database-registry.server'
import {
  ConcurrentD1Dialect,
  d1CompatibilityPlugin,
} from '~/lib/d1-compatibility.server'
import type { SessionUser } from '~/lib/user'
import { isReservedBotEmailDomain } from '~/lib/bot-account'
import type { DB } from '~/types/db'
import {
  findUserByApiToken,
  isApiToken,
  touchApiTokenLastUsedByHash,
} from '../api-tokens.server'
import { maybeMoveUserToClaimedWorkspace } from '~/modules/membership'
import { CLI_DEVICE_SESSION_USER_AGENT } from '~/services/cli/cli-refresh-credentials.server'
import {
  ensureWorkspaceAdmin,
  ensureActiveWorkspaceMembership,
} from '~/modules/access'
import {
  clearWorkspaceCreatedIfMoved,
  insertPendingSignup,
  type SignupMethod,
} from '../signup-analytics.server'
import { warnWorkerLog } from '~/lib/worker-log-contract'
import { SCOPES as API_SCOPES } from '@artifactshare/contract/v1'
import {
  prepareAppSignIn,
  recordAppInstallation,
} from './installed-apps.server'

const GOOGLE_SIGNIN_SCOPES = ['openid', 'email', 'profile']
const BEARER_SCHEME = 'bearer '
const CLI_DEVICE_CLIENT_ID = 'artifactshare-cli'
// D1 cannot be read at module scope, so this seed always fails there and Better
// Auth runs it again when a request first needs the resource.
const STARTUP_SEED_FAILURE = 'oauth-provider: could not seed `resources`'
const BETTER_AUTH_COOKIE_CACHE_SECONDS = 5 * 60
const DAY_SECONDS = 24 * 60 * 60
const APP_REFRESH_SECONDS = 180 * DAY_SECONDS
const MCP_REFRESH_SECONDS = 30 * DAY_SECONDS
const REFRESH_RETRY_SECONDS = 2 * 60
const pendingSignupState = new WeakMap<
  object,
  {
    method: SignupMethod
    workspaceCreated: boolean
    personalWorkspaceId: string | null
  }
>()

interface SessionWorkspaceContext {
  workspaceId: string
  selfUploadEnabled: boolean
  hd: string | null
  msTenantId: string | null
  kind: 'human' | 'bot'
}

interface GoogleProfile {
  sub: string
  email: string
  email_verified?: boolean
  name?: string
  picture?: string
  locale?: string
  hd?: string
}

function logBetterAuth(
  level: 'debug' | 'info' | 'warn' | 'error',
  message: string,
  ...details: unknown[]
): void {
  if (message.startsWith(STARTUP_SEED_FAILURE)) return
  console[level](`[Better Auth]: ${message}`, ...details)
}

function buildAuth() {
  const dialect = new ConcurrentD1Dialect({ database: env.DB })
  // Share this guarded Kysely instance with better-auth. Passing only the
  // dialect would make its adapter construct a second, unguarded instance.
  const db = new Kysely<DB>({ dialect, plugins: [d1CompatibilityPlugin] })
  associateD1Database(db, env.DB)

  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: { db, type: 'sqlite' },
    logger: { log: logBetterAuth },

    // The jwt plugin's /token endpoint mints a JWT for the current browser
    // session. We only want JWTs minted through the OAuth flow, so disable it.
    disabledPaths: [
      '/token',
      '/link-social',
      '/email-otp/check-verification-otp',
    ],

    // Typed as BetterAuthPlugin[] so the plugins' zod-v4 endpoint schemas don't
    // leak into createAuth's inferred return type (TS2883, non-portable). The
    // OAuth/JWT endpoints are served through `.handler`, not typed `.api`.
    plugins: [
      jwt(),
      // OAuth 2.1 authorization server. MCP hosts self-register via dynamic
      // client registration (no pre-shared credentials), so unauthenticated
      // registration is on; public clients get PKCE enforced by default.
      oauthProvider({
        customAccessTokenClaims: async ({ user }) => {
          if (!user) return {}
          const current = await db
            .selectFrom('users')
            .select('oauth_token_version')
            .where('id', '=', user.id)
            .executeTakeFirst()
          if (!current) throw new Error('OAuth user no longer exists')
          return { oauth_token_version: current.oauth_token_version }
        },
        loginPage: '/sign-in',
        consentPage: '/consent',
        scopes: [...MCP_OAUTH_SCOPES, ...Object.keys(API_SCOPES)],
        clientRegistrationDefaultScopes: [...MCP_OAUTH_SCOPES],
        clientRegistrationAllowedScopes: [...MCP_OAUTH_SCOPES],
        advertisedMetadata: { scopes_supported: [...MCP_OAUTH_SCOPES] },
        refreshTokenExpiresIn: APP_REFRESH_SECONDS,
        refreshTokenReuseInterval: REFRESH_RETRY_SECONDS,
        rateLimit: { token: { window: 60, max: 100 } },
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: 'infer',
        // Restrict token audiences to the MCP endpoint URL: clients send it as
        // the RFC 8707 `resource`, and the JWT `aud` is verified against it at
        // /mcp. Apps can register themselves only for this resource.
        resources: [
          {
            identifier: mcpResourceUrl(env.BETTER_AUTH_URL),
            refreshTokenTtl: MCP_REFRESH_SECONDS,
          },
        ],
        enforcePerClientResources: true,
        clientRegistrationDefaultResources: [
          mcpResourceUrl(env.BETTER_AUTH_URL),
        ],
      }),
      deviceAuthorization({
        verificationUri: '/device',
        validateClient: (clientId) => clientId === CLI_DEVICE_CLIENT_ID,
        // better-auth declares `schema` as required in the plugin's option
        // validation; omitting it throws a ZodError at
        // construction. An empty object is a no-op for mergeSchema.
        schema: {},
      }),
      // A one-time code (not a magic link) so the login survives corporate
      // email link-scanners pre-fetching URLs and works when the code is read
      // on a different device than the browser.
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        sendVerificationOTP: async ({ email, otp }) => {
          await assertBotSignInAllowedForEmail(db, email)
          await sendOtpEmail(email, otp)
        },
      }),
      // The default resolver maps OAuth callbacks to the provider id
      // (google / microsoft); our email-code endpoint (/sign-in/email-otp)
      // isn't recognized, so map it to "email" ourselves.
      lastLoginMethod({
        customResolveMethod: (ctx) =>
          ctx.path === '/sign-in/email-otp' ? 'email' : null,
      }),
      ...(import.meta.env.DEV ? [devSignInPlugin(db)] : []),
    ] as BetterAuthPlugin[],

    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              scope: GOOGLE_SIGNIN_SCOPES,
              // Always show Google's account chooser so a user with more than one
              // account can pick which one to sign in / connect with. Without this,
              // Google silently reuses the browser's default account, which makes
              // switching the connected account (e.g. for the MCP connector) impossible.
              prompt: 'select_account',
              mapProfileToUser: (profile: GoogleProfile) => ({
                name: profile.name ?? profile.email,
                image: profile.picture,
                locale: normalizeLocaleTag(profile.locale),
              }),
            },
          }
        : {}),
      ...(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET
        ? {
            microsoft: {
              clientId: env.MICROSOFT_CLIENT_ID,
              clientSecret: env.MICROSOFT_CLIENT_SECRET,
              tenantId: 'organizations',
              prompt: 'select_account',
              // Custom getUserInfo skips Better Auth's built-in Graph photo fetch on
              // every login.
              disableProfilePhoto: true,
              getUserInfo: getMicrosoftUserInfo,
            },
          }
        : {}),
    },

    advanced: {
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      database: {
        generateId: () => nanoid(),
        validateSchema: false,
      },
    },

    user: {
      modelName: 'users',
      fields: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        emailVerified: 'email_verified',
      },
      additionalFields: {
        workspaceId: {
          type: 'string',
          // Not better-auth-required: it's filled for every create path by
          // databaseHooks.user.create.before and the DB column is NOT NULL, so
          // the guarantee lives there. Marking it required here additionally
          // makes the emailOTP plugin's auto-create fail — it calls
          // parseUserInput before that hook runs, so the field looks missing.
          required: false,
          input: false,
          fieldName: 'workspace_id',
        },
        locale: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'locale',
        },
      },
    },

    session: {
      modelName: 'sessions',
      fields: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        userId: 'user_id',
      },
      // Sign session payload into the cookie itself so getSession() can
      // verify without a D1 lookup. Falls back to the DB after maxAge so
      // revocations and user/workspace changes propagate within five minutes.
      cookieCache: {
        enabled: true,
        maxAge: BETTER_AUTH_COOKIE_CACHE_SECONDS,
      },
    },

    account: {
      modelName: 'accounts',
      fields: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        accountId: 'account_id',
        idToken: 'id_token',
        providerId: 'provider_id',
        userId: 'user_id',
        // better-auth INSERT に出てくる列。本仕様の方針として書き込まれる値は
        // NULL になるが、列名マッピングが無いと camelCase のまま SQL に出て
        // SQLITE_ERROR になる。
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
      },
      // Identity policy: a verified email is one person. better-auth links a
      // second provider onto an existing user when the incoming email is
      // verified AND the existing row's email is verified (link-account.ts).
      // Google is listed as trusted (its email is always verified, so this is
      // belt-and-suspenders). Microsoft is intentionally NOT trusted: that
      // keeps the verified-email gate in force, so an unverified Microsoft
      // email can't link onto someone else's account (takeover guard). A
      // verified Microsoft email (xms_edov / verified_primary_email) still
      // links — which is what we want. The only blocked case is an unverified
      // Microsoft email colliding with an existing account; that recipient is
      // steered to email-code sign-in (which always lands on the same user).
      accountLinking: {
        trustedProviders: ['google'],
        // When a second provider links, copy its profile (name, image) onto the
        // user. updateUser drops undefined fields, so Microsoft (which returns
        // image: undefined) never blanks an existing photo, while Google (which
        // has a public photo) fills it. Net: a real photo wins. email /
        // emailVerified are never touched, so identity can't be rebound.
        updateUserInfoOnLink: true,
      },
    },

    verification: {
      modelName: 'verifications',
      disableCleanup: true,
      fields: {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        expiresAt: 'expires_at',
      },
    },

    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        await recordSignInAttempt(db, ctx)
        await recordAppInstallation(db, ctx)
      }),
    },

    databaseHooks: {
      session: {
        delete: {
          after: async (session, context) => {
            await recordSignOut(db, session.userId, context)
          },
        },
        create: {
          before: async (session, context) => {
            await assertBotSignInAllowedForUserId(
              db,
              (session as { userId?: unknown }).userId,
            )
            return isCliDeviceTokenDatabaseHookContext(context)
              ? {
                  data: {
                    ...session,
                    userAgent: CLI_DEVICE_SESSION_USER_AGENT,
                  },
                }
              : undefined
          },
          after: async (session, context) => {
            if (
              context?.path !== '/sign-in/email-otp' &&
              context?.path !== '/sign-in/social' &&
              !authRouteFromDatabaseHookContext(context)
            )
              return
            const now = nowIso()
            await ensureActiveWorkspaceMembership(db, session.userId, null, now)
            const user = await db
              .selectFrom('users')
              .select(['id', 'email', 'workspace_id'])
              .where('id', '=', session.userId)
              .where('kind', '=', 'human')
              .executeTakeFirstOrThrow()
            const moved = await maybeMoveUserToClaimedWorkspace(db, {
              userId: user.id,
              email: user.email,
              currentWorkspaceId: user.workspace_id,
            })
            if (!moved) {
              await ensureWorkspaceAdmin(db, user.workspace_id, now)
            }
          },
        },
      },
      user: {
        create: {
          before: async (user, context) => {
            const u = user as typeof user & {
              email: string
              emailVerified?: boolean | null
              kind?: unknown
            }
            if (u.kind === 'bot' || isReservedBotEmailDomain(u.email)) {
              throw botSignInRejectedError()
            }
            const authRoute = authRouteFromDatabaseHookContext(context)
            const creation = workspaceCreationPolicyForAuthRoute(authRoute)
            const emailVerified = u.emailVerified === true
            const { workspaceId, created } = await ensureWorkspace(
              db,
              u.email,
              null,
              null,
              null,
              emailVerified,
              creation,
              authRoute === undefined,
            )
            const method: SignupMethod =
              authRoute === 'oauth-google'
                ? 'google'
                : authRoute === 'oauth-microsoft'
                  ? 'microsoft'
                  : 'email'
            if (context)
              pendingSignupState.set(context, {
                method,
                workspaceCreated: created,
                personalWorkspaceId: created ? workspaceId : null,
              })
            return {
              data: {
                ...u,
                email: u.email.toLowerCase(),
                workspaceId,
              },
            }
          },
          after: async (user, context) => {
            if (!user) return
            // Better Auth passes the creating endpoint context to both hooks,
            // including when the after-hook runs after the user transaction.
            const signup = context && pendingSignupState.get(context)
            if (context) pendingSignupState.delete(context)
            if (signup) {
              try {
                await insertPendingSignup(db, {
                  userId: user.id,
                  method: signup.method,
                  workspaceCreated: signup.workspaceCreated,
                  now: nowIso(),
                })
              } catch {}
            }
            const row = await db
              .selectFrom('users')
              .select('workspace_id')
              .where('id', '=', user.id)
              .executeTakeFirst()
            const workspaceId = row?.workspace_id
            if (!workspaceId) return
            const now = nowIso()
            if (signup?.personalWorkspaceId === workspaceId) {
              await ensureActiveWorkspaceMembership(
                db,
                user.id,
                workspaceId,
                now,
                {
                  personalWorkspaceOwner: true,
                },
              )
              return
            }
            await ensureActiveWorkspaceMembership(db, user.id, workspaceId, now)
            await ensureWorkspaceAdmin(db, workspaceId, now)
          },
        },
      },
      account: {
        create: {
          before: async (account) => {
            await assertBotSignInAllowedForUserId(
              db,
              (account as { userId?: unknown }).userId,
            )
            return undefined
          },
          after: async (account) => {
            if (!account) return
            if (
              account.providerId === 'google' ||
              account.providerId === 'microsoft'
            ) {
              const before = await db
                .selectFrom('users')
                .select('workspace_id')
                .where('id', '=', account.userId)
                .executeTakeFirst()
              const originalWorkspaceId = before?.workspace_id ?? null
              const finalWorkspaceId =
                await resolveOAuthWorkspaceAfterAccountCreate(db, {
                  providerId: account.providerId,
                  userId: account.userId,
                  idToken: account.idToken ?? null,
                })
              await clearWorkspaceCreatedIfMoved(db, {
                userId: account.userId,
                originalWorkspaceId,
                finalWorkspaceId,
              })
            }
            await syncMicrosoftAvatar(db, account, 'initialize-or-repair')
          },
        },
        update: {
          after: async (account) => {
            // Better Auth updates an existing OAuth account with fresh tokens
            // on repeat sign-in. Re-fetching here repairs an avatar object that
            // disappeared while users.image still points at the avatar route.
            await syncMicrosoftAvatar(db, account, 'repair')
          },
        },
      },
    },
  })
}

async function syncMicrosoftAvatar(
  db: Kysely<DB>,
  account: {
    providerId: string
    userId: string
    accessToken?: string | null
  } | null,
  mode: 'initialize-or-repair' | 'repair',
): Promise<void> {
  if (!account || account.providerId !== 'microsoft' || !account.accessToken) {
    return
  }
  try {
    const avatarKey = `avatars/${account.userId}.jpg`
    const avatarUrl = `${env.BETTER_AUTH_URL}/api/avatar/${account.userId}`
    const user = await db
      .selectFrom('users')
      .select('image')
      .where('id', '=', account.userId)
      .executeTakeFirst()
    if (mode === 'repair' && user?.image !== avatarUrl) return
    if (!user || (user.image !== null && user.image !== avatarUrl)) return
    if (user.image === avatarUrl && (await env.BUCKET.head(avatarKey))) return

    const photoResponse = await fetch(
      'https://graph.microsoft.com/v1.0/me/photos/48x48/$value',
      {
        headers: { Authorization: `Bearer ${account.accessToken}` },
        signal: AbortSignal.timeout(2500),
      },
    )
    if (!photoResponse.ok) return
    const photoBuffer = await photoResponse.arrayBuffer()
    await env.BUCKET.put(avatarKey, photoBuffer, {
      httpMetadata: { contentType: 'image/jpeg' },
    })
    await db
      .updateTable('users')
      .set({ image: avatarUrl, updated_at: nowIso() })
      .where('id', '=', account.userId)
      .where('image', 'is', null)
      .execute()
  } catch {}
}

/*
 * Built at module scope, once per isolate, so no request owns the promises of
 * its initialization and a client abort cannot leave them pending. The
 * `cloudflare:workers` env (and its D1 binding) is stable for the isolate's
 * lifetime, and better-auth resolves request context per call.
 */
const sharedAuth = buildAuth()

const AUTH_CALL_SLOW_MS = 3000
const AUTH_CALL_LIMIT_MS = 30_000
const UNANSWERED = Symbol('unanswered auth call')

async function answerWithin<T>(
  call: Promise<T>,
  ms: number,
): Promise<T | typeof UNANSWERED> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof UNANSWERED>((resolve) => {
    timer = setTimeout(() => resolve(UNANSWERED), ms)
  })
  try {
    return await Promise.race([call, timeout])
  } finally {
    clearTimeout(timer)
    call.catch(() => {})
  }
}

/** Keeps waiting for a slow call: asking D1 again would only add to its load. */
async function awaitAuthCall<T>(
  route: string,
  call: Promise<T>,
): Promise<T | typeof UNANSWERED> {
  const prompt = await answerWithin(call, AUTH_CALL_SLOW_MS)
  if (prompt !== UNANSWERED) return prompt
  warnWorkerLog('artifactshare_auth_slow', { route })
  const late = await answerWithin(call, AUTH_CALL_LIMIT_MS - AUTH_CALL_SLOW_MS)
  if (late === UNANSWERED)
    warnWorkerLog('artifactshare_auth_hang', {
      route,
      initReady: await isSettled(sharedAuth.$context),
    })
  return late
}

async function isSettled(promise: unknown): Promise<boolean> {
  return await Promise.race([promise, UNANSWERED]).then(
    (value) => value !== UNANSWERED,
    () => true,
  )
}

function authUnavailableResponse(): Response {
  return new Response('Auth temporarily unavailable', {
    status: 503,
    headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' },
  })
}

export function createAuth() {
  return sharedAuth
}

function withDefaultMcpResource(request: Request): Request {
  const url = new URL(request.url)
  if (
    request.method !== 'GET' ||
    url.pathname !== oauthAuthorizePath ||
    url.searchParams.has('resource')
  )
    return request
  url.searchParams.set('resource', mcpResourceUrl(env.BETTER_AUTH_URL))
  return new Request(url, request)
}

export function handleAuthRequest(request: Request): Promise<Response> {
  return runWithAuditSource({ via: 'web', actorUserId: null }, () =>
    answerAuthRequest(request),
  )
}

async function answerAuthRequest(request: Request): Promise<Response> {
  const prepared = await prepareAppSignIn(
    createDb(),
    request,
    env.BETTER_AUTH_URL,
  )
  const response = await awaitAuthCall(
    'auth.handler',
    sharedAuth.handler(withDefaultMcpResource(prepared)),
  )
  return response === UNANSWERED ? authUnavailableResponse() : response
}

export async function getLocalJwks(): Promise<unknown> {
  const api = sharedAuth.api as unknown as { getJwks: () => Promise<unknown> }
  const jwks = await awaitAuthCall('jwks', api.getJwks())
  if (jwks === UNANSWERED) throw new Error('auth jwks unanswered')
  return jwks
}

/**
 * Root-level `/.well-known/oauth-authorization-server` handler. The plugin
 * serves it under `/api/auth`, but MCP clients look for it at the site root.
 */
export async function oauthAuthServerMetadataHandler(
  request: Request,
): Promise<Response> {
  const typedAuth = sharedAuth as unknown as {
    api: { getOAuthServerConfig: (...args: unknown[]) => unknown }
  }
  const response = await awaitAuthCall(
    'oauth.metadata',
    oauthProviderAuthServerMetadata(typedAuth, {
      headers: PUBLIC_CACHEABLE_CORS_HEADERS,
    })(request),
  )
  return response === UNANSWERED ? authUnavailableResponse() : response
}

function tryDecodeBearerToken(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function readBearerSessionToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization')
  if (!authHeader || authHeader.slice(0, 7).toLowerCase() !== BEARER_SCHEME) {
    return null
  }
  const token = authHeader.slice(7).trim()
  if (!token) return null
  return normalizeBearerSessionToken(tryDecodeBearerToken(token))
}

function normalizeBearerSessionToken(token: string): string {
  return token.split('.')[0] ?? token
}

export type BrowserSessionContext = {
  sessionId: string
  user: SessionUser
  sessionExpiresAtMs: number | null
}

export function normalizeBrowserSessionExpiry(value: unknown): number | null {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? Math.trunc(time) : null
  }
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    return null
  }
  const time = Date.parse(value)
  return Number.isFinite(time) ? Math.trunc(time) : null
}

// quirk(better-auth): an undecodable session data cookie makes getSession throw.
async function lookUpSession(headers: Headers) {
  try {
    return await sharedAuth.api.getSession({ headers })
  } catch (error) {
    if (!headers.get('cookie')?.includes('.session_data')) throw error
    return await sharedAuth.api.getSession({
      headers,
      query: { disableCookieCache: true },
    })
  }
}

async function readSessionOrThrowUnavailable(headers: Headers) {
  if (!env.BETTER_AUTH_SECRET) return null
  const session = await awaitAuthCall(
    'getSession',
    lookUpSession(headers),
  ).catch((error: unknown) => {
    if (error instanceof APIError && error.status === 'UNAUTHORIZED')
      return null
    console.warn('artifactshare_auth_session_error', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Unexpected session lookup failure',
      ...(error instanceof APIError
        ? {
            status: error.status,
            ...(typeof error.body?.code === 'string'
              ? { code: error.body.code }
              : {}),
          }
        : {}),
    })
    return UNANSWERED
  })
  if (session === UNANSWERED) throw authUnavailableResponse()
  return session
}

async function resolveBrowserSessionContext(
  headers: Headers,
): Promise<BrowserSessionContext | null> {
  const session = await readSessionOrThrowUnavailable(headers)
  if (!session) return null
  const sessionExpiresAtMs = normalizeBrowserSessionExpiry(
    (session.session as { expiresAt?: unknown } | undefined)?.expiresAt,
  )
  const sessionUser = {
    id: session.user.id,
    email: session.user.email,
    emailVerified: session.user.emailVerified,
    name: session.user.name ?? null,
    image: session.user.image ?? null,
    locale:
      'locale' in session.user && typeof session.user.locale === 'string'
        ? session.user.locale
        : null,
  }
  let sessionDb: Kysely<DB> | undefined
  const getDb = () => (sessionDb ??= createSessionDb())
  try {
    const context = await loadWorkspaceContextByUserId(getDb(), sessionUser.id)
    if (!context) return null
    if (context.kind === 'bot') return null
    // The cookie cache can hold a stale emailVerified=false right after an
    // email-code sign-in promotes the DB row (better-auth writes the cookie from
    // the pre-update user). Re-read the fresh flag only in that case, so a
    // just-verified user gets email-grant access immediately; verified sessions
    // keep the no-DB-read fast path.
    const emailVerified = sessionUser.emailVerified
      ? true
      : await readEmailVerified(getDb(), sessionUser.id)
    const image =
      sessionUser.image ??
      (isRecentSessionTimestamp(
        (session.session as { updatedAt?: unknown } | undefined)?.updatedAt,
      )
        ? await readUserImage(getDb(), sessionUser.id)
        : null)
    return {
      sessionId: session.session.id,
      user: { ...sessionUser, ...context, emailVerified, image },
      sessionExpiresAtMs,
    }
  } finally {
    if (sessionDb) await sessionDb.destroy()
  }
}

type BearerUserRow = {
  id: string
  email: string
  email_verified: number
  name: string | null
  image: string | null
  locale: string | null
}

async function buildSessionUserFromBearerRow(
  db: Kysely<DB>,
  user: BearerUserRow,
): Promise<SessionUser | null> {
  const context = await loadWorkspaceContextByUserId(db, user.id)
  if (!context) return null
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.email_verified === 1,
    name: user.name,
    image: user.image,
    locale: user.locale,
    ...context,
  }
}

async function loadBearerSessionUser(
  token: string,
): Promise<SessionUser | null> {
  const db = createSessionDb()
  try {
    if (isApiToken(token)) {
      const apiTokenUser = await findUserByApiToken(db, token)
      if (!apiTokenUser) return null

      const sessionUser = await buildSessionUserFromBearerRow(db, apiTokenUser)
      if (!sessionUser) return null

      await touchApiTokenLastUsedByHash(db, apiTokenUser.tokenHash).catch(
        () => {},
      )

      return sessionUser
    }

    const user = await db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.user_id')
      .select([
        'users.id',
        'users.email',
        'users.email_verified',
        'users.name',
        'users.image',
        'users.locale',
      ])
      .where('sessions.token', '=', token)
      .where('sessions.expires_at', '>', nowIso())
      .executeTakeFirst()

    if (!user) return null
    return await buildSessionUserFromBearerRow(db, user)
  } finally {
    await db.destroy()
  }
}

export function getSessionUser(request: Request): Promise<SessionUser | null> {
  return getBrowserSessionContext(request).then((context) =>
    context ? context.user : null,
  )
}

export function getBrowserSessionContext(
  request: Request,
): Promise<BrowserSessionContext | null> {
  return resolveBrowserSessionContext(request.headers)
}

export function getSessionUserFromBearer(
  request: Request,
): Promise<SessionUser | null> {
  const token = readBearerSessionToken(request)
  if (!token) return Promise.resolve(null)
  return loadBearerSessionUser(token)
}

async function readEmailVerified(
  db: Kysely<DB>,
  userId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('users')
    .select('email_verified')
    .where('id', '=', userId)
    .executeTakeFirst()
  return row?.email_verified === 1
}

async function readUserImage(
  db: Kysely<DB>,
  userId: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('users')
    .select('image')
    .where('id', '=', userId)
    .executeTakeFirst()
  return row?.image ?? null
}

function isRecentSessionTimestamp(value: unknown): boolean {
  const timestamp =
    value instanceof Date
      ? value.getTime()
      : typeof value === 'string' || typeof value === 'number'
        ? Date.parse(String(value))
        : Number.NaN
  if (!Number.isFinite(timestamp)) return false
  const ageMs = Date.now() - timestamp
  return ageMs >= -60_000 && ageMs <= BETTER_AUTH_COOKIE_CACHE_SECONDS * 1000
}

async function loadWorkspaceContextByUserId(
  db: Kysely<DB>,
  userId: string,
): Promise<SessionWorkspaceContext | null> {
  const row = await db
    .selectFrom('users')
    .innerJoin('workspaces', 'workspaces.id', 'users.workspace_id')
    .select([
      'users.workspace_id',
      'users.kind',
      'workspaces.hd',
      'workspaces.ms_tenant_id',
      'workspaces.self_upload_enabled',
      sql<string | null>`(
        SELECT claims.domain
        FROM workspace_domain_claims AS claims
        WHERE (
          claims.source = 'google_hd'
          AND claims.workspace_id = workspaces.id
        ) OR (
          claims.source = 'microsoft_verified_domain'
          AND claims.domain = lower(substr(users.email, instr(users.email, '@') + 1))
          AND (
            claims.workspace_id = workspaces.id
            OR claims.provider_tenant_id = workspaces.ms_tenant_id
          )
        )
        ORDER BY CASE WHEN claims.source = 'google_hd' THEN 0 ELSE 1 END,
                 claims.domain
        LIMIT 1
      )`.as('claimed_domain'),
    ])
    .where('users.id', '=', userId)
    .executeTakeFirst()
  if (!row) return null
  return {
    workspaceId: row.workspace_id,
    selfUploadEnabled: row.self_upload_enabled === 1,
    hd: row.hd ?? row.claimed_domain ?? null,
    msTenantId: row.ms_tenant_id ?? null,
    kind: row.kind,
  }
}

export function isCliDeviceTokenDatabaseHookContext(context: unknown): boolean {
  return (
    !!context &&
    typeof context === 'object' &&
    (context as { path?: unknown }).path === '/device/token'
  )
}

function authRouteFromDatabaseHookContext(
  context: unknown,
): AuthRouteMarker | undefined {
  if (!context || typeof context !== 'object') return undefined
  const value = context as {
    path?: unknown
    params?: Record<string, unknown>
  }
  if (value.path !== '/callback/:id') return undefined
  if (value.params?.id === 'google') return 'oauth-google'
  if (value.params?.id === 'microsoft') return 'oauth-microsoft'
  return undefined
}

async function sendOtpEmail(to: string, otp: string): Promise<void> {
  // The OTP IS the login mechanism, so let a send failure throw rather than
  // swallow it. Note: better-auth invokes this via runInBackgroundOrAwait,
  // which awaits then logs-and-swallows the rejection and still returns success
  // to the client (anti-enumeration). So the throw surfaces only in the server
  // log, not on the sign-in screen; the user's recovery is the resend button.
  // Only the dev case (no EMAIL binding) returns silently.
  const email: SendEmail | undefined = env.EMAIL
  if (!email) return
  const subject = `ログインコード: ${otp} / Artifact Share sign-in code`
  const text = [
    `Artifact Share のログインコード: ${otp}`,
    'ログイン画面にこのコードを入力してください。10 分で期限切れになります。',
    '心当たりがない場合は、このメールを無視してください。',
    '',
    '---',
    '',
    `Your Artifact Share sign-in code: ${otp}`,
    'Enter this code on the sign-in screen. It expires in 10 minutes.',
    "If you didn't request this, you can ignore this email.",
  ].join('\n')
  await email.send({
    to,
    from: `noreply@${APEX_HOST}`,
    subject,
    text,
  })
}
