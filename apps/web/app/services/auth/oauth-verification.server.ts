import { verifyJwsAccessToken } from 'better-auth/oauth2'
import { mcpResourceUrl, oauthIssuer } from '~/lib/mcp-metadata'
import type { Db } from '../db.server'
import type { McpIdentity } from '../mcp/identity.server'

function scopesFromJwt(jwt: Record<string, unknown>): string[] {
  // OAuth/JWT access tokens carry scopes as a space-delimited `scope` claim.
  const scope = jwt['scope']
  return typeof scope === 'string' ? scope.split(' ').filter(Boolean) : []
}

function clientIdFromJwt(jwt: Record<string, unknown>): string | null {
  // oauth-provider sets `azp` = client.clientId on the access token; fall back
  // to `client_id` for resilience against other issuers.
  const azp = jwt['azp']
  if (typeof azp === 'string' && azp) return azp
  const clientId = jwt['client_id']
  return typeof clientId === 'string' && clientId ? clientId : null
}

type AccessToken = {
  userId: string
  clientId: string
  scopes: string[]
  claim: unknown
  sessionId: unknown
  issuedAt: unknown
}

export async function verifyAccessToken(
  token: string,
  baseUrl: string,
  audience: string,
  getKeys: () => Promise<unknown>,
): Promise<
  { kind: 'verified'; token: AccessToken } | { kind: 'invalid' | 'unavailable' }
> {
  let keyFailure = false
  try {
    const jwt = await verifyJwsAccessToken(token, {
      jwksFetch: async () => {
        try {
          return (await getKeys()) as { keys: JsonWebKey[] }
        } catch {
          keyFailure = true
          throw new Error('keys unavailable')
        }
      },
      verifyOptions: { audience, issuer: oauthIssuer(baseUrl) },
    })
    const clientId = clientIdFromJwt(jwt)
    if (!clientId) return { kind: 'invalid' }
    return {
      kind: 'verified',
      token: {
        userId: typeof jwt.sub === 'string' ? jwt.sub : '',
        clientId,
        scopes: scopesFromJwt(jwt),
        claim: jwt.oauth_token_version,
        sessionId: jwt.sid,
        issuedAt: jwt.iat,
      },
    }
  } catch {
    return { kind: keyFailure ? 'unavailable' : 'invalid' }
  }
}

export async function verifyOAuthJwt(
  token: string,
  baseUrl: string,
  getKeys: () => Promise<unknown>,
): Promise<
  | {
      kind: 'verified'
      identity: McpIdentity
      claim: unknown
      sessionId: unknown
      issuedAt: unknown
    }
  | { kind: 'invalid' | 'scope' | 'unavailable' }
> {
  const verified = await verifyAccessToken(
    token,
    baseUrl,
    mcpResourceUrl(baseUrl),
    getKeys,
  )
  if (verified.kind !== 'verified') return verified
  const { claim, sessionId, issuedAt, ...identity } = verified.token
  if (!identity.scopes.includes('artifactshare:access'))
    return { kind: 'scope' }
  return {
    kind: 'verified',
    identity: { ...identity, mode: 'oauth' },
    claim,
    sessionId,
    issuedAt,
  }
}

export async function verifyOAuthBinding(
  db: Db,
  token: {
    userId: string
    clientId: string | null
    claim: unknown
    sessionId: unknown
    issuedAt: unknown
  },
): Promise<{ readOnly: boolean } | null> {
  const { userId, clientId, sessionId, issuedAt } = token
  const claim = token.claim === undefined ? 0 : token.claim
  if (
    typeof claim !== 'number' ||
    !Number.isSafeInteger(claim) ||
    claim < 0 ||
    typeof issuedAt !== 'number' ||
    !clientId ||
    !userId.trim()
  )
    return null
  const connection = await db
    .selectFrom('users')
    .innerJoin('oauthConsent as consent', 'consent.userId', 'users.id')
    .leftJoin('mcp_read_only_connections as read_only', (join) =>
      join
        .onRef('read_only.user_id', '=', 'users.id')
        .onRef('read_only.client_id', '=', 'consent.clientId'),
    )
    .select([
      'users.oauth_token_version',
      'consent.createdAt as connected_at',
      'read_only.client_id as read_only',
    ])
    .where('users.id', '=', userId)
    .where('consent.clientId', '=', clientId)
    .executeTakeFirst()
  if (!connection || connection.oauth_token_version !== claim) return null
  const connectedAt = Math.floor(
    Date.parse(connection.connected_at ?? '') / 1000,
  )
  const issuedSinceConnected = issuedAt >= connectedAt
  if (!issuedSinceConnected) return null
  if (sessionId !== undefined && sessionId !== null) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null
    const session = await db
      .selectFrom('sessions')
      .select('user_id')
      .where('id', '=', sessionId)
      .executeTakeFirst()
    if (!session || session.user_id !== userId) return null
  }
  return { readOnly: connection.read_only !== null }
}

/** Same default key algorithm and 30-day expiry grace as pinned Better Auth;
 * SELECT public columns only, never invoke getJwks (which can create keys). */
export async function readOnlyOAuthKeys(db: Db) {
  const keys = await db
    .selectFrom('jwks')
    .select(['id', 'publicKey', 'alg', 'crv', 'expiresAt'])
    .execute()
  const live = keys.filter(
    (key) =>
      !key.expiresAt || Date.parse(key.expiresAt) + 30 * 86400000 > Date.now(),
  )
  if (!live.length) throw new Error('keys unavailable')
  return {
    keys: live.map((key) => ({
      alg: key.alg ?? 'EdDSA',
      crv: key.crv ?? undefined,
      ...JSON.parse(key.publicKey),
      kid: key.id,
    })),
  }
}
