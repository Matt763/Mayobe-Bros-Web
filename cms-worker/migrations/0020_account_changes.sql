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
