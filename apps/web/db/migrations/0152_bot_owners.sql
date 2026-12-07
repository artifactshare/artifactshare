-- One responsible person per bot. owner_user_id names the member who answers
-- for the bot: they and the workspace admins give it a new token, stop it and
-- hand it over. It becomes NULL when that person's row is deleted, which
-- leaves the bot ownerless, and a bot without a row here is ownerless too.
-- owner_left_notice_at records that the workspace admins were told the bot
-- has no active owner, so the daily job tells them once, and it is the day
-- the 30 days to the automatic stop start.
CREATE TABLE bot_owners (
  bot_user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  owner_user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  owner_left_notice_at TEXT
);
CREATE INDEX bot_owners_owner_user_id ON bot_owners(owner_user_id);

-- Every bot gets a row, so the owner of each one is decided in one place.
INSERT INTO bot_owners (bot_user_id) SELECT id FROM users WHERE kind = 'bot';

-- The owner is the person the source data already records as having made the
-- bot: issued_by_id for a bot made from a project page.
UPDATE bot_owners SET owner_user_id = (
  SELECT issued.issued_by_id FROM project_bots issued
  JOIN users maker ON maker.id = issued.issued_by_id AND maker.kind = 'human'
  WHERE issued.bot_user_id = bot_owners.bot_user_id
);

-- Otherwise the actor on the bot's own bot.create record. A bot whose maker
-- is in neither source stays ownerless, and the daily job tells the admins.
UPDATE bot_owners SET owner_user_id = (
  SELECT made.actor_user_id FROM activities made
  JOIN users maker ON maker.id = made.actor_user_id AND maker.kind = 'human'
  WHERE made.type = 'bot.create'
    AND made.subject_type = 'user'
    AND made.subject_id = bot_owners.bot_user_id
  ORDER BY made.created_at
  LIMIT 1
) WHERE owner_user_id IS NULL;

-- owner_left_notice_at stays empty on purpose. The notice it replaces said
-- only that the creator had left, with no stop date, so the next run sends
-- the owner notice once and the 30 days are counted from there.
ALTER TABLE bot_inventory DROP COLUMN creator_left_notice_at;
