-- Emailed sign-in codes, remembered devices and the send counters (owner's decisions 2026-12-09).

-- One emailed code: for signing in ('login') or accepting an invite ('accept'), bound to the person and to the device
-- (SHA-256 of the app's device id) that asked for it. code_hash = HMAC-SHA-256(PEPPER, id || code): never the code.
-- Valid 10 minutes, used once (used_at), at most 5 tries (tries is raised BEFORE each comparison).
CREATE TABLE login_challenges (
  id          TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     TEXT    NOT NULL CHECK (purpose IN ('login', 'accept')),
  code_hash   TEXT    NOT NULL,
  device_hash TEXT    NOT NULL,
  sent_at     INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  tries       INTEGER NOT NULL DEFAULT 0,
  used_at     INTEGER
);
CREATE INDEX login_challenges_user ON login_challenges(user_id, purpose, sent_at);

-- The computers a person signs in from. id_hash = SHA-256 of the app's random device id (the id itself is never
-- stored). A removed device (removed_at) signing in again is revived and counts as new (an alert goes out).
CREATE TABLE devices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id_hash    TEXT    NOT NULL,
  name       TEXT    NOT NULL DEFAULT '',
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL,
  removed_at INTEGER,
  UNIQUE (user_id, id_hash)
);

-- The device a session was started on (NULL for sessions started before this migration).
ALTER TABLE sessions ADD COLUMN device_id INTEGER REFERENCES devices(id);
CREATE INDEX sessions_device ON sessions(device_id);

-- Every email the CMS tried to send, counted BEFORE sending ('code', 'alert'), and every failed send ('fail': lets a
-- phone code + recovery code sign in for 10 minutes without an email). Rows older than a day are deleted.
CREATE TABLE mail_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  kind    TEXT    NOT NULL CHECK (kind IN ('code', 'alert', 'fail')),
  at      INTEGER NOT NULL
);
CREATE INDEX mail_log_user ON mail_log(user_id, kind, at);

-- Emails sent per UTC day by the whole CMS (at most 200).
CREATE TABLE mail_daily (
  day TEXT    PRIMARY KEY,
  n   INTEGER NOT NULL
);
