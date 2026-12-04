-- ════════════════════════════════════════════════════════════════
-- Artifact Share - D1 schema (declarative source / human reference)
-- ════════════════════════════════════════════════════════════════
--
-- Source of truth: this file describes the *desired* database state.
-- Migration files remain the ordered history. The 0055 clean rebuild v2 is a
-- no-op migration marker; its actual production schema change is performed by
-- the dated operations runbook, then future migrations continue from there.
--
-- Conventions:
--   * Column names are snake_case. Kysely + CamelCasePlugin maps
--     them to camelCase at the application layer.
--   * Datetimes are stored as TEXT (ISO 8601, UTC, "Z"-suffixed).
--   * Booleans are INTEGER (0/1); SQLite has no native boolean.
--   * Every row in workspace-scoped tables MUST be filtered by
--     `workspace_id` at the query layer (server-derived).
--
-- ════════════════════════════════════════════════════════════════

PRAGMA foreign_keys = ON;

-- ────────────────────────────────────────────────
-- workspaces
-- ────────────────────────────────────────────────
-- Multi-tenancy boundary. Hosted-domain (`hd`) Google Workspaces
-- map 1:1 to a row; personal Gmail accounts get an individual
-- workspace with hd = NULL and name like "<email>'s workspace".

CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY,                  -- nanoid
  hd          TEXT UNIQUE,                       -- Google Workspace domain (NULL for personal)
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL,                     -- ISO 8601 UTC
  plan                  TEXT NOT NULL DEFAULT 'free',
  self_upload_enabled   INTEGER NOT NULL DEFAULT 1,
  storage_used_bytes    INTEGER NOT NULL DEFAULT 0,
  storage_updated_at    TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z',
  ms_tenant_id                TEXT,
  email_domain                TEXT,
  stripe_customer_id          TEXT,
  stripe_subscription_id      TEXT,
  stripe_subscription_status  TEXT NOT NULL DEFAULT 'none',
  link_sharing_enabled        INTEGER NOT NULL DEFAULT 0
                              CHECK (link_sharing_enabled IN (0, 1)),
  link_expiry_default_days    INTEGER
                              DEFAULT 30
                              CHECK (
                                link_expiry_default_days IS NULL
                                OR (link_expiry_default_days BETWEEN 1 AND 365)
                              ),
  -- This legacy DB fallback stays aligned with migration 0067. Product
  -- workspace inserts explicitly use 30 / NULL as the starting policy.
  link_expiry_max_days        INTEGER
                              DEFAULT 90
                              CHECK (
                                link_expiry_max_days IS NULL
                                OR (
                                  link_expiry_max_days BETWEEN 1 AND 365
                                  AND link_expiry_default_days IS NOT NULL
                                  AND link_expiry_default_days <= link_expiry_max_days
                                )
                              ),
  stripe_sync_token           TEXT,                        -- changed by every subscription sync
  checkout_lease_token        TEXT,                        -- one Checkout creation at a time
  checkout_lease_expires_at   TEXT
);

CREATE TRIGGER workspaces_plan_known_insert
BEFORE INSERT ON workspaces
WHEN NEW.plan NOT IN ('free', 'plus', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.plan must be free, plus or team');
END;

CREATE TRIGGER workspaces_plan_known_update
BEFORE UPDATE OF plan ON workspaces
WHEN NEW.plan NOT IN ('free', 'plus', 'team')
BEGIN
  SELECT RAISE(ABORT, 'workspaces.plan must be free, plus or team');
END;
CREATE UNIQUE INDEX workspaces_ms_tenant_id
  ON workspaces(ms_tenant_id);
CREATE UNIQUE INDEX workspaces_stripe_customer_id
  ON workspaces(stripe_customer_id);
CREATE UNIQUE INDEX workspaces_stripe_subscription_id
  ON workspaces(stripe_subscription_id);

CREATE TABLE workspace_domain_claims (
  domain             TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source             TEXT NOT NULL CHECK (source IN ('google_hd', 'microsoft_verified_domain')),
  provider_tenant_id TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX workspace_domain_claims_workspace_id
  ON workspace_domain_claims(workspace_id);

-- ────────────────────────────────────────────────
-- users (better-auth standard + Artifact Share extensions)
-- ────────────────────────────────────────────────

CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  email_verified  INTEGER NOT NULL DEFAULT 0,    -- 0 / 1
  name            TEXT,
  image           TEXT,                          -- Google profile picture URL
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  -- ↓ Artifact Share extensions
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id),
  locale          TEXT,
  -- 'human' | 'bot'. Bots are workspace-scoped automation members whose only
  -- credentials are restricted agent-preset CLI families. Immutable after
  -- creation (users_kind_immutable trigger).
  kind            TEXT NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'bot')),
  -- Stop time for bot users (soft stop; the row is never deleted). Always
  -- NULL for humans.
  bot_stopped_at  TEXT,
  oauth_token_version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX users_workspace_id ON users(workspace_id);
CREATE INDEX users_email_lower ON users(lower(email));
-- Active bots only: a stopped bot releases its name for reuse.
CREATE UNIQUE INDEX users_active_bot_name
  ON users(workspace_id, name)
  WHERE kind = 'bot' AND bot_stopped_at IS NULL;

-- kind is fixed at creation; flipping a credentialed human to 'bot' (or back)
-- via direct SQL would fabricate states the application never creates.
CREATE TRIGGER users_kind_immutable
BEFORE UPDATE OF kind ON users
WHEN OLD.kind <> NEW.kind
BEGIN
  SELECT RAISE(ABORT, 'users.kind is immutable');
END;

CREATE TABLE workspace_members (
  workspace_id          TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                  TEXT NOT NULL DEFAULT 'member'
                        CHECK (role IN ('owner', 'admin', 'member')),
  status                TEXT NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'removed')),
  first_contributed_at  TEXT,
  last_contributed_at   TEXT,
  removed_at            TEXT,
  removed_by            TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user ON workspace_members(user_id, status);
CREATE INDEX workspace_members_workspace_status ON workspace_members(workspace_id, status);
CREATE UNIQUE INDEX workspace_members_single_owner
  ON workspace_members(workspace_id) WHERE role = 'owner';

CREATE TABLE contributor_slot_reservations (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX contributor_slot_reservations_member
  ON contributor_slot_reservations(workspace_id, user_id, expires_at);

CREATE TABLE workspace_migration_waits (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_workspace_id  TEXT NOT NULL,
  target_workspace_id  TEXT NOT NULL,
  reason_codes         TEXT NOT NULL
                       CHECK (json_valid(reason_codes) AND json_type(reason_codes) = 'array'),
  generation           INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
  first_detected_at    TEXT NOT NULL,
  last_detected_at     TEXT NOT NULL,
  resolved_at          TEXT,
  UNIQUE (user_id, target_workspace_id)
);
CREATE INDEX workspace_migration_waits_active
  ON workspace_migration_waits(resolved_at, last_detected_at DESC);

CREATE TABLE workspace_migration_wait_alert_state (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  revision    INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at  TEXT NOT NULL,
  lease_until TEXT NOT NULL
);
INSERT INTO workspace_migration_wait_alert_state (id, revision, updated_at, lease_until)
VALUES (1, 0, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z');

-- ────────────────────────────────────────────────
-- billing (Stripe)
-- ────────────────────────────────────────────────

CREATE TABLE billing_webhook_events (
  stripe_event_id TEXT PRIMARY KEY,
  event_type      TEXT NOT NULL,
  received_at     TEXT NOT NULL,
  processed_at    TEXT,
  error           TEXT
);

CREATE TABLE workspace_storage_daily_usage (
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date                TEXT NOT NULL,            -- 'YYYY-MM-DD' (UTC)
  used_bytes          INTEGER NOT NULL,
  included_bytes      INTEGER NOT NULL,
  billable_overage_gb REAL NOT NULL,
  PRIMARY KEY (workspace_id, date)
);

CREATE TABLE billing_overage_charges (
  workspace_id           TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  month                  TEXT NOT NULL,           -- 'YYYY-MM' (UTC)
  overage_gb_month       INTEGER NOT NULL,
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  stripe_invoice_item_id TEXT,
  stripe_invoice_id      TEXT,
  created_at             TEXT NOT NULL,
  processed_at           TEXT,
  PRIMARY KEY (workspace_id, month)
);

-- ────────────────────────────────────────────────
-- artifact_containers
-- ────────────────────────────────────────────────

CREATE TABLE artifact_containers (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('inbox', 'project')),
  owner_user_id   TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_by_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  archived_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  base_visibility TEXT NOT NULL DEFAULT 'workspace'                                     -- project の公開範囲のベース (kind=project のみ使用)
    CHECK (base_visibility IN ('workspace', 'private')),
  workspace_default_role TEXT NOT NULL DEFAULT 'contributor'                            -- base_visibility='workspace' のとき、関係者でない社内のメンバーのロール
    CHECK (workspace_default_role IN ('viewer', 'contributor')),
  CHECK (
    (kind = 'inbox' AND owner_user_id IS NOT NULL) OR
    (kind = 'project')
  )
);
CREATE INDEX artifact_containers_workspace_kind_updated
  ON artifact_containers(workspace_id, kind, archived_at, updated_at DESC);
CREATE UNIQUE INDEX artifact_containers_active_project_name_unique
  ON artifact_containers(workspace_id, name COLLATE NOCASE)
  WHERE kind = 'project' AND archived_at IS NULL;
CREATE UNIQUE INDEX artifact_containers_one_inbox_per_owner
  ON artifact_containers(workspace_id, owner_user_id)
  WHERE kind = 'inbox';

CREATE TABLE project_share_defaults (
  id                    TEXT PRIMARY KEY,
  project_container_id  TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  email                 TEXT NOT NULL,
  role                  TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'contributor', 'manager')),
  display_name          TEXT,
  created_by_id         TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  UNIQUE (project_container_id, email)
);
CREATE INDEX project_share_defaults_email
  ON project_share_defaults(email);
CREATE TRIGGER project_share_defaults_project_only_insert
BEFORE INSERT ON project_share_defaults
WHEN NOT EXISTS (
  SELECT 1
  FROM artifact_containers
  WHERE id = NEW.project_container_id
    AND kind = 'project'
)
BEGIN
  SELECT RAISE(ABORT, 'project_share_defaults requires project container');
