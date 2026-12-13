-- Migration: 0167_skill_copies
-- Created: 2026-12-13
-- Description: Where a skill made with "make my own copy" came from. One row
-- per copy (shareable_id). source_shareable_id is the skill it was copied
-- from and source_version_id the version whose files it took, each NULL once
-- that skill or version is deleted. source_name and source_number keep the
-- name and version number the copy was made from, so the copy can still say
-- where it came from after the original is gone. A copy does not follow the
-- original: nothing reads this table to update the copy.

CREATE TABLE skill_copies (
  shareable_id        TEXT PRIMARY KEY REFERENCES shareables(id) ON DELETE CASCADE,
  source_shareable_id TEXT REFERENCES shareables(id) ON DELETE SET NULL,
  source_version_id   TEXT REFERENCES versions(id) ON DELETE SET NULL,
  source_name         TEXT NOT NULL CHECK (length(source_name) BETWEEN 1 AND 64),
  source_number       INTEGER NOT NULL CHECK (source_number >= 1),
  copied_at           TEXT NOT NULL
);
CREATE INDEX skill_copies_source_shareable_id ON skill_copies(source_shareable_id);
CREATE INDEX skill_copies_source_version_id ON skill_copies(source_version_id);
