-- Remove the bridge feature: its six tables, and the bridge_authority_id
-- column that tied a credential family to a bridge authority.
--
-- The guard aborts the migration if any bridge table still holds a row, or a
-- credential family still names a bridge authority, so no bridge data is
-- dropped silently.
--
-- SQLite cannot drop a column that a foreign key, CHECK, or index names, so
-- cli_family_authorities is rebuilt. D1 ignores `PRAGMA foreign_keys = OFF`,
-- and dropping the parent while child rows reference it would cascade-delete
-- them. As in 0082, every table that references cli_family_authorities is
-- copied to an FK-free temp table and dropped before the parent; all three are
-- recreated and reinserted from the copies, and guards abort the migration if
-- a row count changed or a child row lost its family.

CREATE TABLE _migration_0145_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _migration_0145_guard (ok)
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM bridge_authorities)
  AND NOT EXISTS (SELECT 1 FROM bridge_conversations)
  AND NOT EXISTS (SELECT 1 FROM bridge_conversation_ids)
  AND NOT EXISTS (SELECT 1 FROM bridge_requests)
  AND NOT EXISTS (SELECT 1 FROM bridge_operations)
  AND NOT EXISTS (SELECT 1 FROM bridge_dm_artifacts)
  AND NOT EXISTS (
    SELECT 1 FROM cli_family_authorities WHERE bridge_authority_id IS NOT NULL
  )
THEN 1 ELSE 0 END;

DROP TABLE bridge_operations;
DROP TABLE bridge_dm_artifacts;
DROP TABLE bridge_requests;
DROP TABLE bridge_conversation_ids;
DROP TABLE bridge_conversations;

