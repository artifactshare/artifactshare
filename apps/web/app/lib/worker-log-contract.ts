import type { LinkReportReason } from './link-report'
import type { SandboxBlockFailureType } from './sandbox-block-report'

type LinkOpsSource<Kind extends 'judgment' | 'appeal'> = {
  kind: Kind
  id: string
}

export type RateLimitName =
  | 'api-v1-app'
  | 'api-v1-refused-ip'
  | 'cli-user'
  | 'mcp-user'
  | 'mcp-workspace'
  | 'recipient-suggestions'
  | 'viewer-ip'

export interface WorkerLogContract {
  artifactshare_rate_limited: { limit: RateLimitName }
  artifactshare_auth_hang: {
    route: string
    initReady: boolean
  }
  artifactshare_auth_slow: { route: string }
  artifactshare_sandbox_block_report: {
    artifactId: string
    failureType: SandboxBlockFailureType
    confirmedAt: string
  }
  artifactshare_link_report: {
    shareableId: string
    workspaceId: string
    reason: LinkReportReason
    viewerUrl: string
  }
  artifactshare_link_suspension: {
    action: 'suspend' | 'resume'
    shareableId: string
    workspaceId: string
    source: LinkOpsSource<'judgment' | 'appeal'>
    notifications: { sent: number; failed: number; skipped: number }
  }
  artifactshare_link_appeal: {
    shareableId: string
    workspaceId: string
    manageUrl: string
    message: string
    source: LinkOpsSource<'appeal'>
  }
  artifactshare_link_abuse_judgment: {
    shareableId: string
    workspaceId: string
    trigger: 'view_spike' | 'ad_click' | 'publish_burst' | 'manual'
    risk: 'low' | 'medium' | 'high'
    reason: string
    impersonatedBrand: string | null
    externalTargets: string[]
    manageUrl: string
    source: LinkOpsSource<'judgment'>
  }
  artifactshare_workspace_migration_wait: { revision: number }
}

export type WorkerLogMarker = keyof WorkerLogContract

export function warnWorkerLog<Marker extends WorkerLogMarker>(
  marker: Marker,
  detail: WorkerLogContract[Marker],
): void {
  console.warn(marker, detail)
}

export function* workerLogDetails(
  logs: ReadonlyArray<{ message?: unknown }>,
  marker: WorkerLogMarker,
): Generator<Record<string, unknown>> {
  for (const log of logs) {
    if (!Array.isArray(log.message)) continue
    const [logMarker, detail] = log.message as unknown[]
    if (logMarker !== marker || !detail || typeof detail !== 'object') continue
    yield detail as Record<string, unknown>
  }
}
