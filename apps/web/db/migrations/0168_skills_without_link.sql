-- Migration: 0168_skills_without_link
-- Created: 2026-12-15
-- Description: A skill is no longer shared by link. A skill that anyone with
-- the link could open becomes visible to its workspace instead, and its link
-- expiry is cleared. The two triggers refuse a skill with visibility 'link'
-- from here on, whichever write path tries it.

UPDATE shareables
SET visibility = 'workspace', link_expires_at = NULL
WHERE artifact_kind = 'skill' AND visibility = 'link';

CREATE TRIGGER shareables_skill_not_link_insert
BEFORE INSERT ON shareables
WHEN NEW.artifact_kind = 'skill' AND NEW.visibility = 'link'
BEGIN
  SELECT RAISE(ABORT, 'a skill cannot be shared by link');
END;

CREATE TRIGGER shareables_skill_not_link_update
BEFORE UPDATE OF visibility, artifact_kind ON shareables
WHEN NEW.artifact_kind = 'skill' AND NEW.visibility = 'link'
BEGIN
  SELECT RAISE(ABORT, 'a skill cannot be shared by link');
END;
