-- Migration: 0189_audit_log_recording
-- Created: 2027-01-02
-- Description: Workspace audit log. An audit row now keeps the actor's email and name, the name of
-- what was acted on, the email of the person acted on, and the channel, all as they were at the
-- time. audit_context holds the actor and channel of the batch in progress: runD1Batch writes it
-- first and deletes it last in the same transaction, so a trigger can name who made a change and
-- no other transaction sees the row.

ALTER TABLE activities ADD COLUMN via TEXT
  CHECK (via IS NULL OR via IN ('web', 'cli', 'mcp', 'api', 'bot', 'system'));
ALTER TABLE activities ADD COLUMN actor_email TEXT;
ALTER TABLE activities ADD COLUMN actor_name TEXT;
ALTER TABLE activities ADD COLUMN subject_name TEXT;
ALTER TABLE activities ADD COLUMN subject_email TEXT;

CREATE INDEX activities_audit_subject_created
  ON activities(workspace_id, subject_id, created_at DESC, id DESC)
  WHERE subject_type IS NOT NULL;

CREATE TABLE audit_context (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  actor_user_id TEXT,
  via           TEXT NOT NULL CHECK (via IN ('web', 'cli', 'mcp', 'api', 'bot', 'system')),
  client_type   TEXT,
  client_id     TEXT
);

CREATE TRIGGER activities_audit_snapshot
AFTER INSERT ON activities
WHEN NEW.subject_name IS NULL
  AND (NEW.subject_type IS NOT NULL
    OR NEW.type IN ('artifact_created', 'version_published', 'visibility_changed'))
BEGIN
  UPDATE activities SET
    via = coalesce(NEW.via, (SELECT via FROM audit_context)),
    client_type = CASE WHEN NEW.client_type IS NULL
      THEN (SELECT client_type FROM audit_context) ELSE NEW.client_type END,
    client_id = CASE WHEN NEW.client_type IS NULL
      THEN (SELECT client_id FROM audit_context) ELSE NEW.client_id END,
    actor_email = coalesce(NEW.actor_email, (SELECT email FROM users WHERE id = NEW.actor_user_id)),
    actor_name = coalesce(NEW.actor_name, (SELECT name FROM users WHERE id = NEW.actor_user_id)),
    subject_name = CASE
      WHEN NEW.shareable_id IS NOT NULL OR NEW.subject_type = 'shareable' THEN (
        SELECT coalesce(title_override, derived_title, name) FROM shareables
        WHERE id = coalesce(NEW.shareable_id, NEW.subject_id))
      WHEN NEW.subject_type = 'user' THEN (SELECT name FROM users WHERE id = NEW.subject_id)
      WHEN NEW.subject_type = 'project' THEN (
        SELECT name FROM artifact_containers WHERE id = NEW.subject_id)
      WHEN NEW.subject_type = 'workspace' THEN (
        SELECT name FROM workspaces WHERE id = NEW.subject_id)
      ELSE json_extract(NEW.payload, '$.artifact_title')
    END,
    subject_email = coalesce(
      NEW.subject_email,
      CASE WHEN NEW.subject_type = 'user'
        THEN (SELECT email FROM users WHERE id = NEW.subject_id) END,
      json_extract(NEW.payload, '$.recipient_email'),
      json_extract(NEW.payload, '$.requester_email')
    )
  WHERE id = NEW.id;
END;

-- A cascade from a deleted file, project, or file owner finds that row already
-- gone, so the delete is not logged once per grant.
CREATE TRIGGER shareable_grants_audit_insert
AFTER INSERT ON shareable_grants
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, created_at
  )
  SELECT lower(hex(randomblob(16))), workspace_id, 'share.grant',
    coalesce((SELECT actor_user_id FROM audit_context), NEW.granted_by),
    'shareable', id, NEW.granted_email, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM shareables WHERE id = NEW.shareable_id;
END;

CREATE TRIGGER shareable_grants_audit_delete
AFTER DELETE ON shareable_grants
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, created_at
  )
  SELECT lower(hex(randomblob(16))), workspace_id, 'share.revoke',
    (SELECT actor_user_id FROM audit_context),
    'shareable', id, OLD.granted_email, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM shareables WHERE id = OLD.shareable_id
    AND EXISTS (SELECT 1 FROM users WHERE id = shareables.owner_user_id);
END;

CREATE TRIGGER project_share_defaults_audit_insert
AFTER INSERT ON project_share_defaults
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, payload,
    created_at
  )
  SELECT lower(hex(randomblob(16))), workspace_id, 'project.member.add',
    coalesce((SELECT actor_user_id FROM audit_context), NEW.created_by_id),
    'project', id, NEW.email, json_object('to_role', NEW.role),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM artifact_containers WHERE id = NEW.project_container_id;
