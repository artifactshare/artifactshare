-- Migration: 0166_create_requests
-- Created: 2026-12-13
-- Description: Creates from the web forms (a project, an API token, a bot)
-- carry a key the form picks when it opens, so a retry after a lost response
-- finds what the first request made instead of making it again. One row per
-- user, kind and key: key_hash is the SHA-256 hex of the key (the key itself is
-- not stored), resource_id is the project, token or bot user the create made.
-- The row is written in the same batch as the create, so a second request
-- with the same key fails as a whole. Rows expire after a day and the
-- scheduled cleanup deletes them.

CREATE TABLE create_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('project', 'token', 'bot')),
  key_hash    TEXT NOT NULL CHECK (length(key_hash) = 64),
  resource_id TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  UNIQUE (user_id, kind, key_hash)
);
CREATE INDEX create_requests_expires_at ON create_requests(expires_at);
