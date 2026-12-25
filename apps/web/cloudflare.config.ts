import { bindings, defineConfig, exports, triggers } from 'cf/config'
import type { SecretBinding } from 'cf/config'

const SECRET_NAMES = [
  'BETTER_AUTH_SECRET',
  'D1_REST_API_TOKEN',
  'GA4_MP_API_SECRET',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'LINK_OPS_ACTION_SECRET',
  'MICROSOFT_CLIENT_ID',
  'MICROSOFT_CLIENT_SECRET',
  'OPENAI_APPS_CHALLENGE_TOKEN',
  'SLACK_ALERT_WEBHOOK_URL',
  'SLACK_BOT_TOKEN',
  'SLACK_CLIENT_ID',
  'SLACK_CLIENT_SECRET',
  'SLACK_LINK_STATE_SECRET',
  'SLACK_SIGNING_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
] as const

const text = (value: string) => bindings.text(value)

const secrets = Object.fromEntries(
  SECRET_NAMES.map((name) => [name, bindings.secret()]),
) as Record<(typeof SECRET_NAMES)[number], SecretBinding>

const rateLimits = {
  SANDBOX_BLOCK_REPORT_RATELIMIT: bindings.rateLimit({
    namespace: '1005',
    simple: { limit: 20, period: 60 },
  }),
  MCP_RATELIMIT_USER: bindings.rateLimit({
    namespace: '1001',
    simple: { limit: 120, period: 60 },
  }),
  MCP_RATELIMIT_WORKSPACE: bindings.rateLimit({
    namespace: '1002',
    simple: { limit: 60, period: 60 },
  }),
  VIEWER_RATELIMIT: bindings.rateLimit({
    namespace: '1003',
    simple: { limit: 300, period: 60 },
  }),
  RECIPIENT_SUGGESTIONS_RATELIMIT: bindings.rateLimit({
    namespace: '1004',
    simple: { limit: 60, period: 60 },
  }),
  CLI_RATELIMIT_USER: bindings.rateLimit({
    namespace: '1006',
    simple: { limit: 600, period: 60 },
  }),
}

const linkAbuseSettings = {
  LINK_LOW_TRUST_ACCOUNT_AGE_DAYS: text('14'),
  LINK_LOW_TRUST_LINK_PUBLISH_COUNT: text('5'),
  LINK_NEW_ACCOUNT_LINK_PUBLISH_DAILY_LIMIT: text('20'),
  LINK_ABUSE_SPIKE_WINDOW_MINUTES: text('60'),
  LINK_ABUSE_SPIKE_THRESHOLD: text('200'),
  LINK_ABUSE_JUDGMENT_COOLDOWN_MINUTES: text('360'),
  LINK_ABUSE_MANUAL_COOLDOWN_MINUTES: text('5'),
  LINK_ABUSE_JUDGMENT_PROVIDER: text('workers-ai'),
}

const selfBindings = (worker: string) => ({
  ARTIFACT_LIVE: bindings.durableObject({
    worker,
    exportName: 'ArtifactLiveRoom',
  }),
  WORKSPACE_SEARCH_INDEX: bindings.durableObject({
    worker,
    exportName: 'WorkspaceSearchIndex',
  }),
})

