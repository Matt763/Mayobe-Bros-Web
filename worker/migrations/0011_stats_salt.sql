-- Stats counter: the salt of one Dar es Salaam day (Africa/Dar_es_Salaam, UTC+3). Apply with:  npx wrangler d1 migrations apply mayobe-engage --remote
-- Safe to run twice. One row per day: 32 random bytes as base64url, made by the first hit of the day (worker/src/hit.js daySalt) and
-- deleted by the next cron run after the day ends (purgeSalts, 07:00-07:50 in Dar es Salaam), so a finished day's visitor hashes can no
-- longer be recomputed from anything. Nothing else is stored per hit in D1: the hits themselves go to Workers Analytics Engine.
CREATE TABLE IF NOT EXISTS stats_salt (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL
) WITHOUT ROWID;
