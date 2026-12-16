-- Migration: 0169_github_installations
-- Created: 2026-12-16
-- Description: GitHub App installations a workspace may read repositories
-- through. installation_id is GitHub's id for the installation, so one
-- installation belongs to at most one workspace; a workspace may have several.
-- A workspace admin links a row after GitHub confirms that the admin's GitHub
-- account can access the installation. Uninstalling the App on GitHub deletes
-- the row (GitHub never reuses an installation id); suspending it sets
-- suspended_at, and unsuspending clears it.

CREATE TABLE github_installations (
  installation_id INTEGER PRIMARY KEY CHECK (installation_id > 0),
  account_login   TEXT NOT NULL CHECK (length(account_login) BETWEEN 1 AND 100),
  account_type    TEXT NOT NULL CHECK (account_type IN ('Organization', 'User')),
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  linked_by_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  linked_at       TEXT NOT NULL,
  suspended_at    TEXT
);
CREATE INDEX github_installations_workspace_id ON github_installations(workspace_id);
CREATE INDEX github_installations_linked_by_id ON github_installations(linked_by_id);
