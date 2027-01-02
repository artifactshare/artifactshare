// Hand-maintained DB types. Mirrors db/schema.sql.
// SQLite stores: TEXT for ISO 8601 datetimes, INTEGER 0/1 for booleans.

import type { Generated } from 'kysely'
import type { BillingPlan } from '~/lib/billing-prices'
import type {
  ArtifactKind,
  ProjectShareRole,
  Visibility,
  VersionStatus,
} from '~/lib/shareable-types'

export interface DB {
  search_owner_workspaces: {
    actor_id: string
    workspace_id: string
    file_count: number
  }
  search_index_policy_changes: {
    id: Generated<number>
    workspace_id: string
    kind: 'container' | 'workspace'
    policy_key: string
  }

  search_actor_daily_usage: { actor_id: string; day: string; requests: number }
  search_workspace_daily_usage: {
    workspace_id: string
    day: string
    requests: number
  }
  search_logs: {
    token_key: Generated<string>
    id: string
    actor_id: string
    created_at: string
    query: string
    filters_json: string
    result_count: number
    count_relation: 'eq' | 'gte'
    tier: 'title' | 'phrase' | 'all' | 'any'
    duration_ms: number
    discoverable_count: number
    search_method: Generated<'candidates' | 'allowed'>
    active_document_count: number | null
    source: 'screen' | 'mcp' | 'cli'
  }
  search_opens: {
    id: string
    search_id: string
    shareable_id: string
    rank: number
    opened_at: string
  }
  search_index_changes: {
    id: Generated<number>
    workspace_id: string
    shareable_id: string
    recorded_at: Generated<string>
  }
  search_index_ready: {
    workspace_id: string
    dispatched_at: Generated<string>
  }
  search_index_rebuilds: {
    target: number
    phase: Generated<'live' | 'legacy' | 'done'>
    cursor: Generated<string>
  }
  search_index_workspace_rebuilds: {
    workspace_id: string
    target: number
    completed: Generated<number>
  }
  search_index_workspaces: {
    workspace_id: string
    dispatched_at: string
  }
  security_deception_signals: SecurityDeceptionSignalsTable
  security_deception_delivery_control: {
    id: number
    next_send_at: string
    lease_token: string | null
    lease_expires_at: string | null
    saturated_day: string | null
  }
  workspaces: WorkspacesTable
  workspace_domain_claims: WorkspaceDomainClaimsTable
  workspace_members: WorkspaceMembersTable
  contributor_slot_reservations: ContributorSlotReservationsTable
  workspace_migration_waits: WorkspaceMigrationWaitsTable
  workspace_migration_wait_alert_state: WorkspaceMigrationWaitAlertStateTable
  activities: ActivitiesTable
  audit_context: AuditContextTable
  access_request_notification_attempts: { id: string; created_at: string }
  project_pins: ProjectPinsTable
  billing_webhook_events: BillingWebhookEventsTable
  workspace_storage_daily_usage: WorkspaceStorageDailyUsageTable
  billing_overage_charges: BillingOverageChargesTable
  artifact_containers: ArtifactContainersTable
  project_share_defaults: ProjectShareDefaultsTable
  project_members: ProjectMembersTable
  project_arrivals: ProjectArrivalsTable
  users: UsersTable
  jwks: JwksTable
  oauthClient: OauthClientTable
  oauthResource: OauthResourceTable
  oauthClientResource: OauthClientResourceTable
  oauthClientAssertion: OauthClientAssertionTable
  oauthRefreshToken: OauthRefreshTokenTable
  oauthAccessToken: OauthAccessTokenTable
  oauthConsent: OauthConsentTable
  mcp_read_only_connections: {
    user_id: string
    client_id: string
    created_at: string
  }
  accounts: AccountsTable
  sessions: SessionsTable
  cli_refresh_credentials: CliRefreshCredentialsTable
  cli_refresh_sessions: CliRefreshSessionsTable
  publisher_clients: {
    id: string
    user_id: string
    workspace_id: string
    name: string
    created_at: string
    app_id: string | null
  }
  app_installations: {
    id: string
    user_id: string
    client_id: string
    name: string
    created_at: string
  }
  publisher_destinations: {
    publisher_client_id: string
    project_id: string
    created_at: string
  }
  agent_profiles: AgentProfilesTable
  bot_inventory: {
    bot_user_id: string
    last_used_at: string | null
    unused_notice_at: string | null
  }
  bot_owners: {
    bot_user_id: string
    owner_user_id: string | null
    owner_left_notice_at: string | null
  }
  cli_family_authorities: CliFamilyAuthoritiesTable
  cli_session_authorities: CliSessionAuthoritiesTable
  deviceCode: DeviceCodeTable
  verifications: VerificationsTable
  shareables: ShareablesTable
  anonymous_view_signals: AnonymousViewSignalsTable
  link_abuse_judgment_gates: LinkAbuseJudgmentGatesTable
  link_abuse_judgments: LinkAbuseJudgmentsTable
  link_publication_attempts: LinkPublicationAttemptsTable
  link_publications: LinkPublicationsTable
  shareable_grants: ShareableGrantsTable
  access_requests: AccessRequestsTable
  version_retention_tombstones: {
    version_id: string
    shareable_id: string
    version_number: number
    removed_at: string
  }
  versions: VersionsTable
  version_files: VersionFilesTable
  sign_in_events: {
    id: string
    kind: 'sign_in' | 'sign_in_failed' | 'sign_out'
    method: 'google' | 'microsoft' | 'email' | null
    user_id: string | null
    reason: string | null
    ip_address: string | null
    created_at: string
  }
  file_backups: {
    r2_key: string
    copied_at: string | null
    unreferenced_since: string | null
  }
  meetings: {
    shareable_id: string
    recorder_user_id: string
    started_at: string
    seconds: number
    updated_at: string
    r2_key: string
  }
  skill_versions: SkillVersionsTable
  skill_sources: SkillSourcesTable
  skill_maintainers: SkillMaintainersTable
  skill_copies: SkillCopiesTable
  project_default_skills: ProjectDefaultSkillsTable
  user_default_skills: UserDefaultSkillsTable
  workspace_skill_settings: WorkspaceSkillSettingsTable
  skill_reads: SkillReadsTable
  skill_declines: SkillDeclinesTable
  version_skills: VersionSkillsTable
  skill_runs: SkillRunsTable
  skill_early_access_requests: SkillEarlyAccessRequestsTable
  skill_early_access_submit_windows: SkillEarlyAccessSubmitWindowsTable
  workspace_feature_grants: WorkspaceFeatureGrantsTable
  comment_post_windows: CommentPostWindowsTable
  comment_threads: CommentThreadsTable
  comment_messages: CommentMessagesTable
  comment_anchor_results: CommentAnchorResultsTable
  comment_anchors: CommentAnchorsTable
  shareable_viewer_recency: ShareableViewerRecencyTable
  sandbox_token_uses: SandboxTokenUsesTable
  github_installations: GitHubInstallationsTable
  slack_workspaces: SlackWorkspacesTable
  slack_user_links: SlackUserLinksTable
  container_slack_channels: ContainerSlackChannelsTable
  slack_notification_outbox: SlackNotificationOutboxTable
  slack_notify_nonces: SlackNotifyNoncesTable
  mcp_artifact_posts: McpArtifactPostsTable
  pending_signup_analytics: PendingSignupAnalyticsTable
  first_post_analytics: FirstPostAnalyticsTable
  artifact_keys: ArtifactKeysTable
  api_tokens: ApiTokensTable
  create_requests: CreateRequestsTable
}

