-- External posting is gone: a person whose home is another workspace can only
-- view a project, whatever role their audience entry holds. Store those
-- entries as viewers so the role on record matches what the person can do.
--
-- An entry is outside when an account with its address exists and no account
-- with that address lives in the project's workspace, the same home-workspace
-- comparison the access checks make. Addresses nobody has signed in with are
-- left alone: where they will land is unknown, and a member who signs in later
-- keeps the role they were given. updated_at keeps the time a person last
-- edited the entry.
UPDATE project_share_defaults
SET role = 'viewer'
WHERE role <> 'viewer'
  AND EXISTS (
    SELECT 1 FROM users
    WHERE lower(users.email) = lower(project_share_defaults.email)
  )
  AND NOT EXISTS (
    SELECT 1
    FROM users
    JOIN artifact_containers
      ON artifact_containers.id = project_share_defaults.project_container_id
    WHERE lower(users.email) = lower(project_share_defaults.email)
      AND users.workspace_id = artifact_containers.workspace_id
  );
