-- A skill is a shareable with artifact_kind 'skill'. Each version is a
-- static_site bundle whose entrypoint is /SKILL.md, and gets one row here
-- with what its SKILL.md frontmatter declared. folder_sha256 hashes every
-- file of the version (skillFolderSha256 in @artifactshare/contract), so a
-- client can tell whether its copy of the folder matches the version.
CREATE TABLE skill_versions (
  version_id    TEXT PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE,
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  description   TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 1024),
  folder_sha256 TEXT NOT NULL
);

-- One row per script of a skill version. kind is what the script needs to
-- run: pure (nothing outside its input), network (outbound network), or
-- local (the user's own machine). size is the sandbox size it asks for.
-- Each script is a file of the same version.
CREATE TABLE skill_scripts (
  version_id TEXT NOT NULL REFERENCES skill_versions(version_id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('pure', 'network', 'local')),
  size       TEXT NOT NULL CHECK (size IN ('lite', 'basic')),
  PRIMARY KEY (version_id, path),
  FOREIGN KEY (version_id, path) REFERENCES version_files(version_id, path) ON DELETE CASCADE
);