END;
CREATE TRIGGER project_share_defaults_project_only_update
BEFORE UPDATE OF project_container_id ON project_share_defaults
WHEN NOT EXISTS (
  SELECT 1
  FROM artifact_containers
  WHERE id = NEW.project_container_id
    AND kind = 'project'
)
BEGIN
  SELECT RAISE(ABORT, 'project_share_defaults requires project container');
END;

CREATE TABLE project_members (
  container_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (container_id, user_id)
);
CREATE INDEX project_members_user ON project_members(user_id);
CREATE TRIGGER project_members_project_only_insert
BEFORE INSERT ON project_members
WHEN NOT EXISTS (SELECT 1 FROM artifact_containers WHERE id = NEW.container_id AND kind = 'project')
BEGIN SELECT RAISE(ABORT, 'project_members requires project container'); END;
CREATE TRIGGER project_members_project_only_update
BEFORE UPDATE OF container_id ON project_members
WHEN NOT EXISTS (SELECT 1 FROM artifact_containers WHERE id = NEW.container_id AND kind = 'project')
BEGIN SELECT RAISE(ABORT, 'project_members requires project container'); END;

-- ────────────────────────────────────────────────
-- accounts (better-auth standard)
-- Provider linkage. Token columns remain nullable for better-auth
-- compatibility, but Artifact Share does not write OAuth tokens.
-- ────────────────────────────────────────────────

CREATE TABLE accounts (
  id                        TEXT PRIMARY KEY,
  user_id                   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id               TEXT NOT NULL,
  account_id                TEXT NOT NULL,        -- provider's durable account id
  access_token              TEXT,
  access_token_expires_at   TEXT,
  refresh_token             TEXT,
  refresh_token_expires_at  TEXT,
  id_token                  TEXT,
  scope                     TEXT,
  password                  TEXT,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  UNIQUE (provider_id, account_id)
);
CREATE INDEX accounts_user_id ON accounts(user_id);

-- ────────────────────────────────────────────────
-- sessions (better-auth standard)
-- ────────────────────────────────────────────────

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token       TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  ip_address  TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX sessions_user_id ON sessions(user_id);

-- ────────────────────────────────────────────────
-- cli_refresh_credentials
-- CLI profile credentials that can mint a new session token. The plaintext
-- credential is returned only at issue time; the database stores a hash.
-- ────────────────────────────────────────────────

CREATE TABLE cli_refresh_credentials (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  expires_at    TEXT NOT NULL,
  revoked_at    TEXT,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT,
  family_id     TEXT,
  replaced_by_id TEXT,
  rotation_request_hash TEXT,
  rotation_retry_until TEXT,
  rotation_session_id TEXT,
  device_name TEXT,
  device_id TEXT,
  revocation_batch_id TEXT
);
CREATE INDEX cli_refresh_credentials_user_id ON cli_refresh_credentials(user_id);
CREATE INDEX cli_refresh_credentials_family_id ON cli_refresh_credentials(family_id);
CREATE INDEX cli_refresh_credentials_rotation_retry_until
  ON cli_refresh_credentials(rotation_retry_until)
  WHERE rotation_request_hash IS NOT NULL
    AND revoked_at IS NOT NULL;
CREATE TABLE cli_refresh_sessions (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES cli_refresh_credentials(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  PRIMARY KEY (session_id, family_id)
);
CREATE INDEX cli_refresh_sessions_family_id ON cli_refresh_sessions(family_id);

CREATE TABLE agent_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, workspace_id)
);
CREATE TABLE publisher_clients (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100 AND name = trim(name)),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, workspace_id, name)
);
CREATE INDEX publisher_clients_workspace_id ON publisher_clients(workspace_id);
CREATE TABLE cli_family_authorities (
  family_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preset TEXT NOT NULL CHECK (preset IN ('unrestricted', 'agent', 'publisher')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id TEXT REFERENCES artifact_containers(id) ON DELETE RESTRICT,
  project_name_snapshot TEXT,
  publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT,
  agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  bridge_authority_id TEXT REFERENCES bridge_authorities(id) ON DELETE RESTRICT,
  approved_at TEXT,
  device_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'superseded')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- project_id may be NULL for agent presets: project deletion detaches
  -- non-live agent authorities from the project (project_name_snapshot stays).
  CHECK ((preset = 'publisher' AND workspace_id IS NOT NULL AND publisher_client_id IS NOT NULL AND project_id IS NULL AND agent_profile_id IS NULL AND bridge_authority_id IS NULL AND project_name_snapshot IS NULL) OR (preset <> 'publisher' AND publisher_client_id IS NULL)),
  CHECK ((preset = 'unrestricted' AND workspace_id IS NULL AND project_id IS NULL AND agent_profile_id IS NULL) OR (preset = 'agent' AND workspace_id IS NOT NULL AND agent_profile_id IS NOT NULL) OR preset = 'publisher')
);
CREATE INDEX cli_family_authorities_user_id ON cli_family_authorities(user_id);
CREATE INDEX cli_family_authorities_agent_profile_id ON cli_family_authorities(agent_profile_id);
CREATE INDEX cli_family_authorities_bridge_authority_id
  ON cli_family_authorities(bridge_authority_id);

-- Bots only ever hold restricted agent-preset credential families.
CREATE TRIGGER cli_family_authorities_bot_agent_only_insert
BEFORE INSERT ON cli_family_authorities
WHEN NEW.preset <> 'agent'
  AND EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND kind = 'bot')
BEGIN
  SELECT RAISE(ABORT, 'bot users only allow agent preset authorities');
END;
CREATE TRIGGER cli_family_authorities_bot_agent_only_update
BEFORE UPDATE ON cli_family_authorities
WHEN NEW.preset <> 'agent'
  AND EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND kind = 'bot')
BEGIN
  SELECT RAISE(ABORT, 'bot users only allow agent preset authorities');