interface AnonymousViewSignalsTable {
  id: string
  shareable_id: string
  workspace_id: string
  viewed_at: string
  referrer_host: string | null
  ad_click_param:
    | 'gclid'
    | 'gbraid'
    | 'wbraid'
    | 'msclkid'
    | 'fbclid'
    | 'ttclid'
    | 'twclid'
    | null
}

interface LinkAbuseJudgmentsTable {
  id: string
  shareable_id: string
  trigger: 'view_spike' | 'ad_click' | 'publish_burst' | 'manual'
  risk: 'low' | 'medium' | 'high'
  reason: string
  impersonated_brand: string | null
  external_targets: string
  provider: string
  model: string
  created_at: string
}

interface LinkAbuseJudgmentGatesTable {
  shareable_id: string
  kind: 'automatic' | 'manual'
  expires_at: string
}

interface FirstPostAnalyticsTable {
  user_id: string
  channel: 'web' | 'cli' | 'mcp' | null
  first_posted_at: string
}

type ActivityFeedType =
  | 'artifact_created'
  | 'version_published'
  | 'comment_posted'
  | 'artifact_viewed'
  | 'visibility_changed'
  | 'link_reported'
  | 'link_suspended'
  | 'link_resumed'
  | 'link_appealed'

type ActivityAuditType =
  | 'access_request.approved'
  | 'access_request.created'
  | 'access_request.email.failed'
  | 'access_request.email.succeeded'
  | 'access_request.rejected'
  | 'access_request.slack.failed'
  | 'access_request.slack.succeeded'
  | 'admin.grant'
  | 'admin.revoke'
  | 'artifact.delete'
  | 'artifact.publisher_adopted'
  | 'assets.transfer'
  | 'bot.cancel'
  | 'bot.create'
  | 'bot.credential.reissue'
  | 'bot.destinations.update'
  | 'bot.owner.transfer'
  | 'bot.project.remove'
  | 'bot.stop'
  | 'cli.refresh_credential.issue'
  | 'cli.refresh_credential.revoke'
  | 'cli.refresh_credential.rotate'
  | 'cli.refresh_credential.use_legacy'
  | 'member.remove'
  | 'member.restore'
  | 'owner.transfer'
  | 'plan.change'
  | 'shareable.link.reopen'
  | 'shareable.link.resume'
  | 'shareable.link.suspend'
  | 'skill.default.clear'
  | 'skill.default.set'
  | 'skill.maintainer.add'
  | 'skill.maintainer.remove'
  | 'skill.owner.transfer'
  | 'skill.version.publish'
  | 'skill.visibility.change'
  | 'workspace.external_access.change'
  | 'workspace.integration.apply'

