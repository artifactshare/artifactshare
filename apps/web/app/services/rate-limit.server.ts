import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { warnWorkerLog, type RateLimitName } from '~/lib/worker-log-contract'

export type RateLimiter = {
  limit(input: { key: string; delta?: number }): Promise<{ success: boolean }>
}

export const RATE_LIMIT_WINDOW_SECONDS = 60

export async function takeRateLimit(
  name: RateLimitName,
  limiter: RateLimiter | null | undefined,
  key: string,
  points = 1,
): Promise<'allowed' | 'limited' | 'unknown'> {
  if (!limiter) return 'unknown'
  try {
    const { success } = await limiter.limit(
      points === 1 ? { key } : { key, delta: points },
    )
    if (success) return 'allowed'
  } catch (error) {
    logErrorDiagnostic('rate_limit_failed', error, { limit: name })
    return 'unknown'
  }
  warnWorkerLog('artifactshare_rate_limited', { limit: name })
  return 'limited'
}

export function retryDetails(now = Date.now()) {
  return {
    retry_after_seconds: RATE_LIMIT_WINDOW_SECONDS,
    retry_at: new Date(now + RATE_LIMIT_WINDOW_SECONDS * 1000).toISOString(),
  }
}