END;
CREATE TABLE cli_session_authorities (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  family_id TEXT REFERENCES cli_family_authorities(family_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bootstrap', 'family')),
  preset TEXT NOT NULL CHECK (preset IN ('unrestricted', 'agent', 'publisher')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id TEXT REFERENCES artifact_containers(id) ON DELETE RESTRICT,
  publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT,
  agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  expires_at TEXT,
  bearer_only INTEGER NOT NULL DEFAULT 1 CHECK (bearer_only IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK ((preset = 'publisher' AND workspace_id IS NOT NULL AND publisher_client_id IS NOT NULL AND project_id IS NULL AND agent_profile_id IS NULL) OR (preset <> 'publisher' AND publisher_client_id IS NULL)),
  CHECK ((kind = 'bootstrap' AND family_id IS NULL AND expires_at IS NOT NULL) OR (kind = 'family' AND family_id IS NOT NULL AND expires_at IS NULL))
);
CREATE INDEX cli_session_authorities_family_id ON cli_session_authorities(family_id);

CREATE TABLE bridge_authorities (
  id                       TEXT PRIMARY KEY,
  workspace_id             TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  bot_user_id              TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  agent_profile_id         TEXT NOT NULL UNIQUE REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  source_kind              TEXT NOT NULL,
  source_installation_id   TEXT NOT NULL,
  external_workspace_id    TEXT NOT NULL,
  fallback_project_id      TEXT REFERENCES artifact_containers(id) ON DELETE SET NULL,
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL,
  UNIQUE (workspace_id, source_kind, source_installation_id, external_workspace_id),
  CHECK (source_kind = trim(source_kind) AND length(source_kind) BETWEEN 1 AND 80),
  CHECK (source_installation_id = trim(source_installation_id) AND length(source_installation_id) BETWEEN 1 AND 200),
  CHECK (external_workspace_id = trim(external_workspace_id) AND length(external_workspace_id) BETWEEN 1 AND 200)
);
CREATE INDEX bridge_authorities_fallback_project_id
  ON bridge_authorities(fallback_project_id);

CREATE TABLE bridge_conversations (
  id                       TEXT PRIMARY KEY,
  bridge_authority_id      TEXT NOT NULL REFERENCES bridge_authorities(id) ON DELETE RESTRICT,
  project_id               TEXT NOT NULL UNIQUE REFERENCES artifact_containers(id) ON DELETE CASCADE,
  conversation_kind        TEXT NOT NULL CHECK (conversation_kind IN ('public_channel', 'private_channel')),
  conversation_name        TEXT,
  privacy_ceiling          TEXT NOT NULL CHECK (privacy_ceiling IN ('workspace', 'private')),
  privacy_epoch            INTEGER NOT NULL DEFAULT 0 CHECK (privacy_epoch IN (0, 1)),
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL,
  UNIQUE (id, bridge_authority_id)
);
CREATE INDEX bridge_conversations_authority_updated
  ON bridge_conversations(bridge_authority_id, updated_at DESC);

CREATE TRIGGER bridge_conversations_privacy_monotonic
BEFORE UPDATE OF privacy_ceiling, privacy_epoch ON bridge_conversations
WHEN (OLD.privacy_ceiling = 'private' AND NEW.privacy_ceiling <> 'private')
  OR NEW.privacy_epoch < OLD.privacy_epoch
BEGIN
  SELECT RAISE(ABORT, 'bridge conversation privacy cannot widen');
END;

CREATE TABLE bridge_conversation_ids (
  mapping_id                TEXT NOT NULL,
  bridge_authority_id       TEXT NOT NULL,
  external_conversation_id  TEXT NOT NULL,
  created_at                TEXT NOT NULL,
  PRIMARY KEY (bridge_authority_id, external_conversation_id),
  FOREIGN KEY (mapping_id, bridge_authority_id)
    REFERENCES bridge_conversations(id, bridge_authority_id) ON DELETE CASCADE
);
CREATE INDEX bridge_conversation_ids_mapping_id
  ON bridge_conversation_ids(mapping_id);

CREATE TABLE bridge_requests (
  bridge_authority_id       TEXT NOT NULL REFERENCES bridge_authorities(id) ON DELETE RESTRICT,
  request_id                TEXT NOT NULL,
  routing_class             TEXT NOT NULL CHECK (routing_class IN ('channel', 'dm')),
  conversation_ids_json     TEXT NOT NULL,
  mapping_id                TEXT REFERENCES bridge_conversations(id) ON DELETE SET NULL,
  requester_stable_id       TEXT NOT NULL,
  requester_verified_email  TEXT NOT NULL,
  stable_digest             TEXT,
  status                    TEXT NOT NULL CHECK (status IN ('binding', 'leased', 'completed')),
  lease_generation          TEXT,
  lease_expires_at          TEXT,
  result_artifact_id        TEXT, -- tombstone survives normal artifact deletion
  result_version_id         TEXT, -- tombstone survives normal version deletion
  mapping_created           INTEGER NOT NULL DEFAULT 0 CHECK (mapping_created IN (0, 1)),
  project_created           INTEGER NOT NULL DEFAULT 0 CHECK (project_created IN (0, 1)),
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  PRIMARY KEY (bridge_authority_id, request_id),
  UNIQUE (bridge_authority_id, request_id, lease_generation),
  CHECK (
    (status = 'binding' AND stable_digest IS NULL AND lease_generation IS NULL AND lease_expires_at IS NULL)
    OR (status = 'leased' AND stable_digest IS NOT NULL AND lease_generation IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status = 'completed' AND stable_digest IS NOT NULL AND lease_generation IS NOT NULL AND lease_expires_at IS NOT NULL AND result_artifact_id IS NOT NULL)
  )
);
CREATE INDEX bridge_requests_mapping_id ON bridge_requests(mapping_id);
CREATE INDEX bridge_requests_lease_expiry
  ON bridge_requests(status, lease_expires_at);

-- ────────────────────────────────────────────────
-- deviceCode (better-auth device authorization plugin)
-- Column names follow better-auth's default camelCase so the adapter's
-- generated SQL matches without a field mapping.
-- ────────────────────────────────────────────────

CREATE TABLE deviceCode (
  id               TEXT PRIMARY KEY,
  deviceCode       TEXT NOT NULL UNIQUE,
  userCode         TEXT NOT NULL UNIQUE,
  userId           TEXT REFERENCES users(id) ON DELETE CASCADE,
  expiresAt        TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied')),
  lastPolledAt     TEXT,
  pollingInterval  INTEGER,
  clientId         TEXT,
  scope            TEXT,
  preset           TEXT CHECK (preset IS NULL OR preset IN ('unrestricted', 'agent', 'publisher')),
  deviceName       TEXT,
  approvalNonce    TEXT,
  selectedProjectId TEXT,
  selectedPublisherClientId TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT,
  requestedProjectSelector TEXT CHECK (
    requestedProjectSelector IS NULL
    OR (
      requestedProjectSelector = trim(requestedProjectSelector)
      AND length(requestedProjectSelector) BETWEEN 1 AND 120
    )
  ),
  CHECK (preset IS 'publisher' OR selectedPublisherClientId IS NULL),
  CHECK (preset IS NOT 'publisher' OR (deviceName IS NOT NULL AND length(deviceName) BETWEEN 1 AND 100 AND selectedProjectId IS NULL AND requestedProjectSelector IS NULL))
);
CREATE INDEX deviceCode_userId ON deviceCode(userId);

-- ────────────────────────────────────────────────
-- verifications (better-auth standard)
-- Used for email verification flows, OAuth state storage, etc.
-- ────────────────────────────────────────────────

CREATE TABLE verifications (
  id          TEXT PRIMARY KEY,
  identifier  TEXT NOT NULL,
  value       TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX verifications_identifier ON verifications(identifier);

-- ────────────────────────────────────────────────
-- shareables / versions / version_files
-- Upload-first model. 1 share = 1 URL slug = 1 shareables row.
-- Each upload / update is a new versions row; current_version_id picks
-- the visible one. Artifact bodies are stored in R2.
-- ────────────────────────────────────────────────

CREATE TABLE shareables (
  id                         TEXT PRIMARY KEY,                                        -- DNS-safe nanoid (10 chars). /a/<id> と <id>.sandbox.artifactshare.com で兼用
  workspace_id               TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug                       TEXT,                                                    -- Phase 2 @handle/slug alias; NULL for now
  name                       TEXT NOT NULL,
  derived_title              TEXT,
  title_override             TEXT,
  description                TEXT,
  artifact_kind              TEXT NOT NULL,                                           -- markdown_page | html_page | static_site | spa | workspace_app
  visibility                 TEXT NOT NULL                                            -- private | workspace | project | link
    CHECK (visibility IN ('private', 'workspace', 'project', 'link')),
  current_version_id         TEXT,                                                    -- FK to versions.id, populated after publish
  view_count                 INTEGER NOT NULL DEFAULT 0,                              -- display counter; best-effort deduped by VIEW_DEDUP KV
  created_at                 TEXT NOT NULL,
  updated_at                 TEXT NOT NULL,
  last_accessed_at           TEXT,
  container_id               TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE SET NULL -- artifact_containers_no_delete_with_shareables prevents the SET NULL path
, link_expires_at TEXT, created_by_agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT, link_suspended_at TEXT, link_suspended_reason TEXT, retain_versions INTEGER CHECK (retain_versions IS NULL OR (typeof(retain_versions) = 'integer' AND retain_versions >= 1)), version_sequence INTEGER NOT NULL DEFAULT 0, created_by_publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT, assigned_publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT, activity_at TEXT NOT NULL DEFAULT '');
CREATE INDEX shareables_workspace_owner_created
  ON shareables(workspace_id, owner_user_id, created_at DESC);
CREATE UNIQUE INDEX shareables_workspace_slug
  ON shareables(workspace_id, slug) WHERE slug IS NOT NULL;
CREATE INDEX shareables_container_created
  ON shareables(container_id, created_at DESC);
CREATE INDEX shareables_container_updated
  ON shareables(container_id, updated_at DESC, id DESC);
CREATE INDEX shareables_workspace_owner_updated
  ON shareables(workspace_id, owner_user_id, updated_at DESC, id DESC);
CREATE INDEX shareables_workspace_updated
  ON shareables(workspace_id, updated_at DESC, id DESC);
CREATE INDEX shareables_workspace_visibility
  ON shareables(workspace_id, visibility);
CREATE INDEX shareables_created_by_agent_profile_id ON shareables(created_by_agent_profile_id);

CREATE TABLE anonymous_view_signals (
  id             TEXT PRIMARY KEY,
  shareable_id   TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  viewed_at      TEXT NOT NULL,
  referrer_host  TEXT,
  ad_click_param TEXT CHECK (
    ad_click_param IS NULL OR
    ad_click_param IN ('gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid', 'ttclid', 'twclid')
  )
);
CREATE INDEX anonymous_view_signals_shareable_viewed
  ON anonymous_view_signals(shareable_id, viewed_at);
CREATE INDEX anonymous_view_signals_viewed
  ON anonymous_view_signals(viewed_at);
CREATE INDEX anonymous_view_signals_workspace
  ON anonymous_view_signals(workspace_id);

CREATE TABLE link_abuse_judgment_gates (
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('automatic', 'manual')),
  expires_at   TEXT NOT NULL,
  PRIMARY KEY (shareable_id, kind)
);

CREATE TABLE link_abuse_judgments (
  id                 TEXT PRIMARY KEY,
  shareable_id       TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  trigger            TEXT NOT NULL CHECK (trigger IN ('view_spike', 'ad_click', 'publish_burst', 'manual')),
  risk               TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
  reason             TEXT NOT NULL,
  impersonated_brand TEXT,
  external_targets   TEXT NOT NULL,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  created_at         TEXT NOT NULL
);
CREATE INDEX link_abuse_judgments_shareable_created
  ON link_abuse_judgments(shareable_id, created_at DESC);

CREATE TRIGGER artifact_containers_no_delete_with_shareables
BEFORE DELETE ON artifact_containers
WHEN EXISTS (
  SELECT 1
  FROM shareables
  WHERE shareables.container_id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'artifact_containers with shareables cannot be deleted');
END;

CREATE TABLE shareable_grants (
  shareable_id  TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  granted_email TEXT NOT NULL,
  granted_at    TEXT NOT NULL,
  granted_by    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (shareable_id, granted_email)
);
CREATE INDEX idx_shareable_grants_email ON shareable_grants(granted_email);

CREATE TABLE link_publication_attempts (
  workspace_id   TEXT NOT NULL
                 REFERENCES workspaces(id) ON DELETE CASCADE,
  shareable_id   TEXT NOT NULL,
  published_at   TEXT NOT NULL,
  window_start   TEXT NOT NULL,
  daily_limit    INTEGER NOT NULL CHECK (daily_limit >= 0),
  limit_applies  INTEGER NOT NULL CHECK (limit_applies IN (0, 1)),
  consumed       INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
  requested_grants_present INTEGER NOT NULL DEFAULT 1
    CONSTRAINT link_publication_all_requested_grants_present
    CHECK (requested_grants_present = 1),
  PRIMARY KEY (workspace_id, shareable_id)
);

CREATE TRIGGER link_publication_attempt_must_be_consumed
BEFORE DELETE ON link_publication_attempts
WHEN OLD.consumed <> 1
BEGIN
  SELECT RAISE(ABORT, 'link publication mutation missing');
END;

CREATE TABLE link_publications (
  workspace_id        TEXT NOT NULL
                      REFERENCES workspaces(id) ON DELETE CASCADE,
  shareable_id        TEXT NOT NULL,
  latest_published_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, shareable_id)
);

CREATE INDEX link_publications_workspace_published
  ON link_publications(workspace_id, latest_published_at DESC, shareable_id);

CREATE INDEX link_publications_shareable_published
  ON link_publications(shareable_id, latest_published_at DESC);

CREATE TRIGGER link_publication_active_id_guard
BEFORE INSERT ON shareables
WHEN EXISTS (
  SELECT 1
  FROM link_publications AS publication
  WHERE publication.shareable_id = NEW.id
    AND publication.latest_published_at > strftime(
      '%Y-%m-%dT%H:%M:%fZ', NEW.created_at, '-24 hours'
    )
)
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: shareables.id');
END;

CREATE TRIGGER link_publication_consume_insert_attempt
AFTER INSERT ON shareables
WHEN NEW.visibility = 'link'
  AND EXISTS (SELECT 1 FROM link_publication_attempts WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id)
BEGIN
  INSERT INTO link_publications (workspace_id, shareable_id, latest_published_at)
  SELECT workspace_id, shareable_id, published_at
  FROM link_publication_attempts AS attempt
  WHERE attempt.workspace_id = NEW.workspace_id
    AND attempt.shareable_id = NEW.id
    AND (attempt.limit_applies = 0 OR (
      SELECT COUNT(*) FROM link_publications AS publication
      WHERE publication.workspace_id = attempt.workspace_id
        AND publication.latest_published_at > attempt.window_start
    ) < attempt.daily_limit)
  ON CONFLICT (workspace_id, shareable_id) DO UPDATE SET
    latest_published_at = MAX(link_publications.latest_published_at, excluded.latest_published_at);
  SELECT RAISE(ABORT, 'link publication quota exceeded') WHERE changes() = 0;
  UPDATE link_publication_attempts SET consumed = 1
  WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id;
END;

CREATE TRIGGER link_publication_consume_transition_attempt
AFTER UPDATE OF visibility ON shareables
WHEN OLD.visibility <> 'link' AND NEW.visibility = 'link'
  AND EXISTS (SELECT 1 FROM link_publication_attempts WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id)
BEGIN
  INSERT INTO link_publications (workspace_id, shareable_id, latest_published_at)
  SELECT workspace_id, shareable_id, published_at
  FROM link_publication_attempts AS attempt
  WHERE attempt.workspace_id = NEW.workspace_id
    AND attempt.shareable_id = NEW.id
    AND (attempt.limit_applies = 0 OR (
      SELECT COUNT(*) FROM link_publications AS publication
      WHERE publication.workspace_id = attempt.workspace_id
        AND publication.latest_published_at > attempt.window_start
    ) < attempt.daily_limit)
  ON CONFLICT (workspace_id, shareable_id) DO UPDATE SET
    latest_published_at = MAX(link_publications.latest_published_at, excluded.latest_published_at);
  SELECT RAISE(ABORT, 'link publication quota exceeded') WHERE changes() = 0;
  UPDATE link_publication_attempts SET consumed = 1
  WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id;
END;

CREATE TRIGGER link_publication_consume_link_update_attempt
AFTER UPDATE OF visibility ON shareables
WHEN OLD.visibility = 'link' AND NEW.visibility = 'link'
  AND EXISTS (SELECT 1 FROM link_publication_attempts WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id)
BEGIN
  UPDATE link_publication_attempts SET consumed = 1
  WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id;
END;

CREATE TRIGGER link_publication_record_insert_without_attempt
AFTER INSERT ON shareables
WHEN NEW.visibility = 'link'
  AND NOT EXISTS (SELECT 1 FROM link_publication_attempts WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id)
BEGIN
  INSERT INTO link_publications (workspace_id, shareable_id, latest_published_at)
  VALUES (NEW.workspace_id, NEW.id, NEW.created_at)
  ON CONFLICT (workspace_id, shareable_id) DO UPDATE SET
    latest_published_at = MAX(link_publications.latest_published_at, excluded.latest_published_at);
END;

CREATE TRIGGER link_publication_record_transition_without_attempt
AFTER UPDATE OF visibility ON shareables
WHEN OLD.visibility <> 'link' AND NEW.visibility = 'link'
  AND NOT EXISTS (SELECT 1 FROM link_publication_attempts WHERE workspace_id = NEW.workspace_id AND shareable_id = NEW.id)
BEGIN
  INSERT INTO link_publications (workspace_id, shareable_id, latest_published_at)
  VALUES (NEW.workspace_id, NEW.id, NEW.updated_at)
  ON CONFLICT (workspace_id, shareable_id) DO UPDATE SET
    latest_published_at = MAX(link_publications.latest_published_at, excluded.latest_published_at);
END;

CREATE TABLE access_requests (
  id                    TEXT PRIMARY KEY,
  shareable_id          TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  requester_user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  handler_user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
  status                TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  resolved_by_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolution_scope      TEXT CHECK (resolution_scope IS NULL OR resolution_scope IN ('artifact', 'project')),
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  resolved_at           TEXT,
  CHECK (
    (status = 'pending' AND resolved_by_user_id IS NULL AND resolution_scope IS NULL AND resolved_at IS NULL)
    OR
    (status IN ('approved', 'rejected') AND resolved_at IS NOT NULL)
  ),
  CHECK (status <> 'rejected' OR resolution_scope IS NULL),
  CHECK (status <> 'approved' OR resolution_scope IS NOT NULL)
);

CREATE UNIQUE INDEX access_requests_one_pending
  ON access_requests(shareable_id, requester_user_id)
  WHERE status = 'pending';
CREATE INDEX access_requests_requester_created
  ON access_requests(requester_user_id, created_at DESC, id DESC);
CREATE INDEX access_requests_shareable_pending
  ON access_requests(shareable_id, status, created_at, id);
CREATE INDEX access_requests_handler_pending
  ON access_requests(handler_user_id, status, created_at, id);

CREATE TABLE versions (
  number                    INTEGER,
  id                        TEXT PRIMARY KEY,                                         -- migration-generated hex or app-side nanoid
  shareable_id              TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  artifact_kind             TEXT NOT NULL,
  status                    TEXT NOT NULL,                                            -- uploading | scanning | published | blocked | failed
  entrypoint_path           TEXT NOT NULL,                                            -- /index.html or /note.md
  r2_key                    TEXT NOT NULL,
  size_bytes                INTEGER NOT NULL,
  sha256                    TEXT NOT NULL,
  fallback_to_index         INTEGER NOT NULL DEFAULT 0,                               -- 0 / 1
  created_by_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by_agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  created_at                TEXT NOT NULL,
  published_at              TEXT,
  label                     TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 80)
, created_by_publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT);
CREATE INDEX versions_shareable_id ON versions(shareable_id);
CREATE INDEX versions_r2_key ON versions(r2_key);
CREATE INDEX versions_created_by_agent_profile_id ON versions(created_by_agent_profile_id);

CREATE TABLE bridge_operations (
  id                         TEXT PRIMARY KEY,
  bridge_authority_id        TEXT NOT NULL,
  request_id                 TEXT NOT NULL,
  lease_generation           TEXT NOT NULL,
  operation                  TEXT NOT NULL CHECK (operation IN ('publish', 'append', 'update', 'set_visibility')),
  requester_stable_id        TEXT NOT NULL,
  requester_verified_email   TEXT NOT NULL,
  requester_display_name     TEXT,
  artifact_id                TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  version_id                 TEXT REFERENCES versions(id) ON DELETE CASCADE,
  created_at                 TEXT NOT NULL,
  UNIQUE (bridge_authority_id, request_id),
  FOREIGN KEY (bridge_authority_id, request_id, lease_generation)
    REFERENCES bridge_requests(bridge_authority_id, request_id, lease_generation) ON DELETE RESTRICT,
  CHECK ((operation = 'set_visibility') = (version_id IS NULL))
);
CREATE INDEX bridge_operations_artifact_created
  ON bridge_operations(artifact_id, created_at DESC);
CREATE UNIQUE INDEX bridge_operations_version_id
  ON bridge_operations(version_id) WHERE version_id IS NOT NULL;

CREATE TRIGGER bridge_operations_private_grant_insert
BEFORE INSERT ON bridge_operations
WHEN EXISTS (
  SELECT 1 FROM shareables
  WHERE id = NEW.artifact_id AND visibility = 'private'
)
AND NOT EXISTS (
  SELECT 1 FROM shareable_grants
  WHERE shareable_id = NEW.artifact_id
    AND lower(granted_email) = lower(NEW.requester_verified_email)
)
BEGIN
  SELECT RAISE(ABORT, 'private bridge artifact requires requester grant');
END;

CREATE TABLE bridge_dm_artifacts (
  artifact_id          TEXT PRIMARY KEY REFERENCES shareables(id) ON DELETE CASCADE,
  bridge_authority_id  TEXT NOT NULL REFERENCES bridge_authorities(id) ON DELETE RESTRICT,
  requester_stable_id  TEXT NOT NULL,
  created_at           TEXT NOT NULL
);
CREATE INDEX bridge_dm_artifacts_authority_requester
  ON bridge_dm_artifacts(bridge_authority_id, requester_stable_id);

-- ────────────────────────────────────────────────
-- version_files
-- static_site bundle のファイル一覧。1 version = 複数 row。
-- path は `/` 始まり。r2_key は送信時のフル key を保持し、継承したファイルでは旧バージョンの key を参照する。
-- scan_flags は {"warnings":[...]} 形式の JSON。
-- ────────────────────────────────────────────────

CREATE TABLE version_files (
  id          TEXT PRIMARY KEY,
  version_id  TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  r2_key      TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  scan_flags  TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (version_id, path)
);
CREATE INDEX idx_version_files_r2_key ON version_files(r2_key);
CREATE INDEX version_files_version_id ON version_files(version_id);

-- ────────────────────────────────────────────────
-- comments
-- ────────────────────────────────────────────────
-- comment_threads は成果物上の 1 会話。本文範囲に紐づく情報は
-- 後続の comment_anchors に分け、成果物全体コメントは anchor を持たない。

CREATE TABLE comment_threads (
  id              TEXT PRIMARY KEY,
  shareable_id    TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  status          TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  created_by_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resolved_by_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0)
);
CREATE INDEX comment_threads_shareable_status_updated
  ON comment_threads(shareable_id, status, updated_at DESC);

