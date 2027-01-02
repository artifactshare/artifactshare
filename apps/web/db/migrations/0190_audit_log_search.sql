-- Migration: 0190_audit_log_search
-- Created: 2027-01-02
-- Description: Indexes for reading the audit log by time, file, and person. The log is every row
-- with a subject_type plus three feed types, and a file is shareable_id on feed rows and
-- subject_id on the others. Rows from before 0189 get the names and emails their payload kept;
-- the rest stay NULL, and the person indexes fall back to the user id so those rows are still
-- found. admin.transfer is the former name of owner.transfer. Views and downloads move out of
-- this table; 0189 never wrote one outside development, so there is nothing to carry over.

UPDATE activities SET type = 'owner.transfer' WHERE type = 'admin.transfer';

DELETE FROM activities WHERE type IN ('artifact.view', 'artifact.download');

UPDATE activities SET
  actor_email = json_extract(payload, '$.actor_email'),
  actor_name = json_extract(payload, '$.actor_name'),
  subject_name = coalesce(
    json_extract(payload, '$.name'), json_extract(payload, '$.artifact_title')),
  subject_email = coalesce(
    json_extract(payload, '$.recipient_email'),
    json_extract(payload, '$.requester_email'),
    json_extract(payload, '$.email'))
WHERE actor_email IS NULL AND subject_name IS NULL AND subject_email IS NULL
  AND subject_type IS NOT NULL
  AND coalesce(
    json_extract(payload, '$.actor_email'), json_extract(payload, '$.name'),
    json_extract(payload, '$.artifact_title'), json_extract(payload, '$.email')) IS NOT NULL;

CREATE INDEX activities_log_created
  ON activities(workspace_id, created_at DESC, id DESC)
  WHERE subject_type IS NOT NULL
    OR type IN ('artifact_created', 'version_published', 'visibility_changed');

CREATE INDEX activities_log_file
  ON activities(workspace_id, coalesce(shareable_id, subject_id), created_at DESC, id DESC, subject_name)
  WHERE subject_type IS NOT NULL
    OR type IN ('artifact_created', 'version_published', 'visibility_changed');

CREATE INDEX activities_log_actor
  ON activities(workspace_id, coalesce(actor_email, actor_user_id), created_at DESC, id DESC)
  WHERE subject_type IS NOT NULL
    OR type IN ('artifact_created', 'version_published', 'visibility_changed');

CREATE INDEX activities_log_subject
  ON activities(workspace_id, coalesce(subject_email, subject_id), created_at DESC, id DESC)
  WHERE subject_type IS NOT NULL
    OR type IN ('artifact_created', 'version_published', 'visibility_changed');

DROP INDEX activities_audit_subject_created;
