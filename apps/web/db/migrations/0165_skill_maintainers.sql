-- Migration: 0165_skill_maintainers
-- Created: 2026-12-13
-- Description: The people and bots, besides its owner, who may change a skill.
-- A skill is changed (a new version, its settings, its deletion) only by its
-- owner (shareables.owner_user_id), a row here, or an admin of its workspace;
-- its visibility and project roles never grant that. The owner is not stored
-- here. added_by_user_id is who added the row, NULL once that account is gone.

CREATE TABLE skill_maintainers (
  skill_shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  added_at           TEXT NOT NULL,
  PRIMARY KEY (skill_shareable_id, user_id)
);
CREATE INDEX skill_maintainers_user_id ON skill_maintainers(user_id);
CREATE INDEX skill_maintainers_added_by_user_id ON skill_maintainers(added_by_user_id);
