-- Migration: 0188_publisher_client_app
-- Created: 2026-12-30
-- Description: Says which installed app a publisher client belongs to, so that one app can find the
-- files it made on any computer of the same person. The meeting app named its clients after the
-- computer, with these two prefixes.

ALTER TABLE publisher_clients ADD COLUMN app_id TEXT;
UPDATE publisher_clients SET app_id = 'artifactshare-meetings'
WHERE name = 'Artifact Share Meetings' OR name LIKE 'Artifact Share Meetings %'
   OR name = '議事録アプリ' OR name LIKE '議事録アプリ %';
CREATE INDEX publisher_clients_app ON publisher_clients(user_id, workspace_id, app_id);