CREATE TABLE comment_messages (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
  body           TEXT NOT NULL,
  agent          TEXT CHECK(agent IS NULL OR length(agent) <= 30),
  created_by_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by_agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  client_mutation_id TEXT
                 CHECK (client_mutation_id IS NULL OR length(client_mutation_id) BETWEEN 1 AND 128),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX comment_messages_client_mutation
  ON comment_messages(created_by_id, client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;
CREATE INDEX comment_messages_thread_created
  ON comment_messages(thread_id, created_at ASC);
CREATE INDEX comment_messages_created_by_agent_profile_id ON comment_messages(created_by_agent_profile_id);

CREATE TABLE comment_anchors (
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL UNIQUE REFERENCES comment_threads(id) ON DELETE CASCADE,
  version_id    TEXT REFERENCES versions(id) ON DELETE SET NULL,
  target_path   TEXT NOT NULL,
  quoted_text   TEXT NOT NULL,
  locus_headings TEXT,
  locus_block_text TEXT,
  prefix_text   TEXT NOT NULL,
  suffix_text   TEXT NOT NULL,
  text_start    INTEGER NOT NULL,
  text_end      INTEGER NOT NULL,
  css_path      TEXT,
  selector_format TEXT CHECK (selector_format IS NULL OR selector_format IN ('normalized-v1', 'quote-v1')),
  text_hash TEXT,
  ambiguous_at_creation INTEGER CHECK (ambiguous_at_creation IS NULL OR ambiguous_at_creation IN (0, 1)),
  created_at    TEXT NOT NULL,
  -- PDF page comments: the page open when posting, on version_id. NULL is a
  -- text anchor; page rows keep empty text placeholders.
  page_number   INTEGER CHECK (page_number IS NULL OR (typeof(page_number) = 'integer' AND page_number BETWEEN 1 AND 100000))
);
CREATE INDEX comment_anchors_version_path
  ON comment_anchors(version_id, target_path);

-- ────────────────────────────────────────────────
-- shareable_viewer_recency
-- Current per-user recency for signed-in viewers. Anonymous viewers are not
-- listed here; their views only participate in the display view_count dedup.
-- ────────────────────────────────────────────────

CREATE TABLE shareable_viewer_recency (
  shareable_id         TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  viewer_user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_viewed_at      TEXT NOT NULL,
  last_viewed_at       TEXT NOT NULL,
  version_seen_through_at TEXT,
  comment_seen_through_at TEXT,
  effective_view_count INTEGER NOT NULL DEFAULT 0,
  viewed_title         TEXT,
  viewed_owner_name    TEXT,
  PRIMARY KEY (shareable_id, viewer_user_id)
);
CREATE INDEX shareable_viewer_recency_viewer_time
  ON shareable_viewer_recency(viewer_user_id, last_viewed_at DESC);
CREATE INDEX shareable_viewer_recency_shareable_time
  ON shareable_viewer_recency(shareable_id, last_viewed_at DESC, viewer_user_id DESC);

CREATE TABLE sandbox_token_uses (
  jti         TEXT PRIMARY KEY,
  expires_at  TEXT NOT NULL
);
CREATE INDEX sandbox_token_uses_expires_at ON sandbox_token_uses(expires_at);

-- ────────────────────────────────────────────────
-- Slack App Unfurl
-- ────────────────────────────────────────────────

CREATE TABLE slack_workspaces (
  id                    TEXT PRIMARY KEY,
  team_id               TEXT NOT NULL UNIQUE,
  team_name             TEXT NOT NULL,
  bot_user_id           TEXT NOT NULL,
  bot_token             TEXT NOT NULL,
  bot_scopes            TEXT,
  installed_by_user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  installed_at          TEXT NOT NULL,
  workspace_id          TEXT REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE INDEX slack_workspaces_workspace_id ON slack_workspaces(workspace_id);

CREATE TABLE slack_user_links (
  id                    TEXT PRIMARY KEY,
  slack_team_id         TEXT NOT NULL REFERENCES slack_workspaces(team_id) ON DELETE CASCADE,
  slack_user_id         TEXT NOT NULL,
  artifactshare_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_at             TEXT NOT NULL,
  UNIQUE (slack_team_id, slack_user_id)
);
CREATE INDEX slack_user_links_artifactshare_user_id
  ON slack_user_links(artifactshare_user_id);

CREATE TABLE container_slack_channels (
  container_id       TEXT PRIMARY KEY REFERENCES artifact_containers(id) ON DELETE CASCADE,
  webhook_url        TEXT NOT NULL,
  channel_id         TEXT NOT NULL,
  channel_name       TEXT NOT NULL,
  slack_team_id      TEXT NOT NULL,
  slack_team_name    TEXT NOT NULL,
  configuration_url   TEXT,
  created_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  last_error_at      TEXT,
  last_error_status  INTEGER,
  CHECK (
    (last_error_at IS NULL AND last_error_status IS NULL)
    OR (last_error_at IS NOT NULL AND last_error_status = 404)
  )
);
CREATE TRIGGER container_slack_channels_project_only_insert
BEFORE INSERT ON container_slack_channels
WHEN NOT EXISTS (SELECT 1 FROM artifact_containers WHERE id = NEW.container_id AND kind = 'project')
BEGIN SELECT RAISE(ABORT, 'container_slack_channels requires project container'); END;
CREATE TRIGGER container_slack_channels_project_only_update
BEFORE UPDATE OF container_id ON container_slack_channels
WHEN NOT EXISTS (SELECT 1 FROM artifact_containers WHERE id = NEW.container_id AND kind = 'project')
BEGIN SELECT RAISE(ABORT, 'container_slack_channels requires project container'); END;

CREATE TABLE slack_notify_nonces (nonce TEXT PRIMARY KEY, created_at TEXT NOT NULL);

CREATE TABLE slack_notification_outbox (
  id           TEXT PRIMARY KEY,
  container_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  shareable_id TEXT NOT NULL UNIQUE REFERENCES shareables(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  claimed_at   TEXT,
  claim_token  TEXT
);

-- ────────────────────────────────────────────────
-- OAuth 2.1 authorization server (@better-auth/oauth-provider) + JWT signing
-- keys (better-auth jwt plugin). Column names follow better-auth's default
-- camelCase so the adapter's generated SQL matches without a field mapping.
-- ────────────────────────────────────────────────

CREATE TABLE jwks (
  id          TEXT PRIMARY KEY,
  publicKey   TEXT NOT NULL,
  privateKey  TEXT NOT NULL,
  createdAt   TEXT NOT NULL,
  expiresAt   TEXT,
  alg TEXT,
  crv TEXT
);

CREATE TABLE oauthClient (
  id                       TEXT PRIMARY KEY,
  clientId                 TEXT NOT NULL UNIQUE,
  clientSecret             TEXT,
  disabled                 INTEGER,
  skipConsent              INTEGER,
  enableEndSession         INTEGER,
  subjectType              TEXT,
  scopes                   TEXT,
  userId                   TEXT REFERENCES users(id) ON DELETE CASCADE,
  createdAt                TEXT,
  updatedAt                TEXT,
  name                     TEXT,
  uri                      TEXT,
  icon                     TEXT,
  contacts                 TEXT,
  tos                      TEXT,
  policy                   TEXT,
  softwareId               TEXT,
  softwareVersion          TEXT,
  softwareStatement        TEXT,
  redirectUris             TEXT NOT NULL,
  postLogoutRedirectUris   TEXT,
  tokenEndpointAuthMethod  TEXT,
  grantTypes               TEXT,
  responseTypes            TEXT,
  public                   INTEGER,
  type                     TEXT,
  requirePKCE              INTEGER,
  referenceId              TEXT,
  metadata                 TEXT,
  clientDiscoveryId TEXT,
  clientCredentialsScopes TEXT,
  backchannelLogoutUri TEXT,
  backchannelLogoutSessionRequired INTEGER,
  applicationType TEXT,
  jwks TEXT,
  jwksUri TEXT,
  dpopBoundAccessTokens INTEGER
);
CREATE INDEX oauthClient_userId ON oauthClient(userId);

CREATE TABLE oauthRefreshToken (
  id           TEXT PRIMARY KEY,
  token        TEXT NOT NULL UNIQUE,
  clientId     TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  sessionId    TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  userId       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referenceId  TEXT,
  expiresAt    TEXT,
  createdAt    TEXT,
  revoked      TEXT,
  authTime     TEXT,
  scopes       TEXT NOT NULL,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  rotatedAt TEXT,
  rotationReplayResponse TEXT,
  rotationReplayExpiresAt TEXT,
  confirmation TEXT
);
CREATE INDEX oauthRefreshToken_clientId ON oauthRefreshToken(clientId);
CREATE INDEX oauthRefreshToken_sessionId ON oauthRefreshToken(sessionId);
CREATE INDEX oauthRefreshToken_userId ON oauthRefreshToken(userId);

CREATE TABLE oauthAccessToken (
  id           TEXT PRIMARY KEY,
  token        TEXT UNIQUE,
  clientId     TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  sessionId    TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  userId       TEXT REFERENCES users(id) ON DELETE CASCADE,
  referenceId  TEXT,
  refreshId    TEXT REFERENCES oauthRefreshToken(id) ON DELETE SET NULL,
  expiresAt    TEXT,
  createdAt    TEXT,
  scopes       TEXT NOT NULL,
  authorizationCodeId TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT,
  revoked TEXT,
  confirmation TEXT
);
CREATE INDEX oauthAccessToken_clientId ON oauthAccessToken(clientId);
CREATE INDEX oauthAccessToken_sessionId ON oauthAccessToken(sessionId);
CREATE INDEX oauthAccessToken_userId ON oauthAccessToken(userId);
CREATE INDEX oauthAccessToken_refreshId ON oauthAccessToken(refreshId);

CREATE TABLE oauthConsent (
  id           TEXT PRIMARY KEY,
  clientId     TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  userId       TEXT REFERENCES users(id) ON DELETE CASCADE,
  referenceId  TEXT,
  scopes       TEXT NOT NULL,
  createdAt    TEXT,
  updatedAt    TEXT,
  resources TEXT,
  requestedUserInfoClaims TEXT
);
CREATE INDEX oauthConsent_clientId ON oauthConsent(clientId);
CREATE INDEX oauthConsent_userId ON oauthConsent(userId);

CREATE TABLE mcp_artifact_posts (
  id            TEXT PRIMARY KEY,
  shareable_id  TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client_id     TEXT,
  action        TEXT NOT NULL CHECK (action IN ('publish', 'update')),
  content_hash  TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX mcp_artifact_posts_idempotency
  ON mcp_artifact_posts(user_id, content_hash);
CREATE INDEX mcp_artifact_posts_workspace
  ON mcp_artifact_posts(workspace_id, user_id, created_at);
CREATE INDEX mcp_artifact_posts_shareable
  ON mcp_artifact_posts(shareable_id);

CREATE TABLE pending_signup_analytics (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  method            TEXT NOT NULL CHECK (method IN ('google', 'microsoft', 'email')),
  workspace_created INTEGER NOT NULL CHECK (workspace_created IN (0, 1)),
  created_at        TEXT NOT NULL,
  claimed_at        TEXT,
  tracked_at        TEXT
);

CREATE TABLE first_post_analytics (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT,
  first_posted_at TEXT NOT NULL,
  CHECK (channel IS NULL OR channel IN ('web', 'cli', 'mcp'))
);

-- ────────────────────────────────────────────────
-- artifact_keys (CLI stable keys)
-- ────────────────────────────────────────────────
-- Stable-key index for CLI `publish --key`. One row maps
-- (owner, destination container, key) to the shareable it updates, so CI can
-- re-publish without storing artifact IDs. Rows cascade away with the
-- shareable; keys do not follow a shareable when it moves to another container.
CREATE TABLE artifact_keys (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  container_id   TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  stable_key     TEXT NOT NULL,
  shareable_id   TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (owner_user_id, container_id, stable_key)
);

-- Cascade cleanup and "which keys point here" lookups by shareable.
CREATE INDEX artifact_keys_shareable ON artifact_keys(shareable_id);

-- ────────────────────────────────────────────────
-- api_tokens (CI / non-interactive CLI auth)
-- ────────────────────────────────────────────────
-- Long-lived bearer tokens issued from the settings UI. Plaintext is shown once
-- at creation; only SHA-256 hex hashes are stored. Revocation is explicit only.
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX api_tokens_user_id ON api_tokens(user_id);

-- API tokens bypass the CLI authority resolver in the auth middleware, so the
-- database is the only guard that keeps bots off the unrestricted API-token
-- path.
CREATE TRIGGER api_tokens_reject_bot_insert
BEFORE INSERT ON api_tokens
WHEN EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND kind = 'bot')
BEGIN
  SELECT RAISE(ABORT, 'api tokens are not available to bot users');
END;
CREATE TRIGGER api_tokens_reject_bot_update
BEFORE UPDATE ON api_tokens
WHEN EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND kind = 'bot')
BEGIN
  SELECT RAISE(ABORT, 'api tokens are not available to bot users');
END;

-- ────────────────────────────────────────────────
-- audit_events (workspace audit log)
-- ────────────────────────────────────────────────
-- General audit log for workspace operations. actor_user_id is the only FK;
-- subject fields are stored as values so records survive subject removal.
CREATE TABLE audit_events (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL,
  actor_user_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  action         TEXT NOT NULL,
  subject_type   TEXT NOT NULL,
  subject_id     TEXT NOT NULL,
  detail         TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX audit_events_workspace_created ON audit_events(workspace_id, created_at DESC);
CREATE INDEX audit_events_workspace_actor_action_created
  ON audit_events(workspace_id, actor_user_id, action, created_at DESC, id DESC);

CREATE TRIGGER access_requests_audit_created
AFTER INSERT ON access_requests
WHEN NEW.status = 'pending'
BEGIN
  INSERT INTO audit_events (
    id,
    workspace_id,
    actor_user_id,
    action,
    subject_type,
    subject_id,
    detail,
    created_at
  )
  SELECT
    'access-request-created:' || NEW.id,
    s.workspace_id,
    requester.id,
    'access_request.created',
    'access_request',
    NEW.id,
    json_object(
      'access_request_id', NEW.id,
      'artifact_id', s.id,
      'artifact_title', coalesce(s.title_override, s.derived_title, s.name),
      'project_id', CASE WHEN c.kind = 'project' THEN c.id END,
      'project_name', CASE WHEN c.kind = 'project' THEN c.name END,
      'requester_id', requester.id,
      'requester_name', requester.name,
      'requester_email', requester.email,
      'handler_id', handler.id,
      'handler_name', handler.name,
      'handler_email', handler.email,
      'actor_id', requester.id,
      'actor_name', requester.name,
      'actor_email', requester.email
    ),
    NEW.created_at
  FROM shareables s
  LEFT JOIN artifact_containers c ON c.id = s.container_id
  JOIN users requester ON requester.id = NEW.requester_user_id
  JOIN users handler ON handler.id = NEW.handler_user_id
  WHERE s.id = NEW.shareable_id;
END;

CREATE TRIGGER access_requests_audit_resolved
AFTER UPDATE OF status ON access_requests
WHEN OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected')
BEGIN
  INSERT INTO audit_events (
    id,
    workspace_id,
    actor_user_id,
    action,
    subject_type,
    subject_id,
    detail,
    created_at
  )
  SELECT
    'access-request-decision:' || NEW.id,
    s.workspace_id,
    actor.id,
    CASE
      WHEN NEW.status = 'approved' THEN 'access_request.approved'
      ELSE 'access_request.rejected'
    END,
    'access_request',
    NEW.id,
    json_object(
      'access_request_id', NEW.id,
      'artifact_id', s.id,
      'artifact_title', coalesce(s.title_override, s.derived_title, s.name),
      'project_id', CASE WHEN c.kind = 'project' THEN c.id END,
      'project_name', CASE WHEN c.kind = 'project' THEN c.name END,
      'requester_id', requester.id,
      'requester_name', requester.name,
      'requester_email', requester.email,
      'handler_id', handler.id,
      'handler_name', handler.name,
      'handler_email', handler.email,
      'actor_id', actor.id,
      'actor_name', actor.name,
      'actor_email', actor.email,
      'resolution_scope', NEW.resolution_scope,
      'decision_status', NEW.status
    ),
    coalesce(NEW.resolved_at, NEW.updated_at)
  FROM shareables s
  LEFT JOIN artifact_containers c ON c.id = s.container_id
  JOIN users requester ON requester.id = NEW.requester_user_id
  JOIN users handler ON handler.id = NEW.handler_user_id
  JOIN users actor ON actor.id = NEW.resolved_by_user_id
  WHERE s.id = NEW.shareable_id;
END;

-- Durable security attribution. Identifiers are values rather than foreign
-- keys so normal subject, actor, and workspace deletion cannot erase records.
CREATE TABLE security_audit_records (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_type   TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  client_type  TEXT NOT NULL,
  client_id    TEXT,
  subject_type TEXT NOT NULL,
  subject_id   TEXT NOT NULL,
  action       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  CHECK (client_type <> 'oauth_client' OR client_id IS NOT NULL)
);
CREATE INDEX security_audit_workspace_created ON security_audit_records(workspace_id, created_at DESC);
CREATE INDEX security_audit_subject_created ON security_audit_records(subject_type, subject_id, created_at DESC);
CREATE INDEX security_audit_actor_created ON security_audit_records(actor_type, actor_id, created_at DESC);
CREATE INDEX security_audit_client_created ON security_audit_records(client_type, client_id, created_at DESC);
CREATE INDEX security_audit_cleanup ON security_audit_records(created_at, id);

-- events (shared activity and view history)
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('artifact_created', 'version_published', 'comment_posted', 'artifact_viewed', 'visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed')),
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  subject_id TEXT,
  payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  CHECK ((type = 'artifact_viewed') = (subject_id IS NULL)),
  CHECK (type IN ('artifact_viewed', 'link_reported', 'link_suspended', 'link_resumed') OR actor_user_id IS NOT NULL),
  CHECK (type NOT IN ('link_reported', 'link_suspended', 'link_resumed') OR actor_user_id IS NULL),
  CHECK (type NOT IN ('visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed') OR payload IS NOT NULL)
);
CREATE UNIQUE INDEX events_type_subject ON events(type, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX events_workspace_created ON events(workspace_id, created_at DESC, id);
CREATE INDEX events_shareable_created ON events(shareable_id, created_at DESC);
CREATE INDEX events_type_created ON events(type, created_at);
CREATE INDEX events_type_workspace_shareable ON events(type, workspace_id, shareable_id);

CREATE TABLE project_pins (
  container_id      TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  shareable_id      TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  pinned_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL,
  PRIMARY KEY (container_id, shareable_id)
);
CREATE INDEX project_pins_shareable ON project_pins(shareable_id);

-- Scheduled workspace migration wait reconciliation lookups.
CREATE INDEX users_email_domain_kind_workspace
  ON users(lower(substr(email, instr(email, '@') + 1)), kind, workspace_id);
CREATE INDEX shareables_owner_user_id ON shareables(owner_user_id);
CREATE INDEX artifact_containers_owner_kind
  ON artifact_containers(owner_user_id, kind);
CREATE INDEX artifact_containers_created_by_kind
  ON artifact_containers(created_by_id, kind);
CREATE INDEX comment_threads_created_by_id ON comment_threads(created_by_id);
CREATE INDEX comment_messages_created_by_id ON comment_messages(created_by_id);
CREATE INDEX agent_profiles_workspace_id ON agent_profiles(workspace_id);
CREATE INDEX cli_family_authorities_workspace_id
  ON cli_family_authorities(workspace_id);
CREATE INDEX cli_session_authorities_workspace_id
  ON cli_session_authorities(workspace_id);
CREATE INDEX artifact_keys_workspace_id ON artifact_keys(workspace_id);

CREATE TABLE comment_anchor_results (
  anchor_id TEXT NOT NULL REFERENCES comment_anchors(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  target_path TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('attached', 'needs-check')),
  hint_start INTEGER,
  hint_end INTEGER,
  text_hash TEXT,
  frame_token TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (anchor_id, version_id, target_path),
  CHECK ((hint_start IS NOT NULL AND hint_end IS NOT NULL AND hint_start >= 0 AND hint_end > hint_start AND text_hash IS NOT NULL) OR
    (state = 'needs-check' AND hint_start IS NULL AND hint_end IS NULL AND text_hash IS NULL))
);

CREATE INDEX idx_comment_anchor_results_version_id ON comment_anchor_results(version_id);

CREATE TRIGGER versions_number_insert AFTER INSERT ON versions
WHEN NEW.status = 'published' AND NEW.published_at IS NOT NULL
BEGIN
  UPDATE shareables SET version_sequence = version_sequence + 1 WHERE id = NEW.shareable_id;
  UPDATE versions SET number = (SELECT version_sequence FROM shareables WHERE id = NEW.shareable_id) WHERE id = NEW.id;
END;

CREATE TRIGGER versions_number_publish AFTER UPDATE OF status, published_at ON versions
WHEN NEW.status = 'published' AND NEW.published_at IS NOT NULL AND OLD.number IS NULL
BEGIN
  UPDATE shareables SET version_sequence = version_sequence + 1 WHERE id = NEW.shareable_id;
  UPDATE versions SET number = (SELECT version_sequence FROM shareables WHERE id = NEW.shareable_id) WHERE id = NEW.id;
END;

CREATE INDEX versions_shareable_number ON versions(shareable_id, number DESC);
CREATE INDEX shareables_current_version_id ON shareables(current_version_id);

CREATE INDEX shareables_created_by_publisher_client_id ON shareables(created_by_publisher_client_id);

CREATE INDEX versions_created_by_publisher_client_id ON versions(created_by_publisher_client_id);

CREATE TABLE version_retention_tombstones (
  version_id TEXT PRIMARY KEY NOT NULL,
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  removed_at TEXT NOT NULL
);
CREATE INDEX idx_version_retention_tombstones_shareable ON version_retention_tombstones(shareable_id);

CREATE INDEX shareables_assigned_publisher_client_id ON shareables(assigned_publisher_client_id);

CREATE TRIGGER shareables_initialize_activity
AFTER INSERT ON shareables
WHEN NEW.activity_at = ''
BEGIN
  UPDATE shareables SET activity_at = NEW.updated_at WHERE id = NEW.id;
END;

-- Column-restricted writes cannot recursively fire this trigger. Metadata writes
-- still count even when the unchanged current version belongs to a publisher.
CREATE TRIGGER shareables_update_activity
AFTER UPDATE OF updated_at ON shareables
WHEN NOT (
  OLD.current_version_id IS NOT NEW.current_version_id
  AND EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.current_version_id AND shareable_id = NEW.id
      AND created_by_publisher_client_id IS NOT NULL
  )
)
BEGIN
  UPDATE shareables SET activity_at = NEW.updated_at WHERE id = NEW.id;
END;

CREATE INDEX shareables_container_activity
  ON shareables(container_id, activity_at DESC, id DESC);
CREATE INDEX shareables_workspace_owner_activity
  ON shareables(workspace_id, owner_user_id, activity_at DESC, id DESC);
CREATE INDEX shareables_workspace_activity
  ON shareables(workspace_id, activity_at DESC, id DESC);

CREATE INDEX comment_messages_thread_tuple ON comment_messages(thread_id, created_at, id);

CREATE TRIGGER comment_message_capacity BEFORE INSERT ON comment_messages
BEGIN
  SELECT RAISE(ABORT, 'comment_thread_closed')
    WHERE (SELECT status FROM comment_threads WHERE id = NEW.thread_id) <> 'open';
  SELECT RAISE(ABORT, 'comment_thread_capacity')
    WHERE (SELECT message_count FROM comment_threads WHERE id = NEW.thread_id) >= 500;
END;

CREATE TRIGGER comment_message_insert_count AFTER INSERT ON comment_messages
BEGIN
  UPDATE comment_threads SET message_count = message_count + 1 WHERE id = NEW.thread_id;
END;

CREATE TRIGGER comment_message_delete_count AFTER DELETE ON comment_messages
BEGIN
  UPDATE comment_threads SET message_count = message_count - 1 WHERE id = OLD.thread_id;
END;

CREATE TABLE comment_post_windows (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  minute_start INTEGER NOT NULL,
  admissions INTEGER NOT NULL CHECK (admissions BETWEEN 1 AND 20),
  PRIMARY KEY (user_id, shareable_id)
);
CREATE INDEX comment_post_windows_shareable ON comment_post_windows(shareable_id);

CREATE INDEX oauthRefreshToken_authorizationCodeId ON oauthRefreshToken(authorizationCodeId);
CREATE INDEX oauthAccessToken_authorizationCodeId ON oauthAccessToken(authorizationCodeId);

CREATE TABLE oauthResource (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  accessTokenTtl INTEGER,
  refreshTokenTtl INTEGER,
  signingAlgorithm TEXT,
  signingKeyId TEXT,
  allowedScopes TEXT,
  customClaims TEXT,
  dpopBoundAccessTokensRequired INTEGER,
  disabled INTEGER,
  createdAt TEXT,
  updatedAt TEXT,
  policyVersion INTEGER,
  metadata TEXT
);

CREATE TABLE oauthClientResource (
  id TEXT PRIMARY KEY,
  clientId TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  resourceId TEXT NOT NULL REFERENCES oauthResource(identifier) ON DELETE CASCADE,
  metadata TEXT,
  createdAt TEXT,
  UNIQUE (clientId, resourceId)
);
CREATE INDEX oauthClientResource_resourceId ON oauthClientResource(resourceId);

CREATE TABLE oauthClientAssertion (
  id TEXT PRIMARY KEY,
  expiresAt TEXT NOT NULL
);

CREATE TABLE bot_destination_projects (
  family_id TEXT NOT NULL REFERENCES cli_family_authorities(family_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE RESTRICT,
  project_name_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (family_id, project_id)
);
CREATE INDEX bot_destination_projects_project_id ON bot_destination_projects(project_id);
CREATE TRIGGER bot_destination_projects_validate_insert
BEFORE INSERT ON bot_destination_projects
WHEN NOT EXISTS (
  SELECT 1 FROM cli_family_authorities f
  JOIN users u ON u.id = f.user_id
  JOIN artifact_containers p ON p.id = NEW.project_id
  WHERE f.family_id = NEW.family_id AND f.preset = 'agent'
    AND u.kind = 'bot' AND f.bridge_authority_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM bridge_authorities b WHERE b.bot_user_id = u.id)
    AND p.kind = 'project' AND p.workspace_id = f.workspace_id
    AND u.workspace_id = f.workspace_id
)
BEGIN
  SELECT RAISE(ABORT, 'invalid bot destination');
END;
-- Per-bot lifecycle facts for the bot inventory. last_used_at is the last
-- time the bot's credential authenticated a request, written at most once a
-- day. The notice columns record that workspace admins were told, so the
-- daily job does not tell them twice.
CREATE TABLE bot_inventory (
  bot_user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_used_at           TEXT,
  unused_notice_at       TEXT,
  creator_left_notice_at TEXT
);
-- A bot a project manager issued for one project. The managers of that
-- project may list it, give it a new token, and stop it. A bot a workspace
-- admin issued has no row.
CREATE TABLE project_bots (
  bot_user_id  TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  project_id   TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  issued_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX project_bots_project_id ON project_bots(project_id);
-- Operator-only identifiers; intentionally no product foreign keys.
CREATE TABLE security_deception_signals (
  id TEXT PRIMARY KEY NOT NULL,
  decoy_id TEXT NOT NULL CHECK (decoy_id = 'credential_inventory_v1'),
  reason TEXT NOT NULL CHECK (reason = 'authenticated_decoy_probe'),
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'bot')),
  actor_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  auth_route TEXT NOT NULL CHECK (auth_route IN ('cookie', 'api_token', 'cli_session', 'oauth')),
  client_kind TEXT CHECK (client_kind IN ('api_token', 'oauth_client', 'agent_profile', 'publisher_client')),
  client_id TEXT,
  authority_kind TEXT CHECK (authority_kind IN ('unrestricted', 'bootstrap', 'agent', 'publisher', 'bridge')),
  agent_profile_id TEXT,
  publisher_client_id TEXT,
  first_detected_at TEXT NOT NULL,
  day_bucket TEXT NOT NULL CHECK (length(day_bucket) = 10 AND day_bucket GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  hour_bucket TEXT NOT NULL CHECK (length(hour_bucket) = 13 AND substr(hour_bucket, 11, 1) = 'T' AND substr(hour_bucket, 12, 2) GLOB '[0-2][0-9]' AND substr(hour_bucket, 12, 2) <= '23' AND substr(hour_bucket, 1, 10) = day_bucket),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retry', 'delivered', 'failed', 'expired')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 12),
  next_attempt_at TEXT NOT NULL,
  lease_token TEXT,
  lease_expires_at TEXT,
  last_attempt_at TEXT,
  delivered_at TEXT,
  failure_code TEXT CHECK (failure_code IN ('configuration_missing', 'network', 'http_retry', 'http_rejected', 'attempt_limit', 'age_limit', 'dispatch_expired')),
  http_status INTEGER CHECK (http_status BETWEEN 100 AND 599),
  CHECK ((client_kind IS NULL) = (client_id IS NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
  UNIQUE (actor_id, workspace_id, auth_route, decoy_id, hour_bucket)
);
CREATE INDEX security_deception_day ON security_deception_signals(day_bucket);
CREATE INDEX security_deception_due ON security_deception_signals(status, next_attempt_at, first_detected_at, id);
CREATE INDEX security_deception_cleanup ON security_deception_signals(first_detected_at, id);
CREATE TABLE security_deception_delivery_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_send_at TEXT NOT NULL,
  lease_token TEXT,
  lease_expires_at TEXT,
  saturated_day TEXT,
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);
INSERT INTO security_deception_delivery_control (id, next_send_at) VALUES (1, '1970-01-01T00:00:00.000Z');
-- Cleanup discovery must survive deletion of a source workspace.
CREATE TABLE search_index_workspaces (
  workspace_id TEXT PRIMARY KEY,
  dispatched_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX search_index_workspaces_dispatch ON search_index_workspaces(dispatched_at, workspace_id);
-- Mixed-case legacy email grants must remain discoverable through indexed lookup.
CREATE INDEX shareable_grants_lower_email_shareable
  ON shareable_grants(lower(granted_email), shareable_id);
CREATE INDEX project_share_defaults_lower_email_container
  ON project_share_defaults(lower(email), project_container_id);
CREATE TABLE search_logs (
  id TEXT PRIMARY KEY,
  token_key TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  query TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  result_count INTEGER NOT NULL CHECK(result_count BETWEEN 0 AND 1000),
  count_relation TEXT NOT NULL CHECK(count_relation IN ('eq','gte')),
  tier TEXT NOT NULL CHECK(tier IN ('title','phrase','all','any')),
  duration_ms REAL NOT NULL CHECK(duration_ms >= 0),
  discoverable_count INTEGER NOT NULL CHECK(discoverable_count >= 0),
  search_method TEXT NOT NULL DEFAULT 'allowed' CHECK(search_method IN ('candidates','allowed')),
  active_document_count INTEGER CHECK(active_document_count >= 0),
  source TEXT NOT NULL CHECK(source IN ('screen','mcp','cli'))
);
CREATE INDEX search_logs_actor_created ON search_logs(actor_id,created_at);
CREATE INDEX search_logs_created ON search_logs(created_at);
CREATE TABLE search_opens (
  id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES search_logs(id) ON DELETE CASCADE,
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL CHECK(rank > 0),
  opened_at TEXT NOT NULL
);
CREATE INDEX search_opens_search ON search_opens(search_id);

CREATE INDEX shareables_owner_activity ON shareables(owner_user_id, activity_at DESC, id DESC);
CREATE INDEX shareable_grants_email_time ON shareable_grants(lower(granted_email), granted_at DESC, shareable_id);

-- Additive cutover: the old registry and its callers remain valid until Worker replacement.
-- No source/workspace foreign keys: tombstones must survive parent cascades.
CREATE TABLE search_index_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  shareable_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(workspace_id, shareable_id)
);
CREATE INDEX search_index_changes_workspace ON search_index_changes(workspace_id, id);
CREATE TABLE search_index_ready (
  workspace_id TEXT PRIMARY KEY,
  dispatched_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX search_index_ready_dispatch ON search_index_ready(dispatched_at, workspace_id);
-- Retain completed targets, including after seeding, to fence older Workers on rollback.
CREATE TABLE search_index_rebuilds (
  target INTEGER PRIMARY KEY,
  phase TEXT NOT NULL DEFAULT 'live' CHECK(phase IN ('live','legacy','done')),
  cursor TEXT NOT NULL DEFAULT ''
);
CREATE TABLE search_index_workspace_rebuilds (
  workspace_id TEXT PRIMARY KEY,
  target INTEGER NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1))
);
CREATE TRIGGER search_index_changes_ready BEFORE INSERT ON search_index_changes BEGIN
  INSERT INTO search_index_ready(workspace_id) VALUES(NEW.workspace_id) ON CONFLICT(workspace_id) DO NOTHING;
END;
CREATE TRIGGER search_index_rebuild_ready AFTER INSERT ON search_index_workspace_rebuilds BEGIN
  INSERT INTO search_index_ready(workspace_id) VALUES(NEW.workspace_id) ON CONFLICT(workspace_id) DO NOTHING;
END;
CREATE TRIGGER search_index_rebuild_updated AFTER UPDATE OF target ON search_index_workspace_rebuilds
WHEN NEW.target IS NOT OLD.target BEGIN
  INSERT INTO search_index_ready(workspace_id) VALUES(NEW.workspace_id) ON CONFLICT(workspace_id) DO NOTHING;
END;
-- The candidate INSERT allocates a fresh AUTOINCREMENT identity even on conflict.
CREATE TRIGGER search_index_shareable_insert AFTER INSERT ON shareables BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) VALUES(NEW.workspace_id,NEW.id) ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_index_shareable_update AFTER UPDATE ON shareables
WHEN OLD.id IS NOT NEW.id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.current_version_id IS NOT NEW.current_version_id OR OLD.title_override IS NOT NEW.title_override OR OLD.derived_title IS NOT NEW.derived_title OR OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.container_id IS NOT NEW.container_id OR OLD.owner_user_id IS NOT NEW.owner_user_id OR OLD.updated_at IS NOT NEW.updated_at OR OLD.activity_at IS NOT NEW.activity_at OR OLD.visibility IS NOT NEW.visibility OR OLD.link_expires_at IS NOT NEW.link_expires_at OR OLD.link_suspended_at IS NOT NEW.link_suspended_at BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) SELECT OLD.workspace_id,OLD.id WHERE OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
  INSERT INTO search_index_changes(workspace_id,shareable_id) VALUES(NEW.workspace_id,NEW.id) ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_index_shareable_delete AFTER DELETE ON shareables BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) VALUES(OLD.workspace_id,OLD.id) ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_index_version_insert AFTER INSERT ON versions
BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id)
    SELECT s.workspace_id,s.id FROM shareables s WHERE s.current_version_id=NEW.id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_index_version_update AFTER UPDATE ON versions
WHEN OLD.id IS NOT NEW.id OR OLD.artifact_kind IS NOT NEW.artifact_kind OR OLD.entrypoint_path IS NOT NEW.entrypoint_path OR OLD.r2_key IS NOT NEW.r2_key OR OLD.sha256 IS NOT NEW.sha256 OR OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id)
    SELECT s.workspace_id,s.id FROM shareables s WHERE s.current_version_id IN (OLD.id,NEW.id) ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_index_version_delete BEFORE DELETE ON versions
BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id)
    SELECT s.workspace_id,s.id FROM shareables s WHERE s.current_version_id=OLD.id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id, recorded_at=excluded.recorded_at;
END;
-- version_files are immutable published manifests: all insertion/inheritance happens
-- in the publication batch, before current_version_id changes (or in the same batch
-- that inserts the shareable/version). Deletion is version retention/cascade; the
-- current-version delete trigger above covers it. No independent file edits exist.
-- Every future INDEX_FORMAT_VERSION increment must include a same-change migration:
-- INSERT INTO search_index_rebuilds(target) VALUES(<new format>);
INSERT INTO search_index_rebuilds(target) VALUES(12);

