-- Per-bot lifecycle facts for the bot inventory. last_used_at is the last
-- time the bot's credential authenticated a request, written at most once a
-- day. unused_notice_at and creator_left_notice_at record that the workspace
-- admins were told, so the daily job does not tell them twice. A bot without
-- a row has never been used and never been noticed.
CREATE TABLE bot_inventory (
  bot_user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_used_at           TEXT,
  unused_notice_at       TEXT,
  creator_left_notice_at TEXT
);

-- Before this table, only a credential refresh left a trace of use.
INSERT INTO bot_inventory (bot_user_id, last_used_at)
SELECT c.user_id, max(c.last_used_at)
FROM cli_refresh_credentials c
JOIN users u ON u.id = c.user_id
WHERE u.kind = 'bot' AND c.last_used_at IS NOT NULL
GROUP BY c.user_id;
