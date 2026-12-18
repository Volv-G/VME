-- Once, on a database made before badges could be changed on their own
-- (schema.sql has this column for a new one). Not idempotent: a second
-- run fails with "duplicate column", which is harmless.
--   npx wrangler d1 execute vme-site --remote --file=migrations/2026-12-badges.sql
ALTER TABLE schedule_edits ADD COLUMN logo TEXT;
