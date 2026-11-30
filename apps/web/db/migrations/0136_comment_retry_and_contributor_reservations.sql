-- A comment post that is sent again with the same client mutation id names the
-- message it already created, so a retried request cannot add a duplicate.
ALTER TABLE comment_messages ADD COLUMN client_mutation_id TEXT
  CHECK (client_mutation_id IS NULL OR length(client_mutation_id) BETWEEN 1 AND 128);
CREATE UNIQUE INDEX comment_messages_client_mutation
  ON comment_messages(created_by_id, client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;

-- One row per upload that holds a contributor slot until it commits, is
-- released, or expires. A counter on workspace_members could not tell a live
-- upload from an abandoned one.
CREATE TABLE contributor_slot_reservations (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX contributor_slot_reservations_member
  ON contributor_slot_reservations(workspace_id, user_id, expires_at);