CREATE TABLE search_actor_daily_usage (
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL CHECK (requests BETWEEN 1 AND 1000),
  PRIMARY KEY (actor_id, day)
);
CREATE INDEX search_actor_daily_usage_day ON search_actor_daily_usage(day);

CREATE TABLE search_workspace_daily_usage (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL CHECK (requests > 0),
  PRIMARY KEY (workspace_id, day)
);
CREATE INDEX search_workspace_daily_usage_day ON search_workspace_daily_usage(day);

-- Caller routing is proportional to relationships, including historical ownership.
CREATE TABLE search_owner_workspaces (
  actor_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  file_count INTEGER NOT NULL CHECK(typeof(file_count) = 'integer' AND file_count >= 0),
  PRIMARY KEY(actor_id, workspace_id)
);
INSERT INTO search_owner_workspaces(actor_id,workspace_id,file_count)
SELECT owner_user_id,workspace_id,count(*) FROM shareables GROUP BY owner_user_id,workspace_id;
CREATE TRIGGER search_owner_insert AFTER INSERT ON shareables BEGIN
  INSERT INTO search_owner_workspaces(actor_id,workspace_id,file_count) VALUES(NEW.owner_user_id,NEW.workspace_id,1)
  ON CONFLICT(actor_id,workspace_id) DO UPDATE SET file_count=file_count+1;