type ActivitySecurityType =
  | 'artifact.list'
  | 'artifact.publish'
  | 'artifact.read'
  | 'artifact.search'
  | 'artifact.update'
  | 'comment.post'

type ActivityWorkspaceLogType =
  | 'artifact.delete.personal'
  | 'artifact.move'
  | 'audit_log.export'
  | 'audit_log.view'
  | 'auth.sign_in'
  | 'auth.sign_in_failed'
  | 'auth.sign_out'
  | 'link.expiry.change'
  | 'member.add'
  | 'project.audience.change'
  | 'project.member.add'
  | 'project.member.remove'
  | 'project.member.role_change'
  | 'share.grant'
  | 'share.revoke'

interface ActivitiesTable {
  id: string
  workspace_id: string
  type:
    | ActivityFeedType
    | ActivityAuditType
    | ActivitySecurityType
    | ActivityWorkspaceLogType
  shareable_id: string | null
  actor_user_id: string | null
  subject_type: string | null
  subject_id: string | null
  payload: string | null
  created_at: string
  client_type: 'oauth_client' | 'development' | 'cli_family' | null
  client_id: string | null
  via: 'web' | 'cli' | 'mcp' | 'api' | 'bot' | 'system' | null
  actor_email: string | null
  actor_name: string | null
  subject_name: string | null
  subject_email: string | null
}

interface AuditContextTable {
  id: number
  actor_user_id: string | null
  via: NonNullable<ActivitiesTable['via']>
  client_type: string | null
  client_id: string | null
}

interface ProjectPinsTable {
  container_id: string
  shareable_id: string
  pinned_by_user_id: string | null
  created_at: string
}

interface WorkspacesTable {
  id: string
  hd: string | null // Google Workspace hosted-domain (NULL for personal Gmail)
  ms_tenant_id: string | null
  email_domain: string | null
  name: string
  created_at: string
  plan: Generated<BillingPlan>
  self_upload_enabled: Generated<number>
  storage_used_bytes: Generated<number>
  storage_updated_at: Generated<string>
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  stripe_subscription_status: Generated<string>
  stripe_sync_token: string | null
  checkout_lease_token: string | null
  checkout_lease_expires_at: string | null
  link_sharing_enabled: Generated<number>
  // Generated reflects the legacy 30 / 90 DB defaults. Product workspace
  // creation explicitly supplies the current 30 / NULL starting policy.
  link_expiry_default_days: Generated<number | null>
  link_expiry_max_days: Generated<number | null>
}

