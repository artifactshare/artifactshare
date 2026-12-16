-- Migration: 0170_skill_source_installation
-- Created: 2026-12-16
-- Description: The GitHub App installation a skill's folder is read through.
-- NULL reads the repository anonymously, as for a public repository. Unlinking
-- or uninstalling the installation deletes its github_installations row, which
-- clears this column; the next check then looks for another installation of
-- the workspace that can read the repository.

ALTER TABLE skill_sources ADD COLUMN installation_id INTEGER REFERENCES github_installations(installation_id) ON DELETE SET NULL;
CREATE INDEX skill_sources_installation_id ON skill_sources(installation_id);
