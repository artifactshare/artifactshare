-- Move security_audit_records into activities, so the security log shares
-- the one append-only table with the feed and the workspace audit log.
-- activities gains the client a record came through: oauth_client (MCP),
-- development, or cli_family (a bot token).
--
-- security_audit_records stays for one release. Migrations apply before the
-- new Worker deploys, so the old Worker may still write it in between; the
-- trigger below copies those rows. The next release drops the table.

ALTER TABLE activities ADD COLUMN client_type TEXT CHECK (client_type IS NULL OR client_type IN ('oauth_client', 'development', 'cli_family'));
ALTER TABLE activities ADD COLUMN client_id TEXT CHECK (client_type IS NOT 'oauth_client' OR client_id IS NOT NULL);

INSERT INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, client_type, client_id, created_at)
SELECT id, workspace_id, action, actor_id, subject_type, subject_id, client_type, client_id, created_at
FROM security_audit_records;

CREATE TRIGGER security_audit_records_copy_to_activities AFTER INSERT ON security_audit_records
BEGIN
  INSERT OR IGNORE INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, client_type, client_id, created_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.action, NEW.actor_id, NEW.subject_type, NEW.subject_id, NEW.client_type, NEW.client_id, NEW.created_at);
END;
