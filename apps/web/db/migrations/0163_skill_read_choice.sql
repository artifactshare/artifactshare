-- Migration: 0163_skill_read_choice
-- Created: 2026-12-12
-- Description: A skill read records how the skill was chosen, so the check on
-- a later share judges from that record instead of guessing. choice is
-- 'default' when the server resolved the skill as the destination's default
-- (or the skill the file's previous version followed), 'chosen' when the
-- agent asked for one skill by id, URL, name, or title. Reads logged before
-- this were default reads or reads the check compared with the default, so
-- they keep 'default'.
-- skill_declines records the user's instruction to write without any skill,
-- given when the agent reads skills before writing; a share right after it
-- is not tied to a skill and not checked.

ALTER TABLE skill_reads ADD COLUMN choice TEXT NOT NULL DEFAULT 'default' CHECK (choice IN ('default', 'chosen'));

CREATE TABLE skill_declines (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  surface          TEXT NOT NULL CHECK (surface IN ('cli', 'mcp')),
  agent_profile_id TEXT,
  declined_at      TEXT NOT NULL
);
CREATE INDEX skill_declines_user_id_declined_at ON skill_declines(user_id, declined_at);