END;
CREATE TRIGGER search_owner_delete AFTER DELETE ON shareables BEGIN
  UPDATE search_owner_workspaces SET file_count=file_count-1 WHERE actor_id=OLD.owner_user_id AND workspace_id=OLD.workspace_id;
  DELETE FROM search_owner_workspaces WHERE actor_id=OLD.owner_user_id AND workspace_id=OLD.workspace_id AND file_count=0;
END;
CREATE TRIGGER search_owner_update AFTER UPDATE OF owner_user_id,workspace_id ON shareables
WHEN OLD.owner_user_id IS NOT NEW.owner_user_id OR OLD.workspace_id IS NOT NEW.workspace_id BEGIN
  UPDATE search_owner_workspaces SET file_count=file_count-1 WHERE actor_id=OLD.owner_user_id AND workspace_id=OLD.workspace_id;
  DELETE FROM search_owner_workspaces WHERE actor_id=OLD.owner_user_id AND workspace_id=OLD.workspace_id AND file_count=0;
  INSERT INTO search_owner_workspaces(actor_id,workspace_id,file_count) VALUES(NEW.owner_user_id,NEW.workspace_id,1)
  ON CONFLICT(actor_id,workspace_id) DO UPDATE SET file_count=file_count+1;
END;
-- Separate typed feed: prior readers cannot acknowledge these keys.
CREATE TABLE search_index_policy_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('container','workspace')),
  policy_key TEXT NOT NULL,
  UNIQUE(workspace_id,kind,policy_key)
);
CREATE INDEX search_index_policy_workspace ON search_index_policy_changes(workspace_id,id);
CREATE TRIGGER search_index_policy_ready BEFORE INSERT ON search_index_policy_changes BEGIN
  INSERT INTO search_index_ready(workspace_id) VALUES(NEW.workspace_id) ON CONFLICT(workspace_id) DO NOTHING;
