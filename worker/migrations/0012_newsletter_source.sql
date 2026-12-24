-- Newsletter: how an address reached the list. Apply with:  npx wrangler d1 migrations apply mayobe-engage --remote
--   'site'    the public form, confirmed by the reader (double opt-in). Every row that exists before this migration.
--   'manual'  typed in by the team in the admin app (POST /v1/admin/newsletter/add)
--   'import'  from a list the team brought in through the admin app (the same route)
-- Apply it BEFORE deploying the Worker that reads the column. Not safe to run twice by hand (SQLite has no ADD COLUMN IF NOT
-- EXISTS); `wrangler d1 migrations apply` runs each file once.
ALTER TABLE newsletter_subscribers ADD COLUMN source TEXT NOT NULL DEFAULT 'site';
