-- External posting was removed in the previous release, and since then nothing
-- reads or writes this flag.
ALTER TABLE workspaces DROP COLUMN external_posting_enabled;
