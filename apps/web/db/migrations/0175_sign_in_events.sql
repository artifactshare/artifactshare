-- Migration: 0175_sign_in_events
-- Created: 2026-12-25
-- Description: Record each browser sign-in, failed sign-in, and sign-out.
-- The rows go with the user they name.

CREATE TABLE sign_in_events (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('sign_in', 'sign_in_failed', 'sign_out')),
  method      TEXT CHECK (method IN ('google', 'microsoft', 'email')),
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT,
  ip_address  TEXT,
  created_at  TEXT NOT NULL,
  CHECK ((kind = 'sign_out') = (method IS NULL)),
  CHECK ((kind = 'sign_in_failed') = (reason IS NOT NULL)),
  CHECK (kind = 'sign_in_failed' OR user_id IS NOT NULL)
);
CREATE INDEX sign_in_events_user_created ON sign_in_events(user_id, created_at);
CREATE INDEX sign_in_events_created ON sign_in_events(created_at);
