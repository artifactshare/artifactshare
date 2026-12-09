-- The skill an agent reads before writing into a project. A project's
-- managers set it; it names a skill of the project's workspace.
CREATE TABLE project_default_skills (
  project_container_id TEXT PRIMARY KEY REFERENCES artifact_containers(id) ON DELETE CASCADE,
  skill_shareable_id   TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  set_by_id            TEXT REFERENCES users(id) ON DELETE SET NULL,
  set_at               TEXT NOT NULL
);
CREATE INDEX project_default_skills_skill_shareable_id ON project_default_skills(skill_shareable_id);

-- The skill a user's agent reads when the destination has no default of its
-- own. One per user and workspace, set by the user.
CREATE TABLE user_default_skills (
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  skill_shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  set_at             TEXT NOT NULL,
  PRIMARY KEY (user_id, workspace_id)
);
CREATE INDEX user_default_skills_skill_shareable_id ON user_default_skills(skill_shareable_id);

-- One row each time an agent gets a skill (not per file it reads). surface
-- is where the agent read it. agent_profile_id is the agent credential's
-- profile when there is one; it is a log value, so deleting the profile
-- leaves it in place.
CREATE TABLE skill_reads (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  version_id         TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  surface            TEXT NOT NULL CHECK (surface IN ('cli', 'mcp')),
  agent_profile_id   TEXT,
  read_at            TEXT NOT NULL
);
CREATE INDEX skill_reads_user_id_read_at ON skill_reads(user_id, read_at);
CREATE INDEX skill_reads_skill_shareable_id ON skill_reads(skill_shareable_id);
CREATE INDEX skill_reads_version_id ON skill_reads(version_id);
