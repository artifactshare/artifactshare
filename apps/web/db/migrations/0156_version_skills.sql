-- The skill version an agent followed to write a version of a file. A share
-- over the CLI or MCP gets a row when the sharer read a skill shortly
-- before it; source 'read' means the row came from that read, kept in
-- matched_read_id. A version without a matching read gets no row.
CREATE TABLE version_skills (
  version_id         TEXT PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,
  skill_shareable_id TEXT NOT NULL REFERENCES shareables(id) ON DELETE CASCADE,
  skill_version_id   TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  source             TEXT NOT NULL CHECK (source IN ('read')),
  matched_read_id    TEXT REFERENCES skill_reads(id) ON DELETE SET NULL
);
CREATE INDEX version_skills_skill_shareable_id ON version_skills(skill_shareable_id);
CREATE INDEX version_skills_skill_version_id ON version_skills(skill_version_id);
CREATE INDEX version_skills_matched_read_id ON version_skills(matched_read_id);
