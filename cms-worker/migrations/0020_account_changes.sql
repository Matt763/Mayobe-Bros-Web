-- Account management (design 2026-12-15, Part A of docs/superpowers/specs/2026-12-15-keys-accounts-updates-design.md).
-- Written for the REAL schema (0001 to 0019) and for a fresh one. Plain SQL, no data. Every statement is IF NOT EXISTS, so it can
-- be read and applied again without harm. NOT applied by the agents: the owner runs `wrangler d1 migrations apply`.
--
-- `email_changes`: ONE pending change of a person's own email (PRIMARY KEY user_id: a new request replaces the old one).
--   new_email    the address the one-time password (OTP) was sent to, lower case. It is shown to nobody but the person.
--   otp_hash     HMAC-SHA-256(PEPPER, "ec:<user id>:<OTP>") of the 8-character email OTP (never the OTP itself)
--   expires_at   10 minutes after the request, ms
--   tries        wrong OTPs so far; the 5th wrong one deletes the row
-- The email only changes when the OTP that was sent to the NEW address is given back (POST /v1/me/email/confirm).
CREATE TABLE IF NOT EXISTS email_changes (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  new_email  TEXT    NOT NULL CHECK (length(new_email) BETWEEN 3 AND 254),
  otp_hash   TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  tries      INTEGER NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 5),
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS email_changes_expires ON email_changes(expires_at);

-- `step_up_once` (fix round 2026-12-15): a fresh authenticator OTP given for ONE kind of action, used up by that action and good for
-- 2 minutes. `email` (a new email address), `authreset` (the owner resets a member's authenticator) and `delete` (the owner deletes a
-- member) each need their own; the shared 5-minute window (`step_up`) opens none of them. Bound to ONE session (deleted with it).
CREATE TABLE IF NOT EXISTS step_up_once (
  session_id TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  purpose    TEXT    NOT NULL CHECK (purpose IN ('email', 'authreset', 'delete')),
  at         INTEGER NOT NULL,
  PRIMARY KEY (session_id, purpose)
) WITHOUT ROWID;

-- Two sign-in names that differ only by dots, underscores, hyphens or capitals are one name ("mclean.mbaga" and "mclean_mbaga").
-- The look-alike letters (rn and m, 0 and o, 1, i and l) are compared by the Worker (username.js usernameSkeleton) on top of this.
CREATE UNIQUE INDEX IF NOT EXISTS users_username_fold
  ON users (replace(replace(replace(lower(username), '.', ''), '_', ''), '-', '')) WHERE username IS NOT NULL;
