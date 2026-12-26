-- Migration: 0177_meetings
-- Created: 2026-12-26
-- Description: What a recorded meeting has besides its minutes. The minutes are the body of the file,
-- so whoever the file is shared with reads them. The transcript and the notes stay here instead,
-- because only the person who recorded the meeting may read them, even after the file changes hands.

CREATE TABLE meetings (
  shareable_id     TEXT PRIMARY KEY REFERENCES shareables(id) ON DELETE CASCADE,
  recorder_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at       TEXT NOT NULL,
  seconds          INTEGER NOT NULL CHECK (seconds >= 0),
  transcript       TEXT NOT NULL CHECK (json_valid(transcript)),
  notes            TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX meetings_recorder_started ON meetings(recorder_user_id, started_at DESC);
