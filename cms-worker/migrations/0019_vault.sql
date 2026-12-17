-- The key vault ("Settings > Connections", design 2026-12-15, Part K of docs/superpowers/specs/2026-12-15-keys-accounts-updates-design.md).
-- Written for the REAL schema (0001 to 0018) and for a fresh one. Plain SQL, no data. Every statement is IF NOT EXISTS, so it can
-- be applied again without harm. NOT applied by the agents: the owner runs `wrangler d1 migrations apply` (see the go-live checklist).
--
-- `vault`: the managed secrets the owner changes from the app. One row per name; the value is AES-256-GCM sealed in the Worker
-- (crypto.js seal(), key = HKDF(TOTP_KEY, "vault-v1"), the NAME and the row's VERSION as additional data ("NAME:VERSION"), so a
-- ciphertext copied to another row, or put back to an older version of its own row, opens nothing). A copy of the database alone shows no key. The closed CHECK below is the database's own guard behind the Worker's
-- list (src/vault.js SECRET_NAMES); a new managed name needs a new migration on purpose. PEPPER, TOTP_KEY and the GitHub App
-- values are NEVER here: they stay `wrangler secret`s (the root of trust).
--   ciphertext, iv   the sealed value as two parts ("v1.<iv>.<ciphertext+tag>" is rebuilt from them), base64url
--   version          1 at the first save, +1 at every save, restore and re-save; with the iv it identifies one ciphertext (the
--                    isolate cache is keyed by it, so a delete and a later save can never be mistaken for the old value)
--   hint             the last 4 characters of a single-line token of 24+ characters (never more), '' for a shorter one and for a JSON key file
--   prev_*           the value before the last save, kept ONE step ("Restore previous" swaps current and previous); NULL when
--                    there is none (the first save over the server's own value, or a restore not made yet). prev_version is the
--                    version the previous ciphertext was sealed for (its additional data), prev_forced its "forced" mark
--   updated_by       the owner who saved it (NULL when that account was deleted); updated_at in ms
--   forced           1 when the new value was saved with "Save anyway" after its test had failed (shown on screen)
CREATE TABLE IF NOT EXISTS vault (
  name            TEXT    PRIMARY KEY CHECK (name IN ('RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH')),
  ciphertext      TEXT    NOT NULL,
  iv              TEXT    NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  hint            TEXT    NOT NULL DEFAULT '' CHECK (length(hint) <= 4),
  prev_ciphertext TEXT,
  prev_iv         TEXT,
  prev_hint       TEXT    CHECK (prev_hint IS NULL OR length(prev_hint) <= 4),
  prev_version    INTEGER,
  prev_forced     INTEGER CHECK (prev_forced IS NULL OR prev_forced IN (0, 1)),
  updated_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at      INTEGER NOT NULL,
  forced          INTEGER NOT NULL DEFAULT 0 CHECK (forced IN (0, 1))
) WITHOUT ROWID;

-- `app_settings`: the plain (not secret) settings the same screen changes. Not encrypted. A row overrides the Worker's own
-- variable of the same name; deleting the row goes back to it.
CREATE TABLE IF NOT EXISTS app_settings (
  name       TEXT    PRIMARY KEY CHECK (name IN ('CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM')),
  value      TEXT    NOT NULL CHECK (length(value) BETWEEN 1 AND 200),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- `step_up`: the owner's fresh authenticator OTP, bound to ONE session (deleted with it). A write to the vault or to a plain
-- setting is accepted only while `at` is under 5 minutes old (POST /v1/settings/step-up). It is not used up by a write, so a
-- save, a "Save anyway" and a second key inside the five minutes need no second OTP.
--   fail_name, fail_hash, fail_at   the last TEST that failed in this session: the name, and HMAC(PEPPER, "vault-fail:" + name +
--                    ":" + value) of the value tried (never the value). "Save anyway" is accepted only for that exact name and
--                    value, within 10 minutes of the failure, so it can exist only after a failed check.
CREATE TABLE IF NOT EXISTS step_up (
  session_id TEXT    PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  at         INTEGER NOT NULL,
  fail_name  TEXT,
  fail_hash  TEXT,
  fail_at    INTEGER
) WITHOUT ROWID;
