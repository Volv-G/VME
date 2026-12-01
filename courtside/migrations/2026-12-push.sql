-- Once, on a database made before notifications (schema.sql has this
-- table for a new one). Safe to run again.
--   npx wrangler d1 execute vme-site --remote --file=migrations/2026-12-push.sql
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
