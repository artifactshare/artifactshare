import { env } from 'cloudflare:workers'

const LOCATION = 'apac-ne'

const ATTEMPTS = 3

export async function onAccessLog<T>(
  workspaceId: string,
  call: (log: ReturnType<typeof workspaceAccessLog>) => Promise<T>,
  attempts = ATTEMPTS,
): Promise<T> {
  try {
    return await call(workspaceAccessLog(workspaceId))
  } catch (error) {
    const { retryable, overloaded } = error as {
      retryable?: boolean
      overloaded?: boolean
    }
    if (!retryable || overloaded || attempts === 1) throw error
    return onAccessLog(workspaceId, call, attempts - 1)
  }
}

export function workspaceAccessLog(workspaceId: string) {
  return env.WORKSPACE_ACCESS_LOG.getByName(workspaceId, {
    locationHint: LOCATION,
  })
}
