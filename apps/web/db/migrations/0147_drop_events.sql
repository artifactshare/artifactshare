-- Drop events and its copy trigger. 0146 moved the history into activities
-- and the Worker deployed with it writes only activities.
-- The guard aborts the migration if an events row is missing from activities.

CREATE TABLE _migration_0147_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _migration_0147_guard (ok)
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM events
  WHERE NOT EXISTS (SELECT 1 FROM activities WHERE activities.id = events.id)
) THEN 1 ELSE 0 END;
DROP TABLE _migration_0147_guard;

DROP TRIGGER events_copy_to_activities;
DROP TABLE events;
