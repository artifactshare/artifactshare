-- Contributor slots are held by contributor_slot_reservations rows since 0136,
-- so nothing reads or increments the per-member counter any more.
ALTER TABLE workspace_members DROP COLUMN pending_uploads;