const production = {
  worker: {
    name: 'artifactshare',
    compatibilityDate: '2026-12-10',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: './workers/app.ts',
    previewUrls: true,
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, headSamplingRate: 1 },
      traces: { enabled: true, headSamplingRate: 1 },
    },
    domains: [
      'artifactshare.com',
      'www.artifactshare.com',
      'artifactshare.link',
      'www.artifactshare.link',
    ],
    triggers: [
      triggers.fetch({
        pattern: '*.artifactshare.link/*',
        zone: 'artifactshare.link',
      }),
      triggers.scheduled({ schedule: '0 17 * * *' }),
      triggers.scheduled({ schedule: '*/5 * * * *' }),
    ],
    tailConsumers: [{ worker: 'artifactshare-alerts' }],
    env: {
      ...secrets,
      ARTIFACT_DELIVERY_STAGE: text(
        process.env.ARTIFACTSHARE_DELIVERY_STAGE ?? 'refuse',
      ),
      APP_ENV: text('production'),
      DEFAULT_LOCALE: text('en'),
      ...linkAbuseSettings,
      BETTER_AUTH_URL: text('https://artifactshare.com'),
      D1_BACKUP_ACCOUNT_ID: text('91ff95bcb91fbfa1b1c5c356262b1fe4'),
      D1_BACKUP_DATABASE_ID: text('918da770-3045-43d2-ac95-6198407ab396'),
      STRIPE_PRICE_PLUS_MONTHLY: text('price_1Tq4JrDsKCyIYuVDGMqxm4aD'),
      STRIPE_PRICE_PLUS_YEARLY: text('price_1Tq4OgDsKCyIYuVDmoc97jnj'),
      STRIPE_PRICE_TEAM_MONTHLY: text('price_1Tq4PyDsKCyIYuVDoz2iN0Xo'),
      STRIPE_PRICE_TEAM_YEARLY: text('price_1Tq4U8DsKCyIYuVDlCkoEbe0'),
      STRIPE_PRODUCT_STORAGE_OVERAGE: text('prod_UpnFZYX1y1LKvK'),
      STRIPE_PORTAL_CONFIGURATION: text('bpc_1Tq8f9DsKCyIYuVDizLP73Tm'),
      GA4_MEASUREMENT_ID: text('G-J7J6YQQ6WL'),
      DB: bindings.d1({
        name: 'artifactshare',
        id: '918da770-3045-43d2-ac95-6198407ab396',
      }),
      FLAGS: bindings.flagship({ id: 'b3bce395-ac9b-48d9-9f53-8a30e76dd505' }),
      VIEW_DEDUP: bindings.kv({ id: '7c8ca95cfc374bf4bb5e26e8d6093230' }),
      BUCKET: bindings.r2({ name: 'artifactshare-artifacts' }),
      BACKUP_BUCKET: bindings.r2({ name: 'artifactshare-backups' }),
      EMAIL: bindings.sendEmail({ dev: { remote: true } }),
      OG_IMAGE_WORKER: bindings.worker({ worker: 'artifactshare-og-image' }),
      SKILL_RUNNER: bindings.worker({ worker: 'artifactshare-skill-runner' }),
      ...selfBindings('artifactshare'),
      D1_BACKUP_WORKFLOW: bindings.workflow({
        name: 'artifactshare-d1-backup',
        worker: 'artifactshare',
        exportName: 'D1BackupWorkflow',
      }),
      FILE_BACKUP_WORKFLOW: bindings.workflow({
        name: 'artifactshare-file-backup',
        worker: 'artifactshare',
        exportName: 'FileBackupWorkflow',
      }),
      LINK_ABUSE_JUDGMENT_WORKFLOW: bindings.workflow({
        name: 'artifactshare-link-abuse-judgment',
        worker: 'artifactshare',
        exportName: 'LinkAbuseJudgmentWorkflow',
      }),
      AI: bindings.ai({}),
      ...rateLimits,
    },
    exports: {
      CommentLiveRoom: exports.durableObject({
        renamedTo: 'ArtifactLiveRoom',
        state: 'renamed',
      }),
      ArtifactLiveRoom: exports.durableObject({ storage: 'sqlite' }),
      WorkspaceSearchIndex: exports.durableObject({ storage: 'sqlite' }),
      D1BackupWorkflow: exports.workflow({
        name: 'artifactshare-d1-backup',
        schedules: ['30 18 * * *'],
      }),
      FileBackupWorkflow: exports.workflow({
        name: 'artifactshare-file-backup',
        schedules: ['0 19 * * *'],
      }),
      LinkAbuseJudgmentWorkflow: exports.workflow({
        name: 'artifactshare-link-abuse-judgment',
      }),
    },
  },
}

