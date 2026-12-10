-- Migration: 0160_skill_follow_safety
-- Created: 2026-12-10
-- Description: Following a GitHub folder stays safe when nobody watches it,
-- and a script's result for a version is remembered.
-- skill_sources:
--   failures counts checks in a row that could not update the skill, and
--   next_check_at is when the folder is checked again; it moves further out
--   while checks keep failing.
--   waiting_commit is a newer commit that changes scripts, held until someone
--   who can publish the skill brings it in; waiting_scripts is the JSON list
--   of the script paths it changes.
--   followed_version_id is the version following published last, and
--   previous_version_id the version that was current before it; while
--   followed_at is recent, the new version's script results are compared with
--   the previous version's, and a clearly worse new version is replaced by
--   the previous version's files. rolled_back_commit is the commit that was
--   replaced; following waits for a newer commit than it.
-- skill_runs:
--   size is the sandbox size the run ended on, args_sha256 the hash of its
--   arguments, and detail the JSON of what it needed (hosts, a package, a
--   command, or a file), so a later run of the same version, script and
--   arguments can start at the size that worked or answer without running.

ALTER TABLE skill_sources ADD COLUMN failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0);
ALTER TABLE skill_sources ADD COLUMN next_check_at TEXT NOT NULL DEFAULT '';
UPDATE skill_sources SET next_check_at = checked_at;
ALTER TABLE skill_sources ADD COLUMN waiting_commit TEXT CHECK (waiting_commit IS NULL OR length(waiting_commit) = 40);
ALTER TABLE skill_sources ADD COLUMN waiting_scripts TEXT;
ALTER TABLE skill_sources ADD COLUMN followed_version_id TEXT;
ALTER TABLE skill_sources ADD COLUMN previous_version_id TEXT;
ALTER TABLE skill_sources ADD COLUMN followed_at TEXT;
ALTER TABLE skill_sources ADD COLUMN rolled_back_commit TEXT CHECK (rolled_back_commit IS NULL OR length(rolled_back_commit) = 40);
DROP INDEX skill_sources_checked_at;
CREATE INDEX skill_sources_next_check_at ON skill_sources(next_check_at);
CREATE INDEX skill_sources_followed_at ON skill_sources(followed_at) WHERE followed_at IS NOT NULL;

ALTER TABLE skill_runs ADD COLUMN size TEXT CHECK (size IS NULL OR size IN ('lite', 'basic'));
ALTER TABLE skill_runs ADD COLUMN args_sha256 TEXT;
ALTER TABLE skill_runs ADD COLUMN detail TEXT;
CREATE INDEX skill_runs_version_id_script_path ON skill_runs(version_id, script_path, started_at);
