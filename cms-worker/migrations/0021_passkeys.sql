-- Passkeys (Part P, design 2026-12-15). Written for the REAL schema (0001 to 0020) and for a fresh one. Plain SQL, no data kept
-- from before. NOT applied by the agents: the owner runs `wrangler d1 migrations apply`. Passkeys stay OFF until the Worker
-- variables PASSKEY_RP_ID and PASSKEY_ORIGIN are set (cms-worker/README.md, "Passkeys").
--
-- `passkeys`: one row per registered credential. Everything here is PUBLIC data (the credential id and the public key): a leak of this
-- table cannot sign anybody in. `public_key` is the 65-byte uncompressed P-256 point, base64url. `counter` is the last signature
-- counter seen (0 stays 0 for synced passkeys). `backed_up` is the authenticator's BS flag (a synced passkey), `eligible` its BE flag.
-- `rp_id` is the relying party the credential was made for: after a change of PASSKEY_RP_ID the old ones are listed as "needs adding again"
-- and no longer count toward the limit of 5 (the owner or the person removes them).
-- `suspect` is set when a counter went backwards (the credential is ended, `revoked_at`, and the owner is told).
CREATE TABLE IF NOT EXISTS passkeys (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT    NOT NULL UNIQUE CHECK (length(credential_id) BETWEEN 1 AND 700),
  public_key    TEXT    NOT NULL CHECK (length(public_key) BETWEEN 1 AND 200),
  counter       INTEGER NOT NULL DEFAULT 0,
  backed_up     INTEGER NOT NULL DEFAULT 0 CHECK (backed_up IN (0, 1)),
  eligible      INTEGER NOT NULL DEFAULT 0 CHECK (eligible IN (0, 1)),
  name          TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER,
  suspect       INTEGER NOT NULL DEFAULT 0 CHECK (suspect IN (0, 1)),
  rp_id         TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id, revoked_at);

-- `passkey_users`: the opaque WebAuthn user handle of a person, 32 random bytes (base64url), made at the first registration. It is never
-- the email, the username, the id or the credential id.
CREATE TABLE IF NOT EXISTS passkey_users (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  handle  TEXT    NOT NULL UNIQUE
) WITHOUT ROWID;

-- `passkey_pairings`: one ceremony in progress (the app asked, a browser answers). Lives 2 minutes, single use.
--   kind           'register' (user_id is the person) or 'login' (user_id stays NULL: the passkey says who signs in)
--   link_hash      HMAC(PEPPER, "pkl:" + the one-time value in the page link); the link is `<origin>/passkey/{r|l}#<id>.<one-time>`
--   poll_hash      HMAC(PEPPER, "pkp:" + the poll secret that only the app holds)
--   number_hash    login only: HMAC(PEPPER, "pkn:<id>:<the 6-digit number shown in the app>")
--   challenge      32 random bytes, base64url; made again after a wrong number (the page then asks for its options again)
--   place, browser who asked, as the SERVER saw it when the pairing was made (Cloudflare country and city; a coarse browser and system
--                  kind from the User-Agent): shown on the approving page so the person can tell who is asking
--   state          wait -> ready (a browser proved a passkey) -> used (the app collected it); dead: too many tries
--   tries          wrong numbers and failed proofs; the 5th ends the pairing (dead)
--   opts           how many times the page asked for the options (a small cap)
--   device_label   register: the name the person gave; login: the app's computer name
--   device_hash    login: SHA-256 of the app's device id (the new-device email OTP rule needs it)
--   device_challenge  login: the id of the email OTP challenge started for a new device (that route accepts only this)
--   approved_credential  the passkeys.id that was used or created
--   net_hash       HMAC(PEPPER, the network that asked), for the per-network limits and the audit; never an address
CREATE TABLE IF NOT EXISTS passkey_pairings (
  id                  TEXT    PRIMARY KEY,
  kind                TEXT    NOT NULL CHECK (kind IN ('register', 'login')),
  user_id             INTEGER REFERENCES users(id) ON DELETE CASCADE,
  link_hash           TEXT    NOT NULL,
  poll_hash           TEXT    NOT NULL,
  number_hash         TEXT,
  challenge           TEXT    NOT NULL,
  state               TEXT    NOT NULL DEFAULT 'wait' CHECK (state IN ('wait', 'ready', 'used', 'dead')),
  tries               INTEGER NOT NULL DEFAULT 0,
  opts                INTEGER NOT NULL DEFAULT 0,
  device_label        TEXT    NOT NULL DEFAULT '',
  place               TEXT    NOT NULL DEFAULT '',
  browser             TEXT    NOT NULL DEFAULT '',
  device_hash         TEXT,
  device_challenge    TEXT,
  expires_at          INTEGER NOT NULL,
  created_at          INTEGER NOT NULL,
  approved_credential INTEGER,
  net_hash            TEXT    NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS passkey_pairings_expires ON passkey_pairings(expires_at);
CREATE INDEX IF NOT EXISTS passkey_pairings_user ON passkey_pairings(user_id, kind, state);

-- `step_up_once` gains the purpose 'passkey' (adding or removing a passkey needs its own fresh authenticator OTP). SQLite cannot change
-- a CHECK, so the small table is made again; the proofs in it live 2 minutes, so nothing of value is lost by the copy.
ALTER TABLE step_up_once RENAME TO step_up_once_old;
CREATE TABLE step_up_once (
  session_id TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  purpose    TEXT    NOT NULL CHECK (purpose IN ('email', 'authreset', 'delete', 'passkey')),
  at         INTEGER NOT NULL,
  PRIMARY KEY (session_id, purpose)
) WITHOUT ROWID;
INSERT INTO step_up_once (session_id, purpose, at) SELECT session_id, purpose, at FROM step_up_once_old;
DROP TABLE step_up_once_old;
