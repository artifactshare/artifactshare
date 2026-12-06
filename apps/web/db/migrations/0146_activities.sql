-- Move the activity history out of events into activities, a table that
-- outlives the artifacts and users it names. events cascaded away with its
-- artifact or actor; activities keeps only the workspace foreign key, so a
-- record survives the deletion of what it describes. Readers that show only
-- live artifacts join shareables, as they already do.
--
-- events stays for one release. Migrations apply before the new Worker
-- deploys, so the old Worker may still write events in between; the trigger
-- below copies those rows. The next release drops events and the trigger.
-- The guard aborts the migration if the copy lost a row.

CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('artifact_created', 'version_published', 'comment_posted', 'artifact_viewed', 'visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed')),
  shareable_id TEXT NOT NULL,
  actor_user_id TEXT,
  subject_id TEXT,
  payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
  created_at TEXT NOT NULL,
  CHECK ((type = 'artifact_viewed') = (subject_id IS NULL)),
  CHECK (type IN ('artifact_viewed', 'link_reported', 'link_suspended', 'link_resumed') OR actor_user_id IS NOT NULL),
  CHECK (type NOT IN ('link_reported', 'link_suspended', 'link_resumed') OR actor_user_id IS NULL),
  CHECK (type NOT IN ('visibility_changed', 'link_reported', 'link_suspended', 'link_resumed', 'link_appealed') OR payload IS NOT NULL)
);
CREATE UNIQUE INDEX activities_type_subject ON activities(type, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX activities_workspace_created ON activities(workspace_id, created_at DESC, id);
CREATE INDEX activities_shareable_created ON activities(shareable_id, created_at DESC);
CREATE INDEX activities_type_created ON activities(type, created_at);
CREATE INDEX activities_type_workspace_shareable ON activities(type, workspace_id, shareable_id);

INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at)
SELECT id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at FROM events;

CREATE TABLE _migration_0146_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _migration_0146_guard (ok)
SELECT CASE WHEN (SELECT count(*) FROM activities) = (SELECT count(*) FROM events) THEN 1 ELSE 0 END;
DROP TABLE _migration_0146_guard;

CREATE TRIGGER events_copy_to_activities AFTER INSERT ON events
BEGIN
  INSERT OR IGNORE INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.type, NEW.shareable_id, NEW.actor_user_id, NEW.subject_id, NEW.payload, NEW.created_at);
END;
