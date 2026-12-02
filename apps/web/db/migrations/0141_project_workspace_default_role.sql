-- The role that members of a project's workspace hold on a workspace-scope
-- project when no audience entry gives them more. 'contributor' keeps what
-- every member could do before this column existed: view, post, and update
-- another poster's file. 'viewer' lets them only view. Adding the column with
-- a default leaves every existing project and every insert from the previous
-- release unchanged.
ALTER TABLE artifact_containers
  ADD COLUMN workspace_default_role TEXT NOT NULL DEFAULT 'contributor'
  CHECK (workspace_default_role IN ('viewer', 'contributor'));
