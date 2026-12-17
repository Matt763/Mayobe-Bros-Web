-- Why a session was ended by someone else (Task 15): deactivation, a removed device or a reset. Kept by the SHA-256 of
-- the session token only (no user id), so the app can say "Your account is switched off" or "This computer was
-- removed" instead of a plain "signed out". Rows older than 30 days are ignored and deleted when new ones are written.
CREATE TABLE session_ends (
  token_hash TEXT    PRIMARY KEY,
  reason     TEXT    NOT NULL CHECK (reason IN ('deactivated', 'device_removed', 'reset')),
  at         INTEGER NOT NULL
);
CREATE INDEX session_ends_at ON session_ends(at);

-- Who may still make or acknowledge setup recovery codes while recovery_acked = 0: the session that was given the codes
-- (recovery_session) or one created after they were issued (recovery_at, ms), which needed the password and the phone.
-- NULL (codes made before this migration) keeps the earlier rule.
ALTER TABLE users ADD COLUMN recovery_session TEXT;
ALTER TABLE users ADD COLUMN recovery_at INTEGER;
