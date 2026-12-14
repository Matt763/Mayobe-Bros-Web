-- Usernames, the owner's first run and temporary passwords (design 2026-12-14, docs/superpowers/specs/2026-12-14-first-run-and-password-policy-design.md).
-- Written for the REAL schema (0001 to 0017 are applied on the remote database, which holds no people yet) and for a fresh one.
-- NOT idempotent (ALTER TABLE ADD COLUMN cannot be repeated): `wrangler d1 migrations apply` runs it exactly once. Nothing is
-- converted or deleted: every new column is nullable or has a default, so the people and invitations that already exist stay valid.

-- The name a person signs in with. Lowercase letters, digits, dot, underscore and hyphen, 3 to 30 characters, unique.
-- NULL for a person invited without one. WHO IT REACHES (security review, 2026-12-14): a person WITH a username is reached
-- only by it; their email finds nobody, like an unknown name (so a username can never be paired with an email by asking). A
-- person WITHOUT a username is reached by their email as before. That only works if a username can never look like an email:
-- the CHECK below refuses an "@" (twice: through the allowed set, and by name), as cms-worker/src/username.js does first.
-- The CHECK is the database's own guard behind the Worker's checks; GLOB is case-sensitive, so an upper-case letter is refused.
ALTER TABLE users ADD COLUMN username TEXT
  CHECK (username IS NULL OR (length(username) BETWEEN 3 AND 30 AND username NOT GLOB '*[^a-z0-9._-]*' AND instr(username, '@') = 0));
CREATE UNIQUE INDEX users_username ON users(lower(username)) WHERE username IS NOT NULL;

-- The owner's first run: HMAC-SHA-256(PEPPER, "boot:" + key) of the initial password's Argon2id key, and when it stops
-- working (24 hours). Both are set only by scripts/owner-invite.mjs --first-run and cleared for good (NULL) the moment the
-- owner creates their own password. The password itself is never stored and never reaches the Worker.
ALTER TABLE users ADD COLUMN bootstrap_hash TEXT;
ALTER TABLE users ADD COLUMN bootstrap_expires_at INTEGER;

-- One credential per person stays true: a temporary password is a row of `invites` (the one-credential table) with
-- kind 'temp'. code_hash is HMAC-SHA-256(PEPPER, "tmp:" + text) (an invitation key is "inv:" + key, so one can never
-- pass for the other), expires_at 15 minutes (first run) or 24 hours (owner reset), tries the wrong tries so far (the 5th starts a cooldown, see locked_until).
ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite', 'temp'));
ALTER TABLE invites ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN created_at INTEGER;
-- A temporary password is never killed by wrong tries (a stranger who knows the public username could do that): after 5 wrong
-- tries it is refused until this time (5 minutes later), then it works again if it has not expired. NULL = not cooling down.
ALTER TABLE invites ADD COLUMN locked_until INTEGER;

-- First-run emails sent per person, counted BEFORE sending: at most 1 in 5 minutes and 5 in 24 hours. Rows older than a
-- day are deleted by the next first-run request.
CREATE TABLE temp_mail_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at      INTEGER NOT NULL
);
CREATE INDEX temp_mail_log_user ON temp_mail_log(user_id, at);
