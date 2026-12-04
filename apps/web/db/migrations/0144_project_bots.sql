-- A bot a project manager issued for one project. The managers of that
-- project may list it, give it a new token, and stop it. issued_by_id names
-- the person who issued it; it becomes NULL if that person's row is deleted.
-- A bot a workspace admin issued has no row.
CREATE TABLE project_bots (
  bot_user_id  TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  project_id   TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  issued_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX project_bots_project_id ON project_bots(project_id);