CREATE TABLE cli_family_authorities_tmp (
  family_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  preset TEXT NOT NULL,
  workspace_id TEXT,
  project_id TEXT,
  project_name_snapshot TEXT,
  publisher_client_id TEXT,
  agent_profile_id TEXT,
  approved_at TEXT,
  device_name TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO cli_family_authorities_tmp (
  family_id, user_id, preset, workspace_id, project_id, project_name_snapshot,
  publisher_client_id, agent_profile_id, approved_at, device_name, status,
  created_at, updated_at
)
SELECT
  family_id, user_id, preset, workspace_id, project_id, project_name_snapshot,
  publisher_client_id, agent_profile_id, approved_at, device_name, status,
  created_at, updated_at
FROM cli_family_authorities;

CREATE TABLE cli_session_authorities_tmp (
  session_id TEXT PRIMARY KEY,
  family_id TEXT,
  kind TEXT NOT NULL,
  preset TEXT NOT NULL,
  workspace_id TEXT,
  project_id TEXT,
  publisher_client_id TEXT,
  agent_profile_id TEXT,
  expires_at TEXT,
  bearer_only INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO cli_session_authorities_tmp (
  session_id, family_id, kind, preset, workspace_id, project_id,
  publisher_client_id, agent_profile_id, expires_at, bearer_only, created_at
)
SELECT
  session_id, family_id, kind, preset, workspace_id, project_id,
  publisher_client_id, agent_profile_id, expires_at, bearer_only, created_at
FROM cli_session_authorities;

CREATE TABLE bot_destination_projects_tmp (
  family_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  project_name_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (family_id, project_id)
);
INSERT INTO bot_destination_projects_tmp (
  family_id, project_id, project_name_snapshot, created_at
)
SELECT family_id, project_id, project_name_snapshot, created_at
FROM bot_destination_projects;

-- Children first: dropping them triggers no cascade. Only then is the parent
-- free of referencing rows and safe to drop.
DROP TABLE bot_destination_projects;
DROP TABLE cli_session_authorities;
DROP TABLE cli_family_authorities;
DROP TABLE bridge_authorities;

CREATE TABLE cli_family_authorities (
  family_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preset TEXT NOT NULL CHECK (preset IN ('unrestricted', 'agent', 'publisher')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id TEXT REFERENCES artifact_containers(id) ON DELETE RESTRICT,
  project_name_snapshot TEXT,
  publisher_client_id TEXT REFERENCES publisher_clients(id) ON DELETE RESTRICT,
  agent_profile_id TEXT REFERENCES agent_profiles(id) ON DELETE RESTRICT,
  approved_at TEXT,
  device_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'superseded')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- project_id may be NULL for agent presets: project deletion detaches
  -- non-live agent authorities from the project (project_name_snapshot stays).
  CHECK ((preset = 'publisher' AND workspace_id IS NOT NULL AND publisher_client_id IS NOT NULL AND project_id IS NULL AND agent_profile_id IS NULL AND project_name_snapshot IS NULL) OR (preset <> 'publisher' AND publisher_client_id IS NULL)),
  CHECK ((preset = 'unrestricted' AND workspace_id IS NULL AND project_id IS NULL AND agent_profile_id IS NULL) OR (preset = 'agent' AND workspace_id IS NOT NULL AND agent_profile_id IS NOT NULL) OR preset = 'publisher')
);
INSERT INTO cli_family_authorities (
  family_id, user_id, preset, workspace_id, project_id, project_name_snapshot,
  publisher_client_id, agent_profile_id, approved_at, device_name, status,
  created_at, updated_at
)
SELECT
  family_id, user_id, preset, workspace_id, project_id, project_name_snapshot,
  publisher_client_id, agent_profile_id, approved_at, device_name, status,
  created_at, updated_at
FROM cli_family_authorities_tmp;
CREATE INDEX cli_family_authorities_user_id ON cli_family_authorities(user_id);
CREATE INDEX cli_family_authorities_agent_profile_id ON cli_family_authorities(agent_profile_id);
CREATE INDEX cli_family_authorities_workspace_id
  ON cli_family_authorities(workspace_id);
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
INSERT INTO cli_session_authorities (
  session_id, family_id, kind, preset, workspace_id, project_id,
  publisher_client_id, agent_profile_id, expires_at, bearer_only, created_at
)
SELECT
  session_id, family_id, kind, preset, workspace_id, project_id,
  publisher_client_id, agent_profile_id, expires_at, bearer_only, created_at
FROM cli_session_authorities_tmp;
CREATE INDEX cli_session_authorities_family_id ON cli_session_authorities(family_id);
CREATE INDEX cli_session_authorities_workspace_id
  ON cli_session_authorities(workspace_id);

CREATE TABLE bot_destination_projects (
  family_id TEXT NOT NULL REFERENCES cli_family_authorities(family_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE RESTRICT,
  project_name_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (family_id, project_id)
);
INSERT INTO bot_destination_projects (
  family_id, project_id, project_name_snapshot, created_at
)
SELECT family_id, project_id, project_name_snapshot, created_at
FROM bot_destination_projects_tmp;
CREATE INDEX bot_destination_projects_project_id ON bot_destination_projects(project_id);
-- Created after the copy: the rows were valid when they went in, and a
-- project moved out of the bot's workspace since then must not abort the
-- migration.
CREATE TRIGGER bot_destination_projects_validate_insert
BEFORE INSERT ON bot_destination_projects
WHEN NOT EXISTS (
  SELECT 1 FROM cli_family_authorities f
  JOIN users u ON u.id = f.user_id
  JOIN artifact_containers p ON p.id = NEW.project_id
  WHERE f.family_id = NEW.family_id AND f.preset = 'agent'
    AND u.kind = 'bot'
    AND p.kind = 'project' AND p.workspace_id = f.workspace_id
    AND u.workspace_id = f.workspace_id
)
BEGIN
  SELECT RAISE(ABORT, 'invalid bot destination');
END;

INSERT INTO _migration_0145_guard (ok)
SELECT CASE
  WHEN (SELECT COUNT(*) FROM cli_family_authorities)
       = (SELECT COUNT(*) FROM cli_family_authorities_tmp)
  THEN 1 ELSE 0 END;
INSERT INTO _migration_0145_guard (ok)
SELECT CASE
  WHEN (SELECT COUNT(*) FROM cli_session_authorities)
       = (SELECT COUNT(*) FROM cli_session_authorities_tmp)
  THEN 1 ELSE 0 END;
INSERT INTO _migration_0145_guard (ok)
SELECT CASE
  WHEN (SELECT COUNT(*) FROM bot_destination_projects)
       = (SELECT COUNT(*) FROM bot_destination_projects_tmp)
  THEN 1 ELSE 0 END;
INSERT INTO _migration_0145_guard (ok)
SELECT CASE
  WHEN NOT EXISTS (
    SELECT 1 FROM cli_session_authorities sa
    WHERE sa.family_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM cli_family_authorities fa
        WHERE fa.family_id = sa.family_id
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM bot_destination_projects d
    WHERE NOT EXISTS (
      SELECT 1 FROM cli_family_authorities fa
      WHERE fa.family_id = d.family_id
    )
  )
  THEN 1 ELSE 0 END;
DROP TABLE _migration_0145_guard;

DROP TABLE cli_family_authorities_tmp;
DROP TABLE cli_session_authorities_tmp;
DROP TABLE bot_destination_projects_tmp;