interface WorkspaceDomainClaimsTable {
  domain: string
  workspace_id: string
  source: 'google_hd' | 'microsoft_verified_domain'
  provider_tenant_id: string | null
  created_at: string
  updated_at: string
}

interface WorkspaceMembersTable {
  workspace_id: string
  user_id: string
  role: 'owner' | 'admin' | 'member'
  status: 'active' | 'removed'
  first_contributed_at: string | null
  last_contributed_at: string | null
  removed_at: string | null
  removed_by: string | null
  created_at: string
  updated_at: string
}

interface WorkspaceMigrationWaitsTable {
  id: string
  user_id: string
  source_workspace_id: string
  target_workspace_id: string
  reason_codes: string
  generation: Generated<number>
  first_detected_at: string
  last_detected_at: string
  resolved_at: string | null
}

interface WorkspaceMigrationWaitAlertStateTable {
  id: number
  revision: number
  updated_at: string
  lease_until: string
}

interface BillingWebhookEventsTable {
  stripe_event_id: string
  event_type: string
  received_at: string
  processed_at: string | null
  error: string | null
}

interface WorkspaceStorageDailyUsageTable {
  workspace_id: string
  date: string
  used_bytes: number
  included_bytes: number
  billable_overage_gb: number
}

interface BillingOverageChargesTable {
  workspace_id: string
  month: string
  overage_gb_month: number
  status: 'pending' | 'completed' | 'failed'
  stripe_invoice_item_id: string | null
  stripe_invoice_id: string | null
  created_at: string
  processed_at: string | null
}

export interface ArtifactContainersTable {
  id: string
  workspace_id: string
  kind: 'inbox' | 'project'
  owner_user_id: string | null
  created_by_id: string | null
  name: string
  description: string | null
  // プロジェクトの公開範囲のベース。'workspace'=社内全員、'private'=メンバーのみ。
  // inbox では使わない。
  base_visibility: Generated<'workspace' | 'private'>
  workspace_default_role: Generated<'viewer' | 'contributor'>
  archived_at: string | null
  created_at: string
  updated_at: string
}

interface ProjectShareDefaultsTable {
  id: string
  project_container_id: string
  email: string
  role: Generated<ProjectShareRole>
  display_name: string | null
  created_by_id: string | null
  created_at: string
  updated_at: string
}

interface ProjectMembersTable {
  container_id: string
  user_id: string
  joined_at: string
  last_seen_at: string
}

interface ProjectArrivalsTable {
  container_id: string
  shareable_id: string
  arrived_at: string
  actor_user_id: string | null
}

export interface UsersTable {
  oauth_token_version: Generated<number>
  id: string
  email: string
  email_verified: number
  name: string | null
  image: string | null
  created_at: string
  updated_at: string
  workspace_id: string
  locale: string | null
  kind: Generated<'human' | 'bot'>
  bot_stopped_at: string | null
}

interface AccountsTable {
  id: string
  user_id: string
  provider_id: string
  account_id: string
  access_token: string | null
  access_token_expires_at: string | null
  refresh_token: string | null
  refresh_token_expires_at: string | null
  id_token: string | null
  scope: string | null
  password: string | null
  created_at: string
  updated_at: string
}

interface SessionsTable {
  id: string
  user_id: string
  token: string
  expires_at: string
  ip_address: string | null
  user_agent: string | null
  created_at: string
  updated_at: string
}

interface CliRefreshCredentialsTable {
  id: string
  user_id: string
  token_hash: string
  expires_at: string
  revoked_at: string | null
  created_at: string
  last_used_at: string | null
  family_id: string | null
  replaced_by_id: string | null
  rotation_request_hash: string | null
  rotation_retry_until: string | null
  rotation_session_id: string | null
  device_name: string | null
  device_id: string | null
  revocation_batch_id: string | null
}

interface CliRefreshSessionsTable {
  session_id: string
  credential_id: string
  family_id: string
}

interface AgentProfilesTable {
  id: string
  user_id: string
  workspace_id: string
  created_at: string
}