END;

CREATE TRIGGER project_share_defaults_audit_delete
AFTER DELETE ON project_share_defaults
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, payload,
    created_at
  )
  SELECT lower(hex(randomblob(16))), workspace_id, 'project.member.remove',
    (SELECT actor_user_id FROM audit_context),
    'project', id, OLD.email, json_object('from_role', OLD.role),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM artifact_containers WHERE id = OLD.project_container_id;
END;

CREATE TRIGGER project_share_defaults_audit_role
AFTER UPDATE OF role ON project_share_defaults
WHEN OLD.role <> NEW.role
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, payload,
    created_at
  )
  SELECT lower(hex(randomblob(16))), workspace_id, 'project.member.role_change',
    (SELECT actor_user_id FROM audit_context),
    'project', id, NEW.email, json_object('from_role', OLD.role, 'to_role', NEW.role),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM artifact_containers WHERE id = NEW.project_container_id;
END;

CREATE TRIGGER artifact_containers_audit_audience
AFTER UPDATE OF base_visibility, workspace_default_role ON artifact_containers
WHEN NEW.kind = 'project'
  AND (OLD.base_visibility <> NEW.base_visibility
    OR OLD.workspace_default_role <> NEW.workspace_default_role)
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, payload, created_at
  ) VALUES (
    lower(hex(randomblob(16))), NEW.workspace_id, 'project.audience.change',
    (SELECT actor_user_id FROM audit_context), 'project', NEW.id,
    json_object(
      'from', OLD.base_visibility, 'to', NEW.base_visibility,
      'from_role', OLD.workspace_default_role, 'to_role', NEW.workspace_default_role
    ),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- A personal place has no name to show, so its name is NULL.
CREATE TRIGGER shareables_audit_move
AFTER UPDATE OF container_id ON shareables
WHEN OLD.container_id <> NEW.container_id
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, payload, created_at
  ) VALUES (
    lower(hex(randomblob(16))), NEW.workspace_id, 'artifact.move',
    (SELECT actor_user_id FROM audit_context), 'shareable', NEW.id,
    json_object(
      'from_project_id', OLD.container_id,
      'from_project_name',
      (SELECT name FROM artifact_containers WHERE id = OLD.container_id AND kind = 'project'),
      'to_project_id', NEW.container_id,
      'to_project_name',
      (SELECT name FROM artifact_containers WHERE id = NEW.container_id AND kind = 'project')
    ),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- Turning link sharing on or off is a visibility_changed row with its own
-- expiry, so only a change to a link that stays shared is logged here.
CREATE TRIGGER shareables_audit_link_expiry
AFTER UPDATE OF link_expires_at ON shareables
WHEN OLD.visibility = 'link' AND NEW.visibility = 'link'
  AND OLD.link_expires_at IS NOT NEW.link_expires_at
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, payload, created_at
  ) VALUES (
    lower(hex(randomblob(16))), NEW.workspace_id, 'link.expiry.change',
    (SELECT actor_user_id FROM audit_context), 'shareable', NEW.id,
    json_object('from', OLD.link_expires_at, 'to', NEW.link_expires_at),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- The owner of a new workspace did not join anyone else's, and a bot has its
-- own bot.create row.
CREATE TRIGGER workspace_members_audit_add
AFTER INSERT ON workspace_members
WHEN NEW.role <> 'owner' AND NEW.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND kind = 'bot')
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, payload, created_at
  ) VALUES (
    lower(hex(randomblob(16))), NEW.workspace_id, 'member.add',
    coalesce((SELECT actor_user_id FROM audit_context), NEW.user_id), 'user', NEW.user_id,
    json_object('to_role', NEW.role),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- Signing in again after being removed. An admin's restore has an actor and
-- writes its own member.restore row.
CREATE TRIGGER workspace_members_audit_rejoin
AFTER UPDATE OF status ON workspace_members
WHEN OLD.status = 'removed' AND NEW.status = 'active'
  AND EXISTS (SELECT 1 FROM audit_context WHERE actor_user_id IS NULL)
BEGIN
  INSERT INTO activities (
    id, workspace_id, type, actor_user_id, subject_type, subject_id, payload, created_at
  ) VALUES (
    lower(hex(randomblob(16))), NEW.workspace_id, 'member.add',
    NEW.user_id, 'user', NEW.user_id, json_object('to_role', NEW.role),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;
