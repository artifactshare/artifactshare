import { errorResponse } from '~/lib/api-errors'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'

const WINDOW_SECONDS = 60

type CliRateLimiter = {
  limit(input: { key: string }): Promise<{ success: boolean }>
}

export async function checkCliRateLimit(
  limiter: CliRateLimiter | undefined,
  userId: string,
): Promise<Response | null> {
  if (!limiter) return null
  try {
    const { success } = await limiter.limit({ key: userId })
    if (success) return null
  } catch (error) {
    logErrorDiagnostic('cli_rate_limit_failed', error)
    return null
  }
  return errorResponse(
    'rate-limited',
    'Too many requests from this account in one minute. Wait before retrying.',
    429,
    {
      details: {
        retry_after_seconds: WINDOW_SECONDS,
        retry_at: new Date(Date.now() + WINDOW_SECONDS * 1000).toISOString(),
      },
      headers: { 'Retry-After': String(WINDOW_SECONDS) },
    },
  )
}
