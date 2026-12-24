-- Migration: 0173_api_tokens_unused_notice
-- Created: 2026-12-24
-- Description: Record when the owner of an unused API token was told that the
-- token will expire. A token that stays unused after the notice is revoked.

ALTER TABLE api_tokens ADD COLUMN unused_notice_at TEXT;
