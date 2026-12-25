// Narrows the Cloudflare.Env that `cf workers types` generates from
// cloudflare.config.ts: optional secrets, typed Durable Object stubs, and
// typed workflow payloads.

declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string
    BETTER_AUTH_URL: string
    GOOGLE_CLIENT_ID: string
    GOOGLE_CLIENT_SECRET: string
    MICROSOFT_CLIENT_ID: string
    MICROSOFT_CLIENT_SECRET: string
    BUCKET: R2Bucket
    BACKUP_BUCKET: R2Bucket
    D1_BACKUP_ACCOUNT_ID: string
    D1_BACKUP_DATABASE_ID: string
    D1_BACKUP_WORKFLOW: Workflow
    FILE_BACKUP_WORKFLOW: Workflow<
      import('../../workers/file-backup-workflow').FileBackupParams
    >
    LINK_ABUSE_JUDGMENT_WORKFLOW: Workflow<LinkAbuseJudgmentWorkflowPayload>
    D1_REST_API_TOKEN: string
    VIEW_DEDUP: KVNamespace
    AI: Ai
    ANTHROPIC_API_KEY?: string
    LINK_NEW_ACCOUNT_LINK_PUBLISH_DAILY_LIMIT: string
    LINK_ABUSE_SPIKE_WINDOW_MINUTES: string
    LINK_ABUSE_SPIKE_THRESHOLD: string
    LINK_ABUSE_JUDGMENT_COOLDOWN_MINUTES: string
    LINK_ABUSE_MANUAL_COOLDOWN_MINUTES: string
    LINK_ABUSE_JUDGMENT_PROVIDER: string
    /** Signs the operator link in judgment alerts; unset disables the link. */
    LINK_OPS_ACTION_SECRET?: string
    VIEWER_RATELIMIT?: import('../services/viewer/viewer-rate-limit.server').ViewerRateLimiter
    ARTIFACT_LIVE: DurableObjectNamespace<
      import('../../workers/artifact-live-room').ArtifactLiveRoom
    >
    WORKSPACE_SEARCH_INDEX: DurableObjectNamespace<
      import('../../workers/workspace-search-index').WorkspaceSearchIndex
    >
    OG_IMAGE_WORKER: Fetcher
    STRIPE_SECRET_KEY?: string
    OPENAI_APPS_CHALLENGE_TOKEN?: string
    GA4_MEASUREMENT_ID?: string
    GA4_MP_API_SECRET?: string
    STRIPE_WEBHOOK_SECRET?: string
    STRIPE_PRODUCT_STORAGE_OVERAGE: string
    // GitHub App for reading private skill repositories. All six unset turns
    // the feature off. The private key is PKCS#8 PEM.
    GITHUB_APP_ID?: string
    GITHUB_APP_SLUG?: string
    GITHUB_APP_PRIVATE_KEY?: string
    GITHUB_APP_CLIENT_ID?: string
    GITHUB_APP_CLIENT_SECRET?: string
    GITHUB_APP_WEBHOOK_SECRET?: string
    SLACK_SIGNING_SECRET?: string
    SLACK_BOT_TOKEN?: string
    SLACK_CLIENT_ID?: string
    SLACK_CLIENT_SECRET?: string
    SLACK_LINK_STATE_SECRET?: string
    SLACK_LOGGING_LEVEL?: string
    SLACK_PREVIEW_FONT_KV?: KVNamespace
    // Slack incoming webhook for production failure alerts. Unset → alert
    // producers log locally and skip Slack, so normal traffic is not blocked.
    SLACK_ALERT_WEBHOOK_URL?: string
    // Local-dev bearer token that bypasses OAuth on the MCP endpoint
    // (non-production only), so tools can be exercised without a browser login.
    // Typed required like the other provisioned secrets but guarded at runtime,
    // so an unset value fails closed rather than throwing.
    MCP_DEV_TOKEN: string
    // Comma-separated Flagship boolean keys or string key=mode entries used in
    // non-production when the FLAGS binding is absent (e.g. local wrangler dev).
    DEV_FLAGS?: string
    // Development-only ports of a local stack started away from 5173/5174;
    // unset in `pnpm dev` and production.
    DEV_APP_PORT?: string
    DEV_SANDBOX_PORT?: string
    FLAGS?: import('../lib/feature-flags.server').FlagshipFlagsBinding
  }
}

// Cloudflare extends the standard CacheStorage with a `default` Cache.
// Wrangler's generated types don't include it, so augment here.
interface CacheStorage {
  readonly default: Cache
}

interface LinkAbuseJudgmentWorkflowPayload {
  shareableId: string
  kind: 'automatic' | 'manual'
  trigger: 'view_spike' | 'ad_click' | 'publish_burst' | 'manual'
  detail: string
  expiresAt?: string
}
