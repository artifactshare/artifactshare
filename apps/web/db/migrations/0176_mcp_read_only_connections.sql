-- Migration: 0176_mcp_read_only_connections
-- Created: 2026-12-26
-- Description: Remember which AI services a person connected to only read.
-- A connection without a row here reads and writes.

CREATE TABLE mcp_read_only_connections (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES oauthClient(clientId) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
