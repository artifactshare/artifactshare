import { errorResponse } from '~/lib/api-errors'
import {
  RATE_LIMIT_WINDOW_SECONDS,
  retryDetails,
  takeRateLimit,
  type RateLimiter,
} from '~/services/rate-limit.server'

export async function checkCliRateLimit(
  limiter: RateLimiter | undefined,
  userId: string,
): Promise<Response | null> {
  if ((await takeRateLimit('cli-user', limiter, userId)) !== 'limited')
    return null
  return errorResponse(
    'rate-limited',
    'Too many requests from this account in one minute. Wait before retrying.',
    429,
    {
      details: retryDetails(),
      headers: { 'Retry-After': String(RATE_LIMIT_WINDOW_SECONDS) },
    },
  )
}
