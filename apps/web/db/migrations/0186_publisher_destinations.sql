-- Migration: 0186_publisher_destinations
-- Created: 2026-12-29
-- Description: The projects a person lets one publisher app share its own files with. Only the
-- person adds a row, on the site. An app never adds one for itself.

CREATE TABLE publisher_destinations (
  publisher_client_id TEXT NOT NULL REFERENCES publisher_clients(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES artifact_containers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (publisher_client_id, project_id)
);
CREATE INDEX publisher_destinations_project_id ON publisher_destinations(project_id);
