-- Migration: 0162_workspace_skill_settings
-- Created: 2026-12-11
-- Description: A workspace can name a default skill, used when neither the
-- destination project nor the user has one, and can choose whether skills
-- published from GitHub follow their source by default.
-- workspace_skill_settings.follow_sources is 1 when a new GitHub skill follows
-- its folder unless its publisher pins it, 0 when it stays on the commit it was
-- published from unless its publisher asks to follow.
-- skill_sources.follows is 0 for a pinned skill: the hourly check then records
-- a newer commit in newer_commit instead of publishing it, and readers are told
-- an update is available.

CREATE TABLE workspace_skill_settings (
  workspace_id               TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  default_skill_shareable_id TEXT REFERENCES shareables(id) ON DELETE SET NULL,
  follow_sources             INTEGER NOT NULL DEFAULT 1 CHECK (follow_sources IN (0, 1)),
  updated_by_id              TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at                 TEXT NOT NULL
);
CREATE INDEX workspace_skill_settings_default_skill_shareable_id ON workspace_skill_settings(default_skill_shareable_id);

ALTER TABLE skill_sources ADD COLUMN follows INTEGER NOT NULL DEFAULT 1 CHECK (follows IN (0, 1));
ALTER TABLE skill_sources ADD COLUMN newer_commit TEXT CHECK (newer_commit IS NULL OR length(newer_commit) = 40);