interface CliFamilyAuthoritiesTable {
  publisher_client_id: Generated<string | null>
  family_id: string
  user_id: string
  preset: 'unrestricted' | 'agent' | 'publisher'
  workspace_id: string | null
  project_id: string | null
  project_name_snapshot: string | null
  agent_profile_id: string | null
  approved_at: string | null
  device_name: string | null
  status: 'active' | 'revoked' | 'superseded'
  created_at: string
  updated_at: string
}

interface CliSessionAuthoritiesTable {
  publisher_client_id: Generated<string | null>
  session_id: string
  family_id: string | null
  kind: 'bootstrap' | 'family'
  preset: 'unrestricted' | 'agent' | 'publisher'
  workspace_id: string | null
  project_id: string | null
  agent_profile_id: string | null
  expires_at: string | null
  bearer_only: Generated<number>
  created_at: string
}

interface DeviceCodeTable {
  id: string
  deviceCode: string
  userCode: string
  userId: string | null
  expiresAt: string
  status: 'pending' | 'approved' | 'denied'
  lastPolledAt: string | null
  pollingInterval: number | null
  clientId: string | null
  scope: string | null
  preset: 'unrestricted' | 'agent' | 'publisher' | null
  deviceName: string | null
  approvalNonce: string | null
  selectedPublisherClientId: Generated<string | null>
  selectedProjectId: string | null
  requestedProjectSelector: string | null
}

interface VerificationsTable {
  id: string
  identifier: string
  value: string
  expires_at: string
  created_at: string
  updated_at: string
}

interface ShareablesTable {
  activity_at: Generated<string>
  created_via: Generated<'web' | 'cli' | 'mcp' | null>
  assigned_publisher_client_id: Generated<string | null>
  created_by_publisher_client_id: Generated<string | null>
  retain_versions: Generated<number | null>
  version_sequence: Generated<number>
  project_from_version: Generated<number | null>
  workspace_from_version: Generated<number | null>
  link_from_version: Generated<number | null>
  id: string
  workspace_id: string
  owner_user_id: string
  slug: string | null
  name: string
  derived_title: string | null
  title_override: string | null
  description: string | null
  artifact_kind: ArtifactKind
  visibility: Visibility
  current_version_id: string | null
  view_count: Generated<number>
  container_id: string
  created_at: string
  updated_at: string
  last_accessed_at: string | null
  link_expires_at: string | null
  created_by_agent_profile_id: string | null
  link_suspended_at: string | null
  link_suspended_reason: string | null
}

interface ShareableGrantsTable {
  shareable_id: string
  granted_email: string
  granted_at: string
  granted_by: string
  from_version: Generated<number>
}

interface LinkPublicationAttemptsTable {
  workspace_id: string
  shareable_id: string
  published_at: string
  window_start: string
  daily_limit: number
  limit_applies: number
  consumed: Generated<number>
  requested_grants_present: Generated<number>
}

interface LinkPublicationsTable {
  workspace_id: string
  shareable_id: string
  latest_published_at: string
}

interface AccessRequestsTable {
  id: string
  shareable_id: string
  requester_user_id: string
  handler_user_id: string | null
  status: 'pending' | 'approved' | 'rejected'
  resolved_by_user_id: string | null
  resolution_scope: 'artifact' | 'project' | null
  created_at: string
  updated_at: string
  resolved_at: string | null
}

interface VersionsTable {
  created_by_publisher_client_id: Generated<string | null>
  number: Generated<number | null>
  label: Generated<string | null>
  id: string
  shareable_id: string
  artifact_kind: ArtifactKind
  status: VersionStatus
  entrypoint_path: string
  r2_key: string
  size_bytes: number
  sha256: string
  fallback_to_index: Generated<number>
  created_by_id: string
  created_by_agent_profile_id: Generated<string | null>
  created_at: string
  published_at: string | null
}

interface VersionFilesTable {
  id: string
  version_id: string
  path: string
  r2_key: string
  mime_type: string
  size_bytes: number
  sha256: string
  scan_flags: string | null
  created_at: string
}

interface SkillVersionsTable {
  version_id: string
  name: string
  description: string
  folder_sha256: string
  source_url: string | null
}