END;
CREATE TRIGGER search_policy_artifact_containers_insert AFTER INSERT ON artifact_containers BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(NEW.workspace_id,'container',NEW.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_artifact_containers_update AFTER UPDATE ON artifact_containers
WHEN OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id OR OLD.kind IS NOT NEW.kind
  OR OLD.base_visibility IS NOT NEW.base_visibility OR OLD.created_by_id IS NOT NEW.created_by_id
  OR OLD.archived_at IS NOT NEW.archived_at BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key)
    SELECT OLD.workspace_id,'container',OLD.id WHERE OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id
    ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(NEW.workspace_id,'container',NEW.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_artifact_containers_delete AFTER DELETE ON artifact_containers BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(OLD.workspace_id,'container',OLD.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_workspaces_insert AFTER INSERT ON workspaces BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(NEW.id,'workspace',NEW.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_workspaces_update AFTER UPDATE ON workspaces
WHEN OLD.id IS NOT NEW.id OR OLD.link_sharing_enabled IS NOT NEW.link_sharing_enabled BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key)
    SELECT OLD.id,'workspace',OLD.id WHERE OLD.id IS NOT NEW.id
    ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(NEW.id,'workspace',NEW.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_workspaces_delete AFTER DELETE ON workspaces BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) VALUES(OLD.id,'workspace',OLD.id) ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_members_insert AFTER INSERT ON project_members BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=NEW.container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_members_update AFTER UPDATE ON project_members BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=OLD.container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=NEW.container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_members_delete AFTER DELETE ON project_members BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=OLD.container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_share_defaults_insert AFTER INSERT ON project_share_defaults BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=NEW.project_container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_share_defaults_update AFTER UPDATE ON project_share_defaults BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=OLD.project_container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=NEW.project_container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_project_share_defaults_delete AFTER DELETE ON project_share_defaults BEGIN
  INSERT INTO search_index_policy_changes(workspace_id,kind,policy_key) SELECT workspace_id,'container',id FROM artifact_containers WHERE id=OLD.project_container_id ON CONFLICT(workspace_id,kind,policy_key) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER search_policy_grant_insert AFTER INSERT ON shareable_grants BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) SELECT workspace_id,id FROM shareables WHERE id=NEW.shareable_id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id,recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_policy_grant_update AFTER UPDATE ON shareable_grants BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) SELECT workspace_id,id FROM shareables WHERE id=OLD.shareable_id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id,recorded_at=excluded.recorded_at;
  INSERT INTO search_index_changes(workspace_id,shareable_id) SELECT workspace_id,id FROM shareables WHERE id=NEW.shareable_id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id,recorded_at=excluded.recorded_at;
END;
CREATE TRIGGER search_policy_grant_delete AFTER DELETE ON shareable_grants BEGIN
  INSERT INTO search_index_changes(workspace_id,shareable_id) SELECT workspace_id,id FROM shareables WHERE id=OLD.shareable_id ON CONFLICT(workspace_id,shareable_id) DO UPDATE SET id=excluded.id,recorded_at=excluded.recorded_at;
END;
INSERT INTO search_index_rebuilds(target) VALUES(13);
