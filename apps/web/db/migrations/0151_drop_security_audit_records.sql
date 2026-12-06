-- Drop security_audit_records. 0150 moved the security log into activities
-- and the Worker deployed with it writes only activities.
-- The guard aborts the migration if a security record is missing from
-- activities.

CREATE TABLE _migration_0151_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _migration_0151_guard (ok)
SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM security_audit_records
  WHERE NOT EXISTS (SELECT 1 FROM activities WHERE activities.id = security_audit_records.id)
) THEN 1 ELSE 0 END;
DROP TABLE _migration_0151_guard;

DROP TRIGGER security_audit_records_copy_to_activities;
DROP TABLE security_audit_records;
