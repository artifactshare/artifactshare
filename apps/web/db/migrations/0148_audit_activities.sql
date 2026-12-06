-- Move the workspace audit log from audit_events into activities, so every
-- record of what happened lives in one append-only table.
--
-- activities is rebuilt to hold audit rows: shareable_id becomes nullable and
-- subject_type is added. Feed rows name a shareable and no subject_type;
-- audit rows name a subject_type and no shareable. The subject dedup index
-- covers feed rows only, because the audit log repeats a subject.
--
-- Access request notifications reserved a row in audit_events and rewrote it
-- with the delivery outcome. The reservation moves to
-- access_request_notification_attempts, and activities gets only the outcome.
--
-- audit_events stays for one release. Migrations apply before the new Worker
-- deploys, so the old Worker may still write audit_events in between; the
-- triggers below copy those rows. The access_requests triggers keep writing
-- audit_events until then. The next release drops audit_events and points
-- them at activities.

CREATE TABLE activities_next (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  shareable_id TEXT,
  actor_user_id TEXT,
  subject_type TEXT,
  subject_id TEXT,
  payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  CHECK ((subject_type IS NULL) = (shareable_id IS NOT NULL)),
  CHECK (subject_type IS NOT NULL OR type IN ('artifact_created', 'version_published', 'comment_posted', 'artifact_viewed', 'visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed')),
  CHECK (subject_type IS NOT NULL OR (type = 'artifact_viewed') = (subject_id IS NULL)),
  CHECK (type IN ('artifact_viewed', 'link_reported', 'link_suspended', 'link_resumed') OR subject_type IS NOT NULL OR actor_user_id IS NOT NULL),
  CHECK (type NOT IN ('link_reported', 'link_suspended', 'link_resumed') OR actor_user_id IS NULL),
  CHECK (type NOT IN ('visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed') OR payload IS NOT NULL),
  CHECK (subject_type IS NULL OR subject_id IS NOT NULL)
);

INSERT INTO activities_next (id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, payload, created_at)
SELECT id, workspace_id, type, shareable_id, actor_user_id, NULL, subject_id, payload, created_at FROM activities;

INSERT INTO activities_next (id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, payload, created_at)
SELECT id, workspace_id, action, NULL, actor_user_id, subject_type, subject_id, detail, created_at
FROM audit_events
WHERE action NOT LIKE 'access_request.%.attempting';

DROP TABLE activities;
ALTER TABLE activities_next RENAME TO activities;

CREATE UNIQUE INDEX activities_type_subject ON activities(type, subject_id) WHERE subject_id IS NOT NULL AND subject_type IS NULL;
CREATE INDEX activities_workspace_created ON activities(workspace_id, created_at DESC, id);
CREATE INDEX activities_shareable_created ON activities(shareable_id, created_at DESC);
CREATE INDEX activities_type_created ON activities(type, created_at);
CREATE INDEX activities_type_workspace_shareable ON activities(type, workspace_id, shareable_id);
CREATE INDEX activities_audit_workspace_created ON activities(workspace_id, created_at DESC, id) WHERE subject_type IS NOT NULL;
CREATE INDEX activities_workspace_actor_type_created ON activities(workspace_id, actor_user_id, type, created_at DESC, id DESC);

CREATE TABLE access_request_notification_attempts (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

INSERT INTO access_request_notification_attempts (id, created_at)
SELECT id, created_at FROM audit_events WHERE id LIKE 'access-request-notification:%';

CREATE TRIGGER audit_events_copy_to_activities AFTER INSERT ON audit_events
WHEN NEW.action NOT LIKE 'access_request.%.attempting'
BEGIN
  INSERT OR IGNORE INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, payload, created_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.action, NULL, NEW.actor_user_id, NEW.subject_type, NEW.subject_id, NEW.detail, NEW.created_at);
END;

CREATE TRIGGER audit_events_copy_attempts AFTER INSERT ON audit_events
WHEN NEW.id LIKE 'access-request-notification:%'
BEGIN
  INSERT OR IGNORE INTO access_request_notification_attempts (id, created_at)
  VALUES (NEW.id, NEW.created_at);
END;

CREATE TRIGGER audit_events_copy_outcome_to_activities AFTER UPDATE OF action ON audit_events
WHEN NEW.action NOT LIKE 'access_request.%.attempting'
BEGIN
  INSERT OR IGNORE INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, payload, created_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.action, NULL, NEW.actor_user_id, NEW.subject_type, NEW.subject_id, NEW.detail, NEW.created_at);
END;
