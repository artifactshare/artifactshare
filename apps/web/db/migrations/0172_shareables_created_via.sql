-- Migration: 0172_shareables_created_via
-- Created: 2026-12-18
-- Description: Record the channel (web, cli, mcp) that created each new
-- shareable. Existing rows stay NULL because the channel cannot be derived
-- from stored data.

ALTER TABLE shareables ADD COLUMN created_via TEXT CHECK (created_via IS NULL OR created_via IN ('web', 'cli', 'mcp'));
