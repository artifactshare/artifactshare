-- Migration: 0192_share_history_indexes
-- Created: 2027-01-02
-- Description: Recipient suggestions start from what one person shared before. These indexes
-- lead to that person's rows instead of every grant and project audience on the platform.

CREATE INDEX shareable_grants_granted_by ON shareable_grants(granted_by, granted_at DESC);
CREATE INDEX project_share_defaults_created_by ON project_share_defaults(created_by_id, updated_at DESC);
