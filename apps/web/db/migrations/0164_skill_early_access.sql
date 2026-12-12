-- Migration: 0164_skill_early_access
-- Created: 2026-12-12
-- Description: Workspace owners and admins apply for early access to skills,
-- and operators approve or decline each application.
-- skill_early_access_requests holds one row per application. A workspace has at
-- most one pending or approved application; a declined, withdrawn or revoked
-- row stays as history and a new application gets a new row.
-- workspace_feature_grants turns a workspace feature flag on for one workspace
-- regardless of the flag service, so an approval takes effect at once.
-- skill_early_access_submit_windows counts one user's submissions in the
-- current hour, so a user can submit at most 5 times an hour.

CREATE TABLE skill_early_access_requests (
  id                   TEXT PRIMARY KEY,
  workspace_id         TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  use_cases            TEXT NOT NULL CHECK (json_valid(use_cases) AND json_type(use_cases) = 'array' AND json_array_length(use_cases) > 0),
  ai_tools             TEXT NOT NULL CHECK (json_valid(ai_tools) AND json_type(ai_tools) = 'array' AND json_array_length(ai_tools) > 0),
  note                 TEXT CHECK (note IS NULL OR length(note) <= 500),
  source               TEXT CHECK (source IS NULL OR length(source) <= 64),
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn', 'revoked')),
  decline_reason       TEXT CHECK (decline_reason IS NULL OR length(decline_reason) <= 1000),
  decided_by_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at           TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK ((status = 'declined') = (decline_reason IS NOT NULL))
);
CREATE UNIQUE INDEX skill_early_access_requests_one_open
  ON skill_early_access_requests(workspace_id) WHERE status IN ('pending', 'approved');
CREATE INDEX skill_early_access_requests_workspace_created
  ON skill_early_access_requests(workspace_id, created_at DESC);
CREATE INDEX skill_early_access_requests_status_created
  ON skill_early_access_requests(status, created_at);
CREATE INDEX skill_early_access_requests_requested_by
  ON skill_early_access_requests(requested_by_user_id);
CREATE INDEX skill_early_access_requests_decided_by
  ON skill_early_access_requests(decided_by_user_id);
CREATE INDEX skill_early_access_requests_note_decided
  ON skill_early_access_requests(decided_at) WHERE note IS NOT NULL;

CREATE TABLE workspace_feature_grants (
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  flag               TEXT NOT NULL,
  granted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at         TEXT NOT NULL,
  PRIMARY KEY (workspace_id, flag)
);
CREATE INDEX workspace_feature_grants_granted_by
  ON workspace_feature_grants(granted_by_user_id);

CREATE TABLE skill_early_access_submit_windows (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  hour_start  INTEGER NOT NULL,
  admissions  INTEGER NOT NULL CHECK (admissions BETWEEN 1 AND 5)
);
