import type { ApiErrorCode } from '@artifactshare/contract'
import { SearchDailyLimitError } from './search-quota.server'
import { SearchCapacityError } from '../search-index/query'
import type { MiddlewareFunction } from 'react-router'

export type SearchFailure =
  | {
      kind: 'search-failure'
      reason: 'daily-limit'
      error: SearchDailyLimitError['error']
      retryAfterSeconds: number
    }
  | { kind: 'search-failure'; reason: 'capacity' }

export function searchFailure(error: unknown): SearchFailure | undefined {
  if (error instanceof SearchDailyLimitError)
    return {
      kind: 'search-failure',
      reason: 'daily-limit',
      error: error.error,
      retryAfterSeconds: error.retry_after_seconds,
    }
  if (error instanceof SearchCapacityError)
    return { kind: 'search-failure', reason: 'capacity' }
}

export function isSearchFailure<T>(
  value: T | SearchFailure,
): value is SearchFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'search-failure'
  )
}

export function searchFailureResponse(
  failure: SearchFailure,
  options: { actor?: string; serverTiming?: string } = {},
): Response {
  const headers: Record<string, string> = {
    'Cache-Control': 'private, no-store',
    ...(options.serverTiming ? { 'Server-Timing': options.serverTiming } : {}),
  }
  const actor = options.actor ? { actor: options.actor } : {}
  if (failure.reason === 'daily-limit')
    return Response.json(
      { error: failure.error, ...actor },
      {
        status: 429,
        headers: {
          ...headers,
          'Retry-After': String(failure.retryAfterSeconds),
        },
      },
    )
  return Response.json(
    {
      error: { code: 'search_capacity_exceeded' satisfies ApiErrorCode },
      ...actor,
    },
    { status: 503, headers },
  )
}

export const searchNoStoreMiddleware: MiddlewareFunction<Response> = async (
  _args,
  next,
) => {
  try {
    const response = await next()
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    const failure = searchFailure(error)
    if (failure) return searchFailureResponse(failure)
    if (error instanceof Response)
      error.headers.set('Cache-Control', 'private, no-store')
    throw error
  }
}
