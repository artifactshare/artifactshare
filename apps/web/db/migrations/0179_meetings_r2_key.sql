-- Migration: 0179_meetings_r2_key
-- Created: 2026-12-28
-- Description: Where in R2 the transcript, the notes and the app's data of a meeting are. They grow
-- with every recorded hour, so they no longer belong in D1. NULL until the row's text is copied.

ALTER TABLE meetings ADD COLUMN r2_key TEXT;
