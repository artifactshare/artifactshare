-- Migration: 0161_skill_follow_without_waiting
-- Created: 2026-12-11
-- Description: Following a GitHub folder publishes every new commit again,
-- including commits that change scripts, so nothing waits to be brought in.
-- Safety comes from the sandbox, the user's own agent asking before it runs a
-- script locally, and rolling back a version whose scripts fail far more often.

ALTER TABLE skill_sources DROP COLUMN waiting_commit;
ALTER TABLE skill_sources DROP COLUMN waiting_scripts;
