import {
  API_V1_PATH,
  operations,
  type ErrorCode,
  type Operation,
  type OperationId,
} from '@artifactshare/contract/v1'
import { env } from 'cloudflare:workers'
import { apiV1Error } from '~/lib/api-v1-error'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { getLocalJwks } from '~/services/auth/auth.server'
import { withDb } from '~/services/db.server'
import {
  RATE_LIMIT_WINDOW_SECONDS,
  retryDetails,
  takeRateLimit,
} from '~/services/rate-limit.server'
import { identifyCaller } from './caller.server'
import { handlers, type HandlerInput } from './handlers.server'

type Answer = { response: Response; code?: ErrorCode; appId?: string }

const routes = (Object.keys(operations) as OperationId[]).map((id) => {
  const operation: Operation = operations[id]
  return { id, operation, segments: operation.path.split('/') }
})

function decoded(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

function pathParams(pattern: string[], path: string[]) {
  if (pattern.length !== path.length) return null
  const params: Record<string, string | null> = {}
  for (const [index, expected] of pattern.entries()) {
    const name = /^\{(\w+)\}$/.exec(expected)?.[1]
    if (name) params[name] = decoded(path[index]!)
    else if (expected !== path[index]) return null
  }
  return params
}

function findRoute(method: string, pathname: string) {
  const path = pathname.slice(API_V1_PATH.length).split('/')
  const matches = routes.flatMap((route) => {
    const params = pathParams(route.segments, path)
    return params ? [{ ...route, params }] : []
  })
  return {
    route: matches.find(({ operation }) => operation.method === method),
    allowed: matches.map(({ operation }) => operation.method),
  }
}

export async function handleApiV1(request: Request): Promise<Response> {
  const startedAt = Date.now()
  const requestId = crypto.randomUUID()
  const { route, allowed } = findRoute(
    request.method,
    new URL(request.url).pathname,
  )
  const answer = await (
    route
      ? answerOperation(request, requestId, route)
      : Promise.resolve(unknownRoute(requestId, allowed))
  ).catch((error: unknown): Answer => {
    logErrorDiagnostic('api_v1_failed', error, { requestId })
    return refuse('service-error', requestId)
  })
  console.log('artifactshare_api_v1_request', {
    operation: route?.id ?? null,
    app: answer.appId ?? null,
    status: answer.response.status,
    code: answer.code ?? null,
    durationMs: Date.now() - startedAt,
    requestId,
  })
  return answer.response
}

function refuse(
  code: ErrorCode,
  requestId: string,
  options?: Parameters<typeof apiV1Error>[2],
): Answer {
  return { code, response: apiV1Error(code, requestId, options) }
}

function unknownRoute(requestId: string, allowed: string[]): Answer {
  return allowed.length === 0
    ? refuse('unknown-operation', requestId)
    : refuse('method-not-allowed', requestId, {
        headers: { Allow: allowed.join(', ') },
      })
}

function rateLimited(requestId: string): Answer {
  return refuse('rate-limited', requestId, {
    details: retryDetails(),
    headers: { 'Retry-After': String(RATE_LIMIT_WINDOW_SECONDS) },
  })
}

async function refuseUnidentified(
  request: Request,
  requestId: string,
): Promise<Answer> {
  const ip = request.headers.get('cf-connecting-ip')
  const taken =
    ip &&
    (await takeRateLimit('api-v1-refused-ip', env.API_V1_REFUSED_RATELIMIT, ip))
  return taken === 'limited'
    ? rateLimited(requestId)
    : refuse('unauthenticated', requestId, {
        headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
      })
}

async function readBody(
  request: Request,
  { schema, maxBytes }: NonNullable<Operation['body']>,
): Promise<
  { ok: unknown } | { refused: ErrorCode; details?: Record<string, unknown> }
> {
  const tooLarge = {
    refused: 'file-too-large',
    details: { max_bytes: maxBytes },
  } as const
  if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge
  const sent = await request.blob()
  if (sent.size > maxBytes) return tooLarge
  const body = schema.safeParse(
    await new Response(sent).json().catch(() => undefined),
  )
  if (body.success) return { ok: body.data }
  return {
    refused: 'invalid-request',
    details: {
      issues: body.error.issues.slice(0, 10).map(({ path, message }) => ({
        path: path.join('.'),
        message,
      })),
    },
  }
}

function runOperation<Id extends OperationId>(
  id: Id,
  input: Omit<HandlerInput<Id>, 'params' | 'body'>,
  params: unknown,
  body: unknown,
) {
  return handlers[id]({ ...input, params, body } as HandlerInput<Id>)
}

function answerOperation(
  request: Request,
  requestId: string,
  route: NonNullable<ReturnType<typeof findRoute>['route']>,
): Promise<Answer> {
  return withDb(async (db) => {
    const { id, operation } = route
    const caller = await identifyCaller(
      db,
      request,
      env.BETTER_AUTH_URL,
      getLocalJwks,
    )
    if (caller === 'service-unavailable')
      return refuse('service-unavailable', requestId, {
        headers: { 'Retry-After': '5' },
      })
    if (caller === 'unauthenticated')
      return refuseUnidentified(request, requestId)
    const { appId, scopes, user } = caller
    const taken = await takeRateLimit(
      'api-v1-app',
      env.API_V1_RATELIMIT,
      `${appId}:${user.id}`,
      operation.points,
    )
    if (taken === 'limited') return { ...rateLimited(requestId), appId }
    const granted =
      operation.scope === 'any' ? scopes.size > 0 : scopes.has(operation.scope)
    if (!granted)
      return {
        ...refuse('insufficient-scope', requestId, {
          details: { scope: operation.scope },
        }),
        appId,
      }
    const params = operation.params.safeParse(route.params)
    if (!params.success) return { ...refuse('not-found', requestId), appId }
    const body = operation.body
      ? await readBody(request, operation.body)
      : { ok: undefined }
    const result =
      'refused' in body
        ? body
        : await runOperation(id, { db, caller }, params.data, body.ok)
    if ('refused' in result)
      return {
        ...refuse(result.refused, requestId, { details: result.details }),
        appId,
      }
    return {
      appId,
      response: Response.json(operation.response.parse(result.ok), {
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Request-Id': requestId,
        },
      }),
    }
  })
}
