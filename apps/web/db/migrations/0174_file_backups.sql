-- Migration: 0174_file_backups
-- Created: 2026-12-25
-- Description: Track the second copy of each file body of a paid workspace.
-- The rows outlive the versions they came from, so they have no foreign key.

CREATE TABLE file_backups (
  r2_key             TEXT PRIMARY KEY,
  copied_at          TEXT,
  unreferenced_since TEXT
);
CREATE INDEX file_backups_uncopied ON file_backups(r2_key) WHERE copied_at IS NULL;
CREATE INDEX file_backups_unreferenced_since ON file_backups(unreferenced_since) WHERE unreferenced_since IS NOT NULL;