interface SkillSourcesTable {
  shareable_id: string
  repository: string
  path: string
  ref: string | null
  commit_sha: string
  checked_at: string
  problem: string | null
  failures: Generated<number>
  next_check_at: Generated<string>
  followed_version_id: string | null
  previous_version_id: string | null
  followed_at: string | null
  rolled_back_commit: string | null
  follows: Generated<number>
  newer_commit: string | null
  installation_id: number | null
}

interface SkillMaintainersTable {
  skill_shareable_id: string
  user_id: string
  added_by_user_id: string | null
  added_at: string
}

interface SkillCopiesTable {
  shareable_id: string
  source_shareable_id: string | null
  source_version_id: string | null
  source_name: string
  source_number: number
  copied_at: string
}

interface ProjectDefaultSkillsTable {
  project_container_id: string
  skill_shareable_id: string
  set_by_id: string | null
  set_at: string
}

interface UserDefaultSkillsTable {
  user_id: string
  workspace_id: string
  skill_shareable_id: string
  set_at: string
}

interface SkillEarlyAccessRequestsTable {
  id: string
  workspace_id: string
  requested_by_user_id: string
  use_cases: string
  ai_tools: string
  note: string | null
  source: string | null
  status: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'revoked'
  decline_reason: string | null
  decided_by_user_id: string | null
  decided_at: string | null
  created_at: string
  updated_at: string
}

interface SkillEarlyAccessSubmitWindowsTable {
  user_id: string
  hour_start: number
  admissions: number
}

interface WorkspaceFeatureGrantsTable {
  workspace_id: string
  flag: string
  granted_by_user_id: string | null
  granted_at: string
}

interface WorkspaceSkillSettingsTable {
  workspace_id: string
  default_skill_shareable_id: string | null
  follow_sources: Generated<number>
  updated_by_id: string | null
  updated_at: string
}

interface SkillReadsTable {
  id: string
  user_id: string
  skill_shareable_id: string
  version_id: string
  surface: 'cli' | 'mcp'
  agent_profile_id: string | null
  read_at: string
  choice: Generated<'default' | 'chosen'>
}

interface SkillDeclinesTable {
  id: string
  user_id: string
  surface: 'cli' | 'mcp'
  agent_profile_id: string | null
  declined_at: string
}

interface VersionSkillsTable {
  version_id: string
  skill_shareable_id: string
  skill_version_id: string
  source: 'read'
  matched_read_id: string | null
}

export type SkillRunStatus =
  | 'completed'
  | 'timeout'
  | 'out-of-memory'
  | 'output-too-large'
  | 'needs-network'
  | 'needs-package'
  | 'needs-command'
  | 'missing-file'
  | 'cli-only'
  | 'unsupported-runtime'
  | 'skill-not-approved'
  | 'rate-limited'
  | 'repeated'
  | 'quota-exceeded'
  | 'busy'
  | 'runner-unavailable'

interface SkillRunsTable {
  id: string
  workspace_id: string
  user_id: string | null
  skill_shareable_id: string
  version_id: string
  script_path: string
  status: SkillRunStatus
  exit_code: number | null
  wall_ms: number
  billed_lite_seconds: number
  started_at: string
  size: 'lite' | 'basic' | null
  args_sha256: string | null
  detail: string | null
}

interface CommentPostWindowsTable {
  user_id: string
  shareable_id: string
  minute_start: number
  admissions: number
}

