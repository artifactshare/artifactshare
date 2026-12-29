-- Migration: 0182_project_arrivals
-- Created: 2026-12-29
-- Description: When the members of a project could first see a file in it. A file can be
-- shared long after it is created, so its creation time does not say when it was new to them.
-- Triggers keep the row, so upload, move, and a change of visibility all count the same. A file
-- already open to the workspace or by link is not new when it moves into a project. The row
-- stays when the file stops being shared, so sharing it again there is not new either.

CREATE TABLE project_arrivals (
  container_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  arrived_at   TEXT NOT NULL,
  PRIMARY KEY (container_id, shareable_id)
);
CREATE INDEX project_arrivals_shareable ON project_arrivals(shareable_id);

CREATE TRIGGER shareables_project_arrival_insert
AFTER INSERT ON shareables
WHEN NEW.visibility <> 'private'
BEGIN
  INSERT INTO project_arrivals (container_id, shareable_id, arrived_at)
  SELECT id, NEW.id, NEW.created_at FROM artifact_containers
  WHERE id = NEW.container_id AND kind = 'project'
  ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER shareables_project_arrival_update
AFTER UPDATE OF visibility, container_id ON shareables
WHEN NEW.visibility <> 'private'
  AND (OLD.visibility = 'private' OR OLD.container_id IS NOT NEW.container_id)
BEGIN
  INSERT INTO project_arrivals (container_id, shareable_id, arrived_at)
  SELECT id, NEW.id, CASE
    WHEN OLD.visibility IN ('workspace', 'link') THEN NEW.created_at
    ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  END FROM artifact_containers
  WHERE id = NEW.container_id AND kind = 'project'
  ON CONFLICT DO NOTHING;
END;

INSERT INTO project_arrivals (container_id, shareable_id, arrived_at)
SELECT s.container_id, s.id, s.created_at
FROM shareables s
JOIN artifact_containers c ON c.id = s.container_id
WHERE c.kind = 'project' AND s.visibility <> 'private'
ON CONFLICT DO NOTHING;
