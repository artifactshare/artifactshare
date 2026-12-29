-- Migration: 0183_share_slack_notification
-- Created: 2026-12-29
-- Description: Queue a project's Slack notification when its members can first see a file that
-- was created earlier, whichever change shared it. Creation keeps queueing its own. The queue is
-- written before the arrival row, whose absence is what makes the file new.

DROP TRIGGER shareables_project_arrival_update;

CREATE TRIGGER shareables_project_arrival_update
AFTER UPDATE OF visibility, container_id ON shareables
WHEN NEW.visibility <> 'private'
  AND (OLD.visibility = 'private' OR OLD.container_id IS NOT NEW.container_id)
BEGIN
  INSERT INTO slack_notification_outbox (id, container_id, shareable_id, created_at, claimed_at, claim_token)
  SELECT lower(hex(randomblob(8))), c.container_id, NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL, NULL
  FROM container_slack_channels c
  WHERE c.container_id = NEW.container_id
    AND c.last_error_status IS NULL
    AND NEW.artifact_kind <> 'skill'
    AND OLD.visibility NOT IN ('workspace', 'link')
    AND NOT EXISTS (
      SELECT 1 FROM project_arrivals pa
      WHERE pa.container_id = NEW.container_id AND pa.shareable_id = NEW.id
    )
  ON CONFLICT (shareable_id) DO UPDATE SET
    id = excluded.id,
    container_id = excluded.container_id,
    created_at = excluded.created_at,
    claimed_at = NULL,
    claim_token = NULL;

  INSERT INTO project_arrivals (container_id, shareable_id, arrived_at)
  SELECT id, NEW.id, CASE
    WHEN OLD.visibility IN ('workspace', 'link') THEN NEW.created_at
    ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  END FROM artifact_containers
  WHERE id = NEW.container_id AND kind = 'project'
  ON CONFLICT DO NOTHING;
END;