interface CommentThreadsTable {
  message_count: Generated<number>
  id: string
  shareable_id: string
  status: 'open' | 'resolved'
  created_by_id: string
  resolved_by_id: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

interface CommentMessagesTable {
  id: string
  thread_id: string
  body: string
  agent: string | null
  created_by_id: string
  created_by_agent_profile_id: string | null
  created_at: string
  updated_at: string
  client_mutation_id: string | null
}

interface CommentAnchorResultsTable {
  anchor_id: string
  version_id: string
  target_path: string
  state: 'attached' | 'needs-check'
  hint_start: number | null
  hint_end: number | null
  text_hash: string | null
  frame_token: string
  generation: number
  updated_at: string
}

interface CommentAnchorsTable {
  selector_format: Generated<'normalized-v1' | 'quote-v1' | null>
  text_hash: Generated<string | null>
  locus_headings: Generated<string | null>
  locus_block_text: Generated<string | null>
  ambiguous_at_creation: Generated<number | null>
  id: string
  thread_id: string
  version_id: string | null
  target_path: string
  quoted_text: string
  prefix_text: string
  suffix_text: string
  text_start: number
  text_end: number
  css_path: string | null
  created_at: string
  page_number: Generated<number | null>
}

interface ShareableViewerRecencyTable {
  shareable_id: string
  viewer_user_id: string
  first_viewed_at: string
  last_viewed_at: string
  version_seen_through_at: string | null
  comment_seen_through_at: string | null
  effective_view_count: Generated<number>
  viewed_title: string | null
  viewed_owner_name: string | null
}

interface SandboxTokenUsesTable {
  jti: string
  expires_at: string
}

export type GitHubAccountType = 'Organization' | 'User'

interface GitHubInstallationsTable {
  installation_id: number
  account_login: string
  account_type: GitHubAccountType
  workspace_id: string
  linked_by_id: string | null
  linked_at: string
  suspended_at: string | null
}

interface SlackWorkspacesTable {
  id: string
  team_id: string
  team_name: string
  bot_user_id: string
  bot_token: string
  bot_scopes: string | null
  installed_by_user_id: string | null
  installed_at: string
  workspace_id: string | null
}

interface SlackUserLinksTable {
  id: string
  slack_team_id: string
  slack_user_id: string
  artifactshare_user_id: string
  linked_at: string
}

interface SlackNotifyNoncesTable {
  nonce: string
  created_at: string
}

interface ContainerSlackChannelsTable {
  container_id: string
  webhook_url: string
  channel_id: string
  channel_name: string
  slack_team_id: string
  slack_team_name: string
  configuration_url: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
  last_error_at: string | null
  last_error_status: number | null
}

interface SlackNotificationOutboxTable {
  id: string
  container_id: string
  shareable_id: string
  created_at: string
  claimed_at: string | null
  claim_token: string | null
}

interface McpArtifactPostsTable {
  id: string
  shareable_id: string
  user_id: string
  workspace_id: string
  client_id: string | null
  action: 'publish' | 'update'
  content_hash: string
  created_at: string
}

interface PendingSignupAnalyticsTable {
  user_id: string
  method: 'google' | 'microsoft' | 'email'
  workspace_created: number
  created_at: string
  claimed_at: string | null
  tracked_at: string | null
}

interface ArtifactKeysTable {
  id: string
  workspace_id: string
  owner_user_id: string
  container_id: string
  stable_key: string
  shareable_id: string
  created_at: string
  updated_at: string
}

interface ApiTokensTable {
  id: string
  user_id: string
  name: string
  token_hash: string
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
  unused_notice_at: string | null
}

interface CreateRequestsTable {
  id: string
  user_id: string
  kind: 'project' | 'token' | 'bot'
  key_hash: string
  resource_id: string
  created_at: string
  expires_at: string
}

interface JwksTable {
  id: string
  publicKey: string
  privateKey: string
  createdAt: string
  expiresAt: Generated<string | null>
  alg: Generated<string | null>
  crv: Generated<string | null>
}

interface OauthClientTable {
  id: string
  clientId: string
  clientSecret: Generated<string | null>
  disabled: Generated<number | null>
  skipConsent: Generated<number | null>
  enableEndSession: Generated<number | null>
  subjectType: Generated<string | null>
  scopes: Generated<string | null>
  userId: Generated<string | null>
  createdAt: Generated<string | null>
  updatedAt: Generated<string | null>
  name: Generated<string | null>
  uri: Generated<string | null>
  icon: Generated<string | null>
  contacts: Generated<string | null>
  tos: Generated<string | null>
  policy: Generated<string | null>
  softwareId: Generated<string | null>
  softwareVersion: Generated<string | null>
  softwareStatement: Generated<string | null>
  redirectUris: string
  postLogoutRedirectUris: Generated<string | null>
  tokenEndpointAuthMethod: Generated<string | null>
  grantTypes: Generated<string | null>
  responseTypes: Generated<string | null>
  public: Generated<number | null>
  type: Generated<string | null>
  requirePKCE: Generated<number | null>
  referenceId: Generated<string | null>
  metadata: Generated<string | null>
  clientDiscoveryId: Generated<string | null>
  clientCredentialsScopes: Generated<string | null>
  backchannelLogoutUri: Generated<string | null>
  backchannelLogoutSessionRequired: Generated<number | null>
  applicationType: Generated<string | null>
  jwks: Generated<string | null>
  jwksUri: Generated<string | null>
  dpopBoundAccessTokens: Generated<number | null>
}

interface OauthResourceTable {
  id: string
  identifier: string
  name: string
  accessTokenTtl: Generated<number | null>
  refreshTokenTtl: Generated<number | null>
  signingAlgorithm: Generated<string | null>
  signingKeyId: Generated<string | null>
  allowedScopes: Generated<string | null>
  customClaims: Generated<string | null>
  dpopBoundAccessTokensRequired: Generated<number | null>
  disabled: Generated<number | null>
  createdAt: Generated<string | null>
  updatedAt: Generated<string | null>
  policyVersion: Generated<number | null>
  metadata: Generated<string | null>
}

interface OauthClientResourceTable {
  id: string
  clientId: string
  resourceId: string
  metadata: Generated<string | null>
  createdAt: Generated<string | null>
}

interface OauthClientAssertionTable {
  id: string
  expiresAt: string
}

interface OauthRefreshTokenTable {
  id: string
  token: string
  clientId: string
  sessionId: Generated<string | null>
  userId: string
  referenceId: Generated<string | null>
  expiresAt: Generated<string | null>
  createdAt: Generated<string | null>
  revoked: Generated<string | null>
  authTime: Generated<string | null>
  scopes: string
  authorizationCodeId: Generated<string | null>
  resources: Generated<string | null>
  requestedUserInfoClaims: Generated<string | null>
  rotatedAt: Generated<string | null>
  rotationReplayResponse: Generated<string | null>
  rotationReplayExpiresAt: Generated<string | null>
  confirmation: Generated<string | null>
}

interface OauthAccessTokenTable {
  id: string
  token: Generated<string | null>
  clientId: string
  sessionId: Generated<string | null>
  userId: Generated<string | null>
  referenceId: Generated<string | null>
  refreshId: Generated<string | null>
  expiresAt: Generated<string | null>
  createdAt: Generated<string | null>
  scopes: string
  authorizationCodeId: Generated<string | null>
  resources: Generated<string | null>
  requestedUserInfoClaims: Generated<string | null>
  revoked: Generated<string | null>
  confirmation: Generated<string | null>
}

interface OauthConsentTable {
  id: string
  clientId: string
  userId: Generated<string | null>
  referenceId: Generated<string | null>
  scopes: string
  createdAt: Generated<string | null>
  updatedAt: Generated<string | null>
  resources: Generated<string | null>
  requestedUserInfoClaims: Generated<string | null>
}

export interface SecurityDeceptionSignalsTable {
  id: string
  decoy_id: 'credential_inventory_v1'
  reason: 'authenticated_decoy_probe'
  actor_kind: 'human' | 'bot'
  actor_id: string
  workspace_id: string
  auth_route: 'cookie' | 'api_token' | 'cli_session' | 'oauth'
  client_kind:
    | 'api_token'
    | 'oauth_client'
    | 'agent_profile'
    | 'publisher_client'
    | null
  client_id: string | null
  authority_kind:
    | 'unrestricted'
    | 'bootstrap'
    | 'agent'
    | 'publisher'
    | 'bridge'
    | null
  agent_profile_id: string | null
  publisher_client_id: string | null
  first_detected_at: string
  day_bucket: string
  hour_bucket: string
  status: Generated<'pending' | 'retry' | 'delivered' | 'failed' | 'expired'>
  attempt_count: Generated<number>
  next_attempt_at: string
  lease_token: string | null
  lease_expires_at: string | null
  last_attempt_at: string | null
  delivered_at: string | null
  failure_code:
    | 'configuration_missing'
    | 'network'
    | 'http_retry'
    | 'http_rejected'
    | 'attempt_limit'
    | 'age_limit'
    | 'dispatch_expired'
    | null
  http_status: number | null
}

interface ContributorSlotReservationsTable {
  id: string
  workspace_id: string
  user_id: string
  expires_at: string
  created_at: string
}
