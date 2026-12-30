-- Migration: 0187_app_installations
-- Created: 2026-12-30
-- Description: One row per computer on which a person signed in to an installed app, with the name
-- that computer gave. The id is the authorization code id its refresh tokens share.

CREATE TABLE app_installations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX app_installations_user_id ON app_installations(user_id, client_id);

-- Refresh tokens now last 180 days unless their resource says less. MCP connections keep 30 days.
UPDATE oauthResource SET refreshTokenTtl = 2592000
WHERE identifier = 'https://artifactshare.com/mcp' AND refreshTokenTtl IS NULL;
