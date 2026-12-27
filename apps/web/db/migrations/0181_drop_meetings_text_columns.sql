-- Migration: 0181_drop_meetings_text_columns
-- Created: 2026-12-28
-- Description: No Worker reads or writes these columns since 0180. The text of a meeting is in R2.

ALTER TABLE meetings DROP COLUMN transcript;
ALTER TABLE meetings DROP COLUMN notes;
ALTER TABLE meetings DROP COLUMN app_data;
