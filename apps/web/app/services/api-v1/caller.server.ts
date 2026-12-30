import { API_V1_PATH, SCOPES, type Scope } from '@artifactshare/contract/v1'
import type { Kysely } from 'kysely'
import {
  verifyAccessToken,
  verifyOAuthBinding,
} from '~/services/auth/oauth-verification.server'
import { loadMcpUser, type McpUser } from '~/services/mcp/identity.server'
import type { DB } from '~/types/db'

export type Caller = {
  appId: string
  user: McpUser
  scopes: ReadonlySet<Scope>
}

const isScope = (value: string): value is Scope => Object.hasOwn(SCOPES, value)

const apiV1Resource = (baseUrl: string) => new URL(API_V1_PATH, baseUrl).href

export async function identifyCaller(
  db: Kysely<DB>,
  request: Request,
  baseUrl: string,
  getKeys: () => Promise<unknown>,
): Promise<Caller | 'unauthenticated' | 'service-unavailable'> {
  const token = /^Bearer +(\S+)$/i.exec(
    request.headers.get('authorization') ?? '',
  )?.[1]
  if (!token) return 'unauthenticated'
  const verified = await verifyAccessToken(
    token,
    baseUrl,
    apiV1Resource(baseUrl),
    getKeys,
  )
  if (verified.kind !== 'verified')
    return verified.kind === 'unavailable'
      ? 'service-unavailable'
      : 'unauthenticated'
  const { userId, clientId, scopes, ...binding } = verified.token
  if (!(await verifyOAuthBinding(db, { userId, clientId, ...binding })))
    return 'unauthenticated'
  const user = await loadMcpUser(db, userId)
  if (!user) return 'unauthenticated'
  return { appId: clientId, user, scopes: new Set(scopes.filter(isScope)) }
}
