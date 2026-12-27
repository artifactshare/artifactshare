-- Migration: 0178_meetings_app_data
-- Created: 2026-12-28
-- Description: Keep what the recorder app knows about a meeting and the minutes do not say: when in
-- the recording a decision was made, the to-dos as items, and the meeting that this one continues.
-- The app chooses the shape. NULL for a meeting that an older version of the app saved.

ALTER TABLE meetings ADD COLUMN app_data TEXT CHECK (app_data IS NULL OR json_valid(app_data));
