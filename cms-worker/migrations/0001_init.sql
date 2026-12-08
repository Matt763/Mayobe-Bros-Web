-- CMS: people, sign-in, audit and drafts. All times are INTEGER milliseconds since 1970 (Date.now()).

CREATE TABLE users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT    NOT NULL UNIQUE,
  name         TEXT    NOT NULL,
  role         TEXT    NOT NULL CHECK (role IN ('owner', 'admin', 'publisher')),
  salt         TEXT,                          -- password salt (NULL until the invite is accepted)
  pw_hash      TEXT,                          -- password hash (with the PEPPER secret)
  totp_enc     TEXT,                          -- TOTP secret, encrypted with TOTP_KEY
  totp_on      INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1,
  profile_json TEXT    NOT NULL DEFAULT '{}',
  photo_key    TEXT,                          -- R2 key of the profile photo
  created_at   INTEGER NOT NULL
);

CREATE TABLE invites (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id         TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT    NOT NULL UNIQUE,
  device     TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  seen_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE recovery_codes (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT    NOT NULL,
  used_at   INTEGER,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE login_fails (
  key      TEXT    PRIMARY KEY,               -- e.g. an address or a network
  n        INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  until    INTEGER                            -- locked until this time
);

CREATE TABLE audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  actor_id    INTEGER REFERENCES users(id),
  action      TEXT    NOT NULL,
  target      TEXT,
  detail_json TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit(at);

CREATE TABLE drafts (
  id         TEXT    PRIMARY KEY,
  slug       TEXT    NOT NULL,
  author_id  INTEGER NOT NULL REFERENCES users(id),
  data_json  TEXT    NOT NULL DEFAULT '{}',   -- front matter
  body       TEXT    NOT NULL DEFAULT '',
  base_blob  TEXT,                            -- git blob sha of the live file the draft started from
  live_slug  TEXT,                            -- slug of the published post this draft edits (NULL for a new post)
  status     TEXT    NOT NULL DEFAULT 'draft',
  rev        INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  commit_oid TEXT                             -- commit that published it
);
CREATE INDEX drafts_author ON drafts(author_id);
CREATE INDEX drafts_slug ON drafts(slug);

CREATE TABLE draft_versions (
  draft_id  TEXT    NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  n         INTEGER NOT NULL,
  data_json TEXT    NOT NULL,
  body      TEXT    NOT NULL,
  saved_at  INTEGER NOT NULL,
  saved_by  INTEGER REFERENCES users(id),
  PRIMARY KEY (draft_id, n)
);

CREATE TABLE draft_media (
  draft_id TEXT    NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  name     TEXT    NOT NULL,
  bytes    INTEGER NOT NULL,
  sha256   TEXT    NOT NULL,
  PRIMARY KEY (draft_id, name)
);
