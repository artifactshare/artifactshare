-- Migration: 0159_skill_sources
-- Created: 2026-12-10
-- Description: A skill can follow a folder of a public GitHub repository.
-- skill_sources holds the folder a skill follows: repository is owner/name,
-- path is the folder inside it ('' for the top), ref is the branch, tag or
-- commit it follows (NULL for the default branch), and commit_sha is the
-- commit its current version came from. follower_id is the person whose
-- right to publish the skill new versions are published under. checked_at
-- is the last time the folder was checked, and problem says why that check
-- could not update the skill, NULL when it could. Publishing a folder from
-- the user's machine to the skill deletes the row: the skill stops following.
-- skill_versions.source_url is the GitHub folder, at its commit, a version
-- was published from, NULL for a version published from the user's machine.

CREATE TABLE skill_sources (
  shareable_id TEXT PRIMARY KEY REFERENCES shareables(id) ON DELETE CASCADE,
  repository   TEXT NOT NULL CHECK (length(repository) BETWEEN 3 AND 200),
  path         TEXT NOT NULL CHECK (length(path) <= 1024),
  ref          TEXT CHECK (ref IS NULL OR length(ref) BETWEEN 1 AND 255),
  commit_sha   TEXT NOT NULL CHECK (length(commit_sha) = 40),
  follower_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
  checked_at   TEXT NOT NULL,
  problem      TEXT
);
CREATE INDEX skill_sources_checked_at ON skill_sources(checked_at);
CREATE INDEX skill_sources_follower_id ON skill_sources(follower_id);

ALTER TABLE skill_versions ADD COLUMN source_url TEXT;
