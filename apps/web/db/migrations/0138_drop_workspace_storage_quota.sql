-- Every reader derives the quota from plan and self_upload_enabled
-- (workspaceStorageQuotaSql), and since the previous release nothing writes it.
ALTER TABLE workspaces DROP COLUMN storage_quota_bytes;
