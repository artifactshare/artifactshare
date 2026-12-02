-- Give every ordinary bot a Can post audience row on each project it posts
-- into. Until now only a private destination got one; on a workspace project
-- the bot's role came from the workspace alone. A bot that holds only the
-- roles it is given needs the row. The previous release already reads such a
-- row as Can post, which a bot holds on a workspace project anyway, so the
-- release keeps deciding every request the same. A bot that already has a row
-- on the project, at any role, keeps it. The row takes the destination's
-- creation time, and no creator, since no person added it.
INSERT INTO project_share_defaults (
  id, project_container_id, email, role, display_name, created_by_id,
  created_at, updated_at
)
SELECT
  lower(hex(randomblob(16))),
  destination.project_id,
  bot.email,
  'contributor',
  bot.name,
  NULL,
  min(destination.created_at),
  min(destination.created_at)
FROM bot_destination_projects destination
JOIN cli_family_authorities family ON family.family_id = destination.family_id
JOIN users bot ON bot.id = family.user_id
JOIN artifact_containers project ON project.id = destination.project_id
WHERE bot.kind = 'bot'
  AND family.preset = 'agent'
  AND family.status = 'active'
  AND family.bridge_authority_id IS NULL
  AND project.kind = 'project'
  AND project.workspace_id = bot.workspace_id
  AND NOT EXISTS (
    SELECT 1 FROM project_share_defaults existing
    WHERE existing.project_container_id = destination.project_id
      AND lower(existing.email) = lower(bot.email)
  )
GROUP BY destination.project_id, bot.id;
