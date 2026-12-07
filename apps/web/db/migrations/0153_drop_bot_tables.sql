-- Drop bot_destination_projects and project_bots. A bot is an ordinary
-- non-human member now: 0142 turned every destination into a Can post role in
-- project_share_defaults, 0152 turned project_bots.issued_by_id into the row
-- in bot_owners, and the Worker deployed with them reads neither table.
--
-- Both tables only reference others, so nothing cascades when they go and no
-- parent needs rebuilding. The cli_family_authorities foreign key that
-- bot_destination_projects declared goes with it; the index and the insert
-- trigger on each table go with their table, and are dropped by name first so
-- the migration names everything it removes.
--
-- The guard aborts the migration if a bot either table names has no
-- bot_owners row, which is the fact 0152 derived from project_bots. The roles
-- 0142 wrote are deliberately not guarded: a manager may have taken a bot's
-- role away since, and that is a decision, not lost data.

CREATE TABLE _migration_0153_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _migration_0153_guard (ok)
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM project_bots
  WHERE NOT EXISTS (
    SELECT 1 FROM bot_owners
    WHERE bot_owners.bot_user_id = project_bots.bot_user_id
  )
) THEN 1 ELSE 0 END;
INSERT INTO _migration_0153_guard (ok)
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM bot_destination_projects destination
  JOIN cli_family_authorities family
    ON family.family_id = destination.family_id
  JOIN users bot ON bot.id = family.user_id AND bot.kind = 'bot'
  WHERE NOT EXISTS (
    SELECT 1 FROM bot_owners WHERE bot_owners.bot_user_id = bot.id
  )
) THEN 1 ELSE 0 END;
DROP TABLE _migration_0153_guard;

DROP TRIGGER bot_destination_projects_validate_insert;
DROP INDEX bot_destination_projects_project_id;
DROP TABLE bot_destination_projects;

DROP INDEX project_bots_project_id;
DROP TABLE project_bots;