const publicPreview = {
  worker: {
    name: 'artifactshare-public-preview',
    compatibilityDate: '2026-12-10',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: './workers/app.ts',
    workersDev: false,
    previewUrls: false,
    observability: { enabled: true, redactQueryString: true },
    triggers: [triggers.scheduled({ schedule: '*/5 * * * *' })],
    tailConsumers: [{ worker: 'artifactshare-alerts-public-preview' }],
    env: {
      ...secrets,
      INTEGRATION_TEST: text(''),
      ARTIFACT_DELIVERY_STAGE: text('refuse'),
      APP_ENV: text('development'),
      DEFAULT_LOCALE: text('en'),
      ...linkAbuseSettings,
      BETTER_AUTH_URL: text('https://localhost:5173'),
      D1_BACKUP_ACCOUNT_ID: text('public-local-account'),
      D1_BACKUP_DATABASE_ID: text('public-local-database'),
      STRIPE_PRICE_PLUS_MONTHLY: text('price_public_local_plus_monthly'),
      STRIPE_PRICE_PLUS_YEARLY: text('price_public_local_plus_yearly'),
      STRIPE_PRICE_TEAM_MONTHLY: text('price_public_local_team_monthly'),
      STRIPE_PRICE_TEAM_YEARLY: text('price_public_local_team_yearly'),
      STRIPE_PRODUCT_STORAGE_OVERAGE: text(
        'product_public_local_storage_overage',
      ),
      STRIPE_PORTAL_CONFIGURATION: text('bpc_public_local'),
      GA4_MEASUREMENT_ID: text(''),
      DB: bindings.d1({
        name: 'artifactshare-local',
        id: '00000000-0000-4000-8000-000000000000',
      }),
      VIEW_DEDUP: bindings.kv({ id: '00000000000000000000000000000000' }),
      BUCKET: bindings.r2({ name: 'artifactshare-local-artifacts' }),
      BACKUP_BUCKET: bindings.r2({ name: 'artifactshare-local-backups' }),
      EMAIL: bindings.sendEmail({}),
      OG_IMAGE_WORKER: bindings.worker({
        worker: 'artifactshare-og-image-public-preview',
      }),
      SKILL_RUNNER: bindings.worker({
        worker: 'artifactshare-skill-runner-public-preview',
      }),
      ...selfBindings('artifactshare-public-preview'),
      D1_BACKUP_WORKFLOW: bindings.workflow({
        name: 'artifactshare-public-d1-backup',
        worker: 'artifactshare-public-preview',
        exportName: 'D1BackupWorkflow',
      }),
      FILE_BACKUP_WORKFLOW: bindings.workflow({
        name: 'artifactshare-public-file-backup',
        worker: 'artifactshare-public-preview',
        exportName: 'FileBackupWorkflow',
      }),
      LINK_ABUSE_JUDGMENT_WORKFLOW: bindings.workflow({
        name: 'artifactshare-public-link-abuse-judgment',
        worker: 'artifactshare-public-preview',
        exportName: 'LinkAbuseJudgmentWorkflow',
      }),
      AI: bindings.ai({}),
      ...rateLimits,
    },
    exports: {
      ArtifactLiveRoom: exports.durableObject({ storage: 'sqlite' }),
      WorkspaceSearchIndex: exports.durableObject({ storage: 'sqlite' }),
      D1BackupWorkflow: exports.workflow({
        name: 'artifactshare-public-d1-backup',
      }),
      FileBackupWorkflow: exports.workflow({
        name: 'artifactshare-public-file-backup',
      }),
      LinkAbuseJudgmentWorkflow: exports.workflow({
        name: 'artifactshare-public-link-abuse-judgment',
      }),
    },
  },
}

export default defineConfig((ctx) =>
  ctx.mode === 'production' ? production : publicPreview,
)
