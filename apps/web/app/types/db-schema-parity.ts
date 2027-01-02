import type { ColumnType } from 'kysely'
import type { DB } from './db'
import type { SchemaColumns } from './db-schema.generated'

type Selected<T> = T extends ColumnType<infer S, unknown, unknown> ? S : T
type Nullability<T> = null extends Selected<T> ? 'nullable' : 'notnull'
type DeclaredColumns<Table> = {
  [Column in keyof Table]-?: Nullability<Table[Column]>
}
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : A) : A
type Expect<T extends true> = T

export type DbTablesMatchSchema = Expect<Same<keyof DB, keyof SchemaColumns>>
export type DbColumnsMatchSchema = {
  access_request_notification_attempts: Expect<
    Same<
      DeclaredColumns<DB['access_request_notification_attempts']>,
      SchemaColumns['access_request_notification_attempts']
    >
  >
  access_requests: Expect<
    Same<
      DeclaredColumns<DB['access_requests']>,
      SchemaColumns['access_requests']
    >
  >
  accounts: Expect<
    Same<DeclaredColumns<DB['accounts']>, SchemaColumns['accounts']>
  >
  activities: Expect<
    Same<DeclaredColumns<DB['activities']>, SchemaColumns['activities']>
  >
  agent_profiles: Expect<
    Same<DeclaredColumns<DB['agent_profiles']>, SchemaColumns['agent_profiles']>
  >
  anonymous_view_signals: Expect<
    Same<
      DeclaredColumns<DB['anonymous_view_signals']>,
      SchemaColumns['anonymous_view_signals']
    >
  >
  api_tokens: Expect<
    Same<DeclaredColumns<DB['api_tokens']>, SchemaColumns['api_tokens']>
  >
  artifact_containers: Expect<
    Same<
      DeclaredColumns<DB['artifact_containers']>,
      SchemaColumns['artifact_containers']
    >
  >
  artifact_keys: Expect<
    Same<DeclaredColumns<DB['artifact_keys']>, SchemaColumns['artifact_keys']>
  >
  audit_context: Expect<
    Same<DeclaredColumns<DB['audit_context']>, SchemaColumns['audit_context']>
  >
  billing_overage_charges: Expect<
    Same<
      DeclaredColumns<DB['billing_overage_charges']>,
      SchemaColumns['billing_overage_charges']
    >
  >
  billing_webhook_events: Expect<
    Same<
      DeclaredColumns<DB['billing_webhook_events']>,
      SchemaColumns['billing_webhook_events']
    >
  >
  cli_family_authorities: Expect<
    Same<
      DeclaredColumns<DB['cli_family_authorities']>,
      SchemaColumns['cli_family_authorities']
    >
  >
  cli_refresh_credentials: Expect<
    Same<
      DeclaredColumns<DB['cli_refresh_credentials']>,
      SchemaColumns['cli_refresh_credentials']
    >
  >
  cli_refresh_sessions: Expect<
    Same<
      DeclaredColumns<DB['cli_refresh_sessions']>,
      SchemaColumns['cli_refresh_sessions']
    >
  >
  cli_session_authorities: Expect<
    Same<
      DeclaredColumns<DB['cli_session_authorities']>,
      SchemaColumns['cli_session_authorities']
    >
  >
  comment_anchor_results: Expect<
    Same<
      DeclaredColumns<DB['comment_anchor_results']>,
      SchemaColumns['comment_anchor_results']
    >
  >
  comment_anchors: Expect<
    Same<
      DeclaredColumns<DB['comment_anchors']>,
      SchemaColumns['comment_anchors']
    >
  >
  comment_messages: Expect<
    Same<
      DeclaredColumns<DB['comment_messages']>,
      SchemaColumns['comment_messages']
    >
  >
  comment_post_windows: Expect<
    Same<
      DeclaredColumns<DB['comment_post_windows']>,
      SchemaColumns['comment_post_windows']
    >
  >
  comment_threads: Expect<
    Same<
      DeclaredColumns<DB['comment_threads']>,
      SchemaColumns['comment_threads']
    >
  >
  container_slack_channels: Expect<
    Same<
      DeclaredColumns<DB['container_slack_channels']>,
      SchemaColumns['container_slack_channels']
    >
  >
  create_requests: Expect<
    Same<
      DeclaredColumns<DB['create_requests']>,
      SchemaColumns['create_requests']
    >
  >
  deviceCode: Expect<
    Same<DeclaredColumns<DB['deviceCode']>, SchemaColumns['deviceCode']>
  >
  file_backups: Expect<
    Same<DeclaredColumns<DB['file_backups']>, SchemaColumns['file_backups']>
  >
  first_post_analytics: Expect<
    Same<
      DeclaredColumns<DB['first_post_analytics']>,
      SchemaColumns['first_post_analytics']
    >
  >
  jwks: Expect<Same<DeclaredColumns<DB['jwks']>, SchemaColumns['jwks']>>
  link_abuse_judgment_gates: Expect<
    Same<
      DeclaredColumns<DB['link_abuse_judgment_gates']>,
      SchemaColumns['link_abuse_judgment_gates']
    >
  >
  link_abuse_judgments: Expect<
    Same<
      DeclaredColumns<DB['link_abuse_judgments']>,
      SchemaColumns['link_abuse_judgments']
    >
  >
  link_publication_attempts: Expect<
    Same<
      DeclaredColumns<DB['link_publication_attempts']>,
      SchemaColumns['link_publication_attempts']
    >
  >
  link_publications: Expect<
    Same<
      DeclaredColumns<DB['link_publications']>,
      SchemaColumns['link_publications']
    >
  >
  meetings: Expect<
    Same<DeclaredColumns<DB['meetings']>, SchemaColumns['meetings']>
  >
  mcp_artifact_posts: Expect<
    Same<
      DeclaredColumns<DB['mcp_artifact_posts']>,
      SchemaColumns['mcp_artifact_posts']
    >
  >
  mcp_read_only_connections: Expect<
    Same<
      DeclaredColumns<DB['mcp_read_only_connections']>,
      SchemaColumns['mcp_read_only_connections']
    >
  >
  oauthAccessToken: Expect<
    Same<
      DeclaredColumns<DB['oauthAccessToken']>,
      SchemaColumns['oauthAccessToken']
    >
  >
  oauthClient: Expect<
    Same<DeclaredColumns<DB['oauthClient']>, SchemaColumns['oauthClient']>
  >
  oauthClientAssertion: Expect<
    Same<
      DeclaredColumns<DB['oauthClientAssertion']>,
      SchemaColumns['oauthClientAssertion']
    >
  >
  oauthClientResource: Expect<
    Same<
      DeclaredColumns<DB['oauthClientResource']>,
      SchemaColumns['oauthClientResource']
    >
  >
  oauthConsent: Expect<
    Same<DeclaredColumns<DB['oauthConsent']>, SchemaColumns['oauthConsent']>
  >
  oauthRefreshToken: Expect<
    Same<
      DeclaredColumns<DB['oauthRefreshToken']>,
      SchemaColumns['oauthRefreshToken']
    >
  >
  oauthResource: Expect<
    Same<DeclaredColumns<DB['oauthResource']>, SchemaColumns['oauthResource']>
  >
  pending_signup_analytics: Expect<
    Same<
      DeclaredColumns<DB['pending_signup_analytics']>,
      SchemaColumns['pending_signup_analytics']
    >
  >
  project_members: Expect<
    Same<
      DeclaredColumns<DB['project_members']>,
      SchemaColumns['project_members']
    >
  >
  project_pins: Expect<
    Same<DeclaredColumns<DB['project_pins']>, SchemaColumns['project_pins']>
  >
  project_share_defaults: Expect<
    Same<
      DeclaredColumns<DB['project_share_defaults']>,
      SchemaColumns['project_share_defaults']
    >
  >
  publisher_clients: Expect<
    Same<
      DeclaredColumns<DB['publisher_clients']>,
      SchemaColumns['publisher_clients']
    >
  >
  app_installations: Expect<
    Same<
      DeclaredColumns<DB['app_installations']>,
      SchemaColumns['app_installations']
    >
  >
  publisher_destinations: Expect<
    Same<
      DeclaredColumns<DB['publisher_destinations']>,
      SchemaColumns['publisher_destinations']
    >
  >
  sandbox_token_uses: Expect<
    Same<
      DeclaredColumns<DB['sandbox_token_uses']>,
      SchemaColumns['sandbox_token_uses']
    >
  >
  search_actor_daily_usage: Expect<
    Same<
      DeclaredColumns<DB['search_actor_daily_usage']>,
      SchemaColumns['search_actor_daily_usage']
    >
  >
  search_index_changes: Expect<
    Same<
      DeclaredColumns<DB['search_index_changes']>,
      SchemaColumns['search_index_changes']
    >
  >
  search_index_policy_changes: Expect<
    Same<
      DeclaredColumns<DB['search_index_policy_changes']>,
      SchemaColumns['search_index_policy_changes']
    >
  >
  search_index_ready: Expect<
    Same<
      DeclaredColumns<DB['search_index_ready']>,
      SchemaColumns['search_index_ready']
    >
  >
  search_index_rebuilds: Expect<
    Same<
      DeclaredColumns<DB['search_index_rebuilds']>,
      SchemaColumns['search_index_rebuilds']
    >
  >
  search_index_workspace_rebuilds: Expect<
    Same<
      DeclaredColumns<DB['search_index_workspace_rebuilds']>,
      SchemaColumns['search_index_workspace_rebuilds']
    >
  >
  search_index_workspaces: Expect<
    Same<
      DeclaredColumns<DB['search_index_workspaces']>,
      SchemaColumns['search_index_workspaces']
    >
  >
  search_logs: Expect<
    Same<DeclaredColumns<DB['search_logs']>, SchemaColumns['search_logs']>
  >
  search_opens: Expect<
    Same<DeclaredColumns<DB['search_opens']>, SchemaColumns['search_opens']>
  >
  search_owner_workspaces: Expect<
    Same<
      DeclaredColumns<DB['search_owner_workspaces']>,
      SchemaColumns['search_owner_workspaces']
    >
  >
  search_workspace_daily_usage: Expect<
    Same<
      DeclaredColumns<DB['search_workspace_daily_usage']>,
      SchemaColumns['search_workspace_daily_usage']
    >
  >
  security_deception_delivery_control: Expect<
    Same<
      DeclaredColumns<DB['security_deception_delivery_control']>,
      SchemaColumns['security_deception_delivery_control']
    >
  >
  security_deception_signals: Expect<
    Same<
      DeclaredColumns<DB['security_deception_signals']>,
      SchemaColumns['security_deception_signals']
    >
  >
  sessions: Expect<
    Same<DeclaredColumns<DB['sessions']>, SchemaColumns['sessions']>
  >
  shareable_grants: Expect<
    Same<
      DeclaredColumns<DB['shareable_grants']>,
      SchemaColumns['shareable_grants']
    >
  >
  shareable_viewer_recency: Expect<
    Same<
      DeclaredColumns<DB['shareable_viewer_recency']>,
      SchemaColumns['shareable_viewer_recency']
    >
  >
  shareables: Expect<
    Same<DeclaredColumns<DB['shareables']>, SchemaColumns['shareables']>
  >
  sign_in_events: Expect<
    Same<DeclaredColumns<DB['sign_in_events']>, SchemaColumns['sign_in_events']>
  >
  skill_early_access_requests: Expect<
    Same<
      DeclaredColumns<DB['skill_early_access_requests']>,
      SchemaColumns['skill_early_access_requests']
    >
  >
  skill_early_access_submit_windows: Expect<
    Same<
      DeclaredColumns<DB['skill_early_access_submit_windows']>,
      SchemaColumns['skill_early_access_submit_windows']
    >
  >
  skill_maintainers: Expect<
    Same<
      DeclaredColumns<DB['skill_maintainers']>,
      SchemaColumns['skill_maintainers']
    >
  >
  slack_notification_outbox: Expect<
    Same<
      DeclaredColumns<DB['slack_notification_outbox']>,
      SchemaColumns['slack_notification_outbox']
    >
  >
  slack_notify_nonces: Expect<
    Same<
      DeclaredColumns<DB['slack_notify_nonces']>,
      SchemaColumns['slack_notify_nonces']
    >
  >
  slack_user_links: Expect<
    Same<
      DeclaredColumns<DB['slack_user_links']>,
      SchemaColumns['slack_user_links']
    >
  >
  slack_workspaces: Expect<
    Same<
      DeclaredColumns<DB['slack_workspaces']>,
      SchemaColumns['slack_workspaces']
    >
  >
  users: Expect<Same<DeclaredColumns<DB['users']>, SchemaColumns['users']>>
  verifications: Expect<
    Same<DeclaredColumns<DB['verifications']>, SchemaColumns['verifications']>
  >
  version_files: Expect<
    Same<DeclaredColumns<DB['version_files']>, SchemaColumns['version_files']>
  >
  version_retention_tombstones: Expect<
    Same<
      DeclaredColumns<DB['version_retention_tombstones']>,
      SchemaColumns['version_retention_tombstones']
    >
  >
  versions: Expect<
    Same<DeclaredColumns<DB['versions']>, SchemaColumns['versions']>
  >
  workspace_domain_claims: Expect<
    Same<
      DeclaredColumns<DB['workspace_domain_claims']>,
      SchemaColumns['workspace_domain_claims']
    >
  >
  workspace_feature_grants: Expect<
    Same<
      DeclaredColumns<DB['workspace_feature_grants']>,
      SchemaColumns['workspace_feature_grants']
    >
  >
  workspace_members: Expect<
    Same<
      DeclaredColumns<DB['workspace_members']>,
      SchemaColumns['workspace_members']
    >
  >
  workspace_migration_wait_alert_state: Expect<
    Same<
      DeclaredColumns<DB['workspace_migration_wait_alert_state']>,
      SchemaColumns['workspace_migration_wait_alert_state']
    >
  >
  workspace_migration_waits: Expect<
    Same<
      DeclaredColumns<DB['workspace_migration_waits']>,
      SchemaColumns['workspace_migration_waits']
    >
  >
  workspace_storage_daily_usage: Expect<
    Same<
      DeclaredColumns<DB['workspace_storage_daily_usage']>,
      SchemaColumns['workspace_storage_daily_usage']
    >
  >
  workspaces: Expect<
    Same<DeclaredColumns<DB['workspaces']>, SchemaColumns['workspaces']>
  >
}
