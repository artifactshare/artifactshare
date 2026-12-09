-- One row per run_skill_script call that names a script of a skill the
-- caller can open: the runs the server executed and the ones it refused.
-- It is for usage reporting; the per-workspace gate in the skill runner
-- Worker keeps its own counters and never reads it. skill_shareable_id,
-- version_id and script_path are log values without foreign keys, so a
-- deleted skill keeps its usage. billed_lite_seconds is the slot time in
-- lite-equivalent seconds (a basic script counts four times), 0 when the
-- run never got a slot.
CREATE TABLE skill_runs (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             TEXT REFERENCES users(id) ON DELETE SET NULL,
  skill_shareable_id  TEXT NOT NULL,
  version_id          TEXT NOT NULL,
  script_path         TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN (
                        'completed', 'timeout', 'out-of-memory', 'output-too-large',
                        'cli-only', 'unsupported-runtime', 'skill-not-approved',
                        'rate-limited', 'repeated', 'quota-exceeded', 'busy',
                        'runner-unavailable'
                      )),
  exit_code           INTEGER,
  wall_ms             INTEGER NOT NULL CHECK (wall_ms >= 0),
  billed_lite_seconds INTEGER NOT NULL CHECK (billed_lite_seconds >= 0),
  started_at          TEXT NOT NULL
);
CREATE INDEX skill_runs_workspace_id_started_at ON skill_runs(workspace_id, started_at);
CREATE INDEX skill_runs_user_id ON skill_runs(user_id);
