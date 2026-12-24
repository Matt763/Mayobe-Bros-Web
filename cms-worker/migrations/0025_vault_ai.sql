-- The AI tools and the Red List key join the key vault (Settings > Connections; see 0019_vault.sql for the tables and what every
-- column means). Written for the REAL schema (0001 to 0024). No data is made up: every row that is there is kept as it is.
-- NOT applied by the agents: the owner runs `wrangler d1 migrations apply`.
--
-- `vault.name` and `app_settings.name` each carry a closed CHECK, the database's own guard behind the Worker's lists
-- (src/vault.js SECRET_NAMES and PLAIN_NAMES). SQLite cannot change a CHECK, so each of the two small tables is made again with
-- the longer list and its rows are copied over (the way 0021 did it for step_up_once). Nothing refers to either table, and
-- neither has an index or a trigger of its own. The sealed values are copied untouched: a value is bound to its NAME and its
-- VERSION, both unchanged, so every saved key still opens.
--   new secrets          ANTHROPIC_API_KEY (Claude), OPENAI_API_KEY, GEMINI_API_KEY (Google), IUCN_API_TOKEN (the Red List)
--   new plain settings   AI_CLAUDE_MODEL, AI_OPENAI_MODEL, AI_IMAGE_MODEL, AI_ACCESS
-- Until this is applied the Worker reads and uses everything as before; only SAVING one of the eight new names is refused by the
-- old CHECK (the app then says that something went wrong on the server). Apply it before, or together with, the Worker's deploy.
-- wrangler applies a migration once. By hand it can be run again (the tables are simply made again); if it stops half way, look
-- for `vault_old` or `app_settings_old` before anything else: the rows are in there.
ALTER TABLE vault RENAME TO vault_old;
CREATE TABLE vault (
  name            TEXT    PRIMARY KEY CHECK (name IN ('RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN')),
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
INSERT INTO vault (name, ciphertext, iv, version, hint, prev_ciphertext, prev_iv, prev_hint, prev_version, prev_forced, updated_by, updated_at, forced)
  SELECT name, ciphertext, iv, version, hint, prev_ciphertext, prev_iv, prev_hint, prev_version, prev_forced, updated_by, updated_at, forced FROM vault_old;
DROP TABLE vault_old;

ALTER TABLE app_settings RENAME TO app_settings_old;
CREATE TABLE app_settings (
  name       TEXT    PRIMARY KEY CHECK (name IN ('CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM', 'AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS')),
  value      TEXT    NOT NULL CHECK (length(value) BETWEEN 1 AND 200),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO app_settings (name, value, updated_by, updated_at) SELECT name, value, updated_by, updated_at FROM app_settings_old;
DROP TABLE app_settings_old;
