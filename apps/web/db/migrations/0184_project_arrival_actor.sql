-- Migration: 0184_project_arrival_actor
-- Created: 2026-12-29
-- Description: Who shared a file with a project some time after it was created. NULL for a file
-- that was visible from its creation, which the activity feed already shows as an addition.

ALTER TABLE project_arrivals ADD COLUMN actor_user_id TEXT;
CREATE INDEX project_arrivals_shared
  ON project_arrivals(arrived_at DESC, shareable_id)
  WHERE actor_user_id IS NOT NULL;
