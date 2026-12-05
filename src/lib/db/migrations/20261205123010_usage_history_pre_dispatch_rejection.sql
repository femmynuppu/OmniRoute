-- Migration: usage_history_pre_dispatch_rejection
-- Version:   20261205123010 (UTC YYYYMMDDHHMMSS; creation order, not merge order)
-- Created by `npm run db:new-migration`. Guide: docs/ops/DATABASE_GUIDE.md
--
-- Rules:
--   * Idempotent DDL: CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS,
--     DROP ... IF EXISTS, INSERT OR IGNORE. The runner wraps the file in a transaction.
--   * Do not depend on a migration with a NEWER timestamp: files apply in timestamp
--     order (old 001-241 first, then date-named ones, then ee- ones), so a
--     dependency on a newer file breaks fresh databases.
--   * Regenerate the name only while the migration is not merged. Once merged,
--     never rename or delete it (databases that applied it would run it again):
--     create a new migration instead.
--   * Before opening the PR run: npm run test:migrations:fresh
--     and npm run check:migration-numbering

-- Additive internal marker: 1 only when the server proved the request was rejected
-- BEFORE any upstream dispatch (quota parking with no attempt). NULL = eligible,
-- including every historical row. Cache completeness, the unknown-provenance banner
-- and cache denominators exclude only these proven rows; traffic counts keep them.
-- The runner skips the ADD COLUMN when replaying an existing schema.
ALTER TABLE usage_history ADD COLUMN pre_dispatch_rejection INTEGER
  CHECK (pre_dispatch_rejection IN (0, 1));
