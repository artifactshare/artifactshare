import { API_V1_PATH } from '@artifactshare/contract/v1'
import type { GenericEndpointContext } from '@better-auth/core'
import { sql, type Kysely } from 'kysely'
import { encodeBase64Url } from '~/lib/base64url'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { INSTALLED_APPS, type InstalledApp } from '~/lib/installed-apps'
import { oauthAuthorizePath } from '~/lib/mcp-metadata'
import type { DB } from '~/types/db'

const ACCESS_TOKEN_SECONDS = 15 * 60
const NAME_MAX_LENGTH = 100

export const apiV1Resource = (baseUrl: string) =>
  new URL(API_V1_PATH, baseUrl).href

function installedApp(clientId: unknown): InstalledApp | undefined {
  return typeof clientId === 'string' && Object.hasOwn(INSTALLED_APPS, clientId)
    ? INSTALLED_APPS[clientId]
    : undefined
}

export async function prepareAppSignIn(
  db: Kysely<DB>,
  request: Request,
  baseUrl: string,
): Promise<Request> {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.pathname !== oauthAuthorizePath)
    return request
  const clientId = url.searchParams.get('client_id')
  const app = installedApp(clientId)
  if (!clientId || !app) return request
  const resource = apiV1Resource(baseUrl)
  await registerApp(db, clientId, app, resource)
  const asksConsent = url.searchParams.get('prompt')?.includes('consent')
  const asksResource = url.searchParams.has('resource')
  if (asksConsent && asksResource) return request
  if (!asksConsent) url.searchParams.set('prompt', 'consent')
  if (!asksResource) url.searchParams.set('resource', resource)
  return new Request(url, request)
}

async function registerApp(
  db: Kysely<DB>,
  clientId: string,
  app: InstalledApp,
  resource: string,
) {
  const now = nowIso()
  const client = {
    name: app.name,
    scopes: JSON.stringify(['offline_access', ...app.scopes]),
    redirectUris: JSON.stringify(['http://127.0.0.1/callback']),
    public: 1,
    applicationType: 'native',
    requirePKCE: 1,
    tokenEndpointAuthMethod: 'none',
    grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
    responseTypes: JSON.stringify(['code']),
    updatedAt: now,
  }
  await runD1Batch(
    db,
    db
      .insertInto('oauthResource')
      .values({
        id: 'api-v1',
        identifier: resource,
        name: 'Artifact Share API',
        accessTokenTtl: ACCESS_TOKEN_SECONDS,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict((conflict) => conflict.doNothing()),
    db
      .insertInto('oauthClient')
      .values({ id: clientId, clientId, createdAt: now, ...client })
      .onConflict((conflict) =>
        conflict.column('clientId').doUpdateSet(client),
      ),
    db
      .insertInto('oauthClientResource')
      .values({
        id: `${clientId}:api-v1`,
        clientId,
        resourceId: resource,
        createdAt: now,
      })
      .onConflict((conflict) => conflict.doNothing()),
  )
}

export async function recordAppInstallation(
  db: Kysely<DB>,
  ctx: GenericEndpointContext,
): Promise<void> {
  if (ctx.path !== '/oauth2/token') return
  const { client_id: clientId, code, device_name: deviceName } = ctx.body ?? {}
  const name = installationName(deviceName)
  if (!installedApp(clientId) || typeof code !== 'string' || !name) return
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(code),
    )
    await db
      .insertInto('app_installations')
      .columns(['id', 'user_id', 'client_id', 'name', 'created_at'])
      .expression((eb) =>
        eb
          .selectFrom('oauthRefreshToken')
          .select([
            sql<string>`authorizationCodeId`.as('id'),
            'userId',
            'clientId',
            sql<string>`${name}`.as('name'),
            sql<string>`${nowIso()}`.as('created_at'),
          ])
          .where('authorizationCodeId', '=', encodeBase64Url(digest))
          .where('clientId', '=', clientId)
          .limit(1),
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  } catch (error) {
    logErrorDiagnostic('app_installation_not_recorded', error)
  }
}

function installationName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value
    .replaceAll(/\p{C}+/gu, '')
    .trim()
    .slice(0, NAME_MAX_LENGTH)
  return name || null
}
