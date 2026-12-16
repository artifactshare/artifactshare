-- Migration: 0171_skill_source_drop_follower
-- Created: 2026-12-16
-- Description: A followed skill publishes as its owner, and no deployed
-- worker reads or writes skill_sources.follower_id any more.

DROP INDEX skill_sources_follower_id;
ALTER TABLE skill_sources DROP COLUMN follower_id;
