-- Migration: 0180_meetings_text_only_in_r2
-- Created: 2026-12-28
-- Description: Every meeting has its text in R2, so r2_key becomes required and the text columns
-- optional. The columns stay for the Worker that is still running while this applies; the next
-- migration drops them. A row that was never copied has a NULL key and stops this migration.

CREATE TABLE meetings_new (
  shareable_id     TEXT PRIMARY KEY REFERENCES shareables(id) ON DELETE CASCADE,
  recorder_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at       TEXT NOT NULL,
  seconds          INTEGER NOT NULL CHECK (seconds >= 0),
  r2_key           TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  transcript       TEXT,
  notes            TEXT,
  app_data         TEXT
);
INSERT INTO meetings_new
  (shareable_id, recorder_user_id, started_at, seconds, r2_key, updated_at, transcript, notes, app_data)
  SELECT shareable_id, recorder_user_id, started_at, seconds, r2_key, updated_at, transcript, notes, app_data
  FROM meetings;
DROP TABLE meetings;
ALTER TABLE meetings_new RENAME TO meetings;
CREATE INDEX meetings_recorder_started ON meetings(recorder_user_id, started_at DESC);
