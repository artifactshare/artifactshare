-- Migration: 0191_shareables_skills_index
-- Created: 2027-01-02
-- Description: Skills are a handful of rows in a workspace of thousands of files. This index
-- holds only them, so listing a workspace's skills no longer reads every file in it.

CREATE INDEX shareables_workspace_skills ON shareables(workspace_id) WHERE artifact_kind = 'skill';
