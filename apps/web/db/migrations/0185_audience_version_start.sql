-- Migration: 0185_audience_version_start
-- Created: 2026-12-29
-- Description: The first version each audience of a file may see. A file written privately and
-- shared later must not open its earlier versions to the people it is shared with. NULL means the
-- file is not open to that audience; 0 means it was from the first version. A narrowed audience
-- starts again at the version that is current when it is opened again. Files already shared keep
-- every version visible. Triggers keep the values, so every way of sharing follows the rule.

ALTER TABLE shareables ADD COLUMN project_from_version INTEGER;
ALTER TABLE shareables ADD COLUMN workspace_from_version INTEGER;
ALTER TABLE shareables ADD COLUMN link_from_version INTEGER;
ALTER TABLE shareable_grants ADD COLUMN from_version INTEGER NOT NULL DEFAULT 0;

UPDATE shareables SET
  project_from_version = 0,
  workspace_from_version = CASE WHEN visibility IN ('workspace', 'link') THEN 0 END,
  link_from_version = CASE WHEN visibility = 'link' THEN 0 END
WHERE visibility <> 'private';

CREATE TRIGGER shareables_audience_start_insert
AFTER INSERT ON shareables
WHEN NEW.visibility <> 'private'
BEGIN
  UPDATE shareables SET
    project_from_version = 0,
    workspace_from_version = CASE WHEN NEW.visibility IN ('workspace', 'link') THEN 0 END,
    link_from_version = CASE WHEN NEW.visibility = 'link' THEN 0 END
  WHERE id = NEW.id;
END;

CREATE TRIGGER shareables_audience_start_update
AFTER UPDATE OF visibility, container_id ON shareables
WHEN OLD.visibility <> NEW.visibility OR OLD.container_id IS NOT NEW.container_id
BEGIN
  UPDATE shareables SET
    project_from_version = CASE
      WHEN NEW.visibility = 'private' THEN NULL
      WHEN OLD.visibility <> 'private' AND OLD.container_id IS NEW.container_id
        THEN OLD.project_from_version
      ELSE COALESCE((SELECT number FROM versions WHERE id = NEW.current_version_id), 0)
    END,
    workspace_from_version = CASE
      WHEN NEW.visibility NOT IN ('workspace', 'link') THEN NULL
      WHEN OLD.visibility IN ('workspace', 'link') THEN OLD.workspace_from_version
      ELSE COALESCE((SELECT number FROM versions WHERE id = NEW.current_version_id), 0)
    END,
    link_from_version = CASE
      WHEN NEW.visibility <> 'link' THEN NULL
      WHEN OLD.visibility = 'link' THEN OLD.link_from_version
      ELSE COALESCE((SELECT number FROM versions WHERE id = NEW.current_version_id), 0)
    END
  WHERE id = NEW.id;
END;

CREATE TRIGGER shareable_grants_audience_start
AFTER INSERT ON shareable_grants
BEGIN
  UPDATE shareable_grants SET from_version = COALESCE((
    SELECT versions.number FROM shareables
    JOIN versions ON versions.id = shareables.current_version_id
    WHERE shareables.id = NEW.shareable_id
  ), 0)
  WHERE shareable_id = NEW.shareable_id AND granted_email = NEW.granted_email;
END;
