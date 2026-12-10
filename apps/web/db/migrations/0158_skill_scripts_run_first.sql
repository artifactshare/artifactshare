-- Migration: 0158_skill_scripts_run_first
-- Created: 2026-12-10
-- Description: A skill's scripts no longer declare where they run. Every
-- script is first run on the server, and a run that needs the network, a
-- package, a command, or a file the sandbox does not have ends with a status
-- that names it, so the agent can run the script on the user's machine.
-- skill_scripts held the declarations, so it goes. skill_runs is rebuilt to
-- widen its status CHECK; 'cli-only' stays for runs refused before this.

DROP TABLE skill_scripts;

CREATE TABLE skill_runs_new (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             TEXT REFERENCES users(id) ON DELETE SET NULL,
  skill_shareable_id  TEXT NOT NULL,
  version_id          TEXT NOT NULL,
  script_path         TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN (
                        'completed', 'timeout', 'out-of-memory', 'output-too-large',
                        'needs-network', 'needs-package', 'needs-command', 'missing-file',
                        'cli-only', 'unsupported-runtime', 'skill-not-approved',
                        'rate-limited', 'repeated', 'quota-exceeded', 'busy',
                        'runner-unavailable'
                      )),
  exit_code           INTEGER,
  wall_ms             INTEGER NOT NULL CHECK (wall_ms >= 0),
  billed_lite_seconds INTEGER NOT NULL CHECK (billed_lite_seconds >= 0),
  started_at          TEXT NOT NULL
);

INSERT INTO skill_runs_new (
  id, workspace_id, user_id, skill_shareable_id, version_id, script_path,
  status, exit_code, wall_ms, billed_lite_seconds, started_at
)
SELECT
  id, workspace_id, user_id, skill_shareable_id, version_id, script_path,
  status, exit_code, wall_ms, billed_lite_seconds, started_at
FROM skill_runs;

DROP TABLE skill_runs;

ALTER TABLE skill_runs_new RENAME TO skill_runs;

CREATE INDEX skill_runs_workspace_id_started_at ON skill_runs(workspace_id, started_at);
CREATE INDEX skill_runs_user_id ON skill_runs(user_id);
