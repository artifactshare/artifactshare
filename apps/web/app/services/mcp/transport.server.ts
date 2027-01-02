import {
  verifyOAuthJwt,
  verifyOAuthBinding,
} from '~/services/auth/oauth-verification.server'
import { env } from 'cloudflare:workers'
import { methodNotAllowed } from '~/lib/api-errors'
import { runWithAuditSource } from '~/lib/audit-source.server'
import { isProduction } from '~/lib/hosts'
import { mcpResourceUrl } from '~/lib/mcp-metadata'
import { getLocalJwks } from '~/services/auth/auth.server'
import { withDb } from '~/services/db.server'
import { mcpSkillsFlags, type McpIdentity } from './identity.server'
import { serveMcpRequest } from './server.server'

const REQUIRED_PRODUCT_SCOPE = 'artifactshare:access'

function runMcp(
  request: Request,
  identity: McpIdentity,
  executionContext: ExecutionContext,
  token?: {
    claim: unknown
    sessionId: unknown
    issuedAt: unknown
    resource: string
  },
): Promise<Response> {
  return withDb(async (db) => {
    let readOnly = false
    if (token) {
      try {
        const binding = await verifyOAuthBinding(db, {
          userId: identity.userId,
          clientId: identity.clientId,
          claim: token.claim,
          sessionId: token.sessionId,
          issuedAt: token.issuedAt,
        })
        if (!binding) return unauthorized(token.resource)
        readOnly = binding.readOnly
      } catch {
        return serviceUnavailable()
      }
    }
    const requestContext = {
      identity,
      readOnly,
      ...(await mcpSkillsFlags(db, identity.userId)),
      db,
      executionContext,
      baseUrl: env.BETTER_AUTH_URL,
      rateLimiters: {
        perUser: env.MCP_RATELIMIT_USER,
        perWorkspace: env.MCP_RATELIMIT_WORKSPACE,
      },
    }
    return await runWithAuditSource(
      {
        via: 'mcp',
        actorUserId: identity.userId,
        client: {
          type: identity.mode === 'dev' ? 'development' : 'oauth_client',
          id: identity.clientId,
        },
      },
      () => serveMcpRequest(request, requestContext),
    )
  })
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (!header) return null
  const [scheme, ...rest] = header.split(' ')
  if (scheme?.toLowerCase() !== 'bearer') return null
  const token = rest.join(' ').trim()
  return token.length > 0 ? token : null
}

function protectedResourceMetadataUrl(resource: string): string {
  const url = new URL(resource)
  const path = url.pathname.endsWith('/')
    ? url.pathname.slice(0, -1)
    : url.pathname
  return `${url.origin}/.well-known/oauth-protected-resource${path}`
}

function unauthorized(resource: string): Response {
  return new Response('Unauthorized', {
    status: 401,
    headers: {
      'WWW-Authenticate': `Bearer resource_metadata="${protectedResourceMetadataUrl(resource)}"`,
    },
  })
}

function serviceUnavailable(): Response {
  return new Response('Service unavailable', { status: 503 })
}

function insufficientScope(resource: string): Response {
  return new Response('Forbidden', {
    status: 403,
    headers: {
      'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${REQUIRED_PRODUCT_SCOPE}", resource_metadata="${protectedResourceMetadataUrl(resource)}"`,
    },
  })
}

export async function handleMcpRequest(
  request: Request,
  executionContext: ExecutionContext,
): Promise<Response> {
  if (request.method !== 'POST')
    return methodNotAllowed({ headers: { Allow: 'POST' } })

  const baseUrl = env.BETTER_AUTH_URL
  const resource = mcpResourceUrl(baseUrl)

  if (!isProduction(env) && env.MCP_DEV_TOKEN) {
    const presented = bearerToken(request)
    if (presented && presented === env.MCP_DEV_TOKEN) {
      return runMcp(
        request,
        {
          userId: 'dev-user',
          clientId: null,
          scopes: ['openid', REQUIRED_PRODUCT_SCOPE],
          mode: 'dev',
        },
        executionContext,
      )
    }
  }

  const token = bearerToken(request)
  if (!token) return unauthorized(resource)

  const verified = await verifyOAuthJwt(token, baseUrl, getLocalJwks)
  if (verified.kind === 'scope') return insufficientScope(resource)
  if (verified.kind === 'unavailable') return serviceUnavailable()
  if (verified.kind !== 'verified') return unauthorized(resource)
  return runMcp(request, verified.identity, executionContext, {
    claim: verified.claim,
    resource,
    sessionId: verified.sessionId,
    issuedAt: verified.issuedAt,
  })
}
