import { env } from 'cloudflare:workers'

const LOCATION = 'apac-ne'

export function workspaceAccessLog(workspaceId: string) {
  return env.WORKSPACE_ACCESS_LOG.getByName(workspaceId, {
    locationHint: LOCATION,
  })
}
