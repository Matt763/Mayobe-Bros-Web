-- Stats (Phase 4, Task A6): daily totals rolled up from the engage Worker's Analytics Engine dataset (mayobe_hits) by
-- the 15-minute cron (src/stats/cron.js), plus the cron's own bookkeeping. Every statement is IF NOT EXISTS, so the file
-- can be applied again without harm.
--
-- `day` is a Dar es Salaam date (Africa/Dar_es_Salaam, UTC+3 all year), 'YYYY-MM-DD', taken from the data point's blob1,
-- never from its timestamp. `utc_day` (budget guard) is a UTC date: Cloudflare's daily allowance resets at 00:00 UTC.
-- Times (`at`, `until`) are INTEGER milliseconds since 1970. No table holds a visitor hash, an IP address or a user agent.
-- Counts: `views` / `n` are exact (rate-1 points); `views_est` / `n_est` are estimates from sampled points (rate 2 or 4,
-- the sum of the rate weights) and are never added to the exact counts on screen. `visitors` counts distinct daily
-- visitor hashes of rate-1 points (a lower estimate: one shared mobile network address + browser kind counts as one).

-- One row per page and day (top 500 paths by views; the rest summed per section into path '(other pages)').
-- section: home, pages, or the first two path parts ('post/<category>', 'category/<c>', 'results/<exam>', 'past-papers/<exam>').
CREATE TABLE IF NOT EXISTS st_page_day (
  day       TEXT    NOT NULL,
  path      TEXT    NOT NULL,
  section   TEXT    NOT NULL DEFAULT '',
  views     INTEGER NOT NULL DEFAULT 0,
  views_est INTEGER NOT NULL DEFAULT 0,
  visitors  INTEGER NOT NULL DEFAULT 0,
  entries   INTEGER NOT NULL DEFAULT 0,   -- views flagged `land` (the first page of a visit)
  PRIMARY KEY (day, path)
) WITHOUT ROWID;
-- The section panels read one section over a range of days.
CREATE INDEX IF NOT EXISTS st_page_day_section ON st_page_day (section, day);
-- A post's own view over a range of days (publishers' per-post screen).
CREATE INDEX IF NOT EXISTS st_page_day_path ON st_page_day (path, day);

-- One row per dimension value and day. dim: channel, ref, utm_source, utm_medium, utm_campaign, landing, country,
-- region, city, screen, browser, os. key '' = not known / not sent.
CREATE TABLE IF NOT EXISTS st_dim_day (
  day       TEXT    NOT NULL,
  dim       TEXT    NOT NULL CHECK (dim IN ('channel', 'ref', 'utm_source', 'utm_medium', 'utm_campaign', 'landing', 'country',
                                            'region', 'city', 'screen', 'browser', 'os')),
  key       TEXT    NOT NULL,
  views     INTEGER NOT NULL DEFAULT 0,
  views_est INTEGER NOT NULL DEFAULT 0,
  visitors  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, dim, key)
) WITHOUT ROWID;
-- One dimension over a range of days ("Countries, last 28 days").
CREATE INDEX IF NOT EXISTS st_dim_day_dim ON st_dim_day (dim, day);

-- Where a page's views came from: the top 5 channels per path and day.
CREATE TABLE IF NOT EXISTS st_page_src_day (
  day     TEXT    NOT NULL,
  path    TEXT    NOT NULL,
  channel TEXT    NOT NULL,
  views   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, channel)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS st_page_src_day_path ON st_page_src_day (path, day);

-- Named events (pdf_open, results_centre, results_cand, search, search_none) and kind 'notfound' (404 views keyed by
-- path). Search terms with fewer than 2 visitors are summed into key '(rare terms)'. Kind 'site', key 'visitors' holds the
-- site-wide daily visitors (n), not an event: event lists must leave kind 'site' out.
CREATE TABLE IF NOT EXISTS st_event_day (
  day   TEXT    NOT NULL,
  kind  TEXT    NOT NULL,
  key   TEXT    NOT NULL,
  n     INTEGER NOT NULL DEFAULT 0,
  n_est INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS st_event_day_kind ON st_event_day (kind, day);

-- Engagement from the engage Worker's own D1 (source 'engage', GET /v1/admin/stats-day). kind: comment,
-- reaction:<type>, read (engaged reads: a UTC day, labelled so on screen), signup, unsubscribe. slug '' = site-wide.
CREATE TABLE IF NOT EXISTS st_engage_day (
  day  TEXT    NOT NULL,
  kind TEXT    NOT NULL,
  slug TEXT    NOT NULL DEFAULT '',
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, slug)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS st_engage_day_slug ON st_engage_day (slug, day);

-- Views per Dar es Salaam hour (0-23). rate_max is the highest sample rate seen in that hour (1 = every view counted),
-- so the screen can name the exact hours that were estimated.
CREATE TABLE IF NOT EXISTS st_hour (
  day       TEXT    NOT NULL,
  hour      INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
  views     INTEGER NOT NULL DEFAULT 0,
  views_est INTEGER NOT NULL DEFAULT 0,
  rate_max  INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, hour)
) WITHOUT ROWID;

-- Data quality per day: points accepted, points set aside by reason (bot_ua, flood, bad_body, unknown_event), views
-- removed by the rollup's 200-a-day cap per path and network group (capped: views, weighted by the rate, not points), views sent with Do Not Track / GPC (dnt),
-- and views whose reader had accepted the cookie notice (consent_accept).
CREATE TABLE IF NOT EXISTS st_quality_day (
  day            TEXT    NOT NULL,
  accepted       INTEGER NOT NULL DEFAULT 0,
  bot_ua         INTEGER NOT NULL DEFAULT 0,
  flood          INTEGER NOT NULL DEFAULT 0,
  bad_body       INTEGER NOT NULL DEFAULT 0,
  unknown_event  INTEGER NOT NULL DEFAULT 0,
  capped         INTEGER NOT NULL DEFAULT 0,
  dnt            INTEGER NOT NULL DEFAULT 0,
  consent_accept INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day)
) WITHOUT ROWID;

-- What the cron did. One row per job and day (rollup and engage: the Dar es Salaam day worked on; guard: the UTC day;
-- other jobs: the Dar es Salaam day of the run). tries counts every run that worked on it; error holds the last
-- failure's message (never a token or key); rows the number of rows written by the last success.
-- 'lost' = a day older than Analytics Engine's 3-month retention that was never rolled up (shown as a gap, never zero).
-- 'gave_up' = a rollup day with 3 failed or interrupted attempts (error holds the reason); skipped until the owner
-- reopens it (rollup.js reopenDay). A rollup attempt writes 'failed' with error 'started' before its work, so a run
-- killed by the CPU limit still leaves a trace. A done day's error may say 'trimmed (...)' or 'no points received'.
CREATE TABLE IF NOT EXISTS st_jobs (
  job    TEXT    NOT NULL,
  day    TEXT    NOT NULL,
  status TEXT    NOT NULL CHECK (status IN ('done', 'failed', 'lost', 'gave_up')),
  tries  INTEGER NOT NULL DEFAULT 0,
  rows   INTEGER NOT NULL DEFAULT 0,
  at     INTEGER NOT NULL,
  error  TEXT,
  PRIMARY KEY (job, day)
) WITHOUT ROWID;
-- rollupPending: "days of this job that are not done", newest failures first.
CREATE INDEX IF NOT EXISTS st_jobs_status ON st_jobs (job, status, day);

-- Every change of the counter's send rate by the budget guard (1 = every view, 2 / 4 = 1 in N, 0 = off).
CREATE TABLE IF NOT EXISTS st_rate_log (
  at         INTEGER NOT NULL,
  utc_day    TEXT    NOT NULL,
  rate       INTEGER NOT NULL CHECK (rate IN (0, 1, 2, 4)),
  reason     TEXT    NOT NULL,
  commit_oid TEXT                          -- NULL when no commit was made (e.g. the day's 4 guard commits were used)
);
CREATE INDEX IF NOT EXISTS st_rate_log_day ON st_rate_log (utc_day, at);

-- The last budget reading of each UTC day: counter = Analytics Engine points since 00:00 UTC (every kind),
-- account = Worker requests of the whole account since 00:00 UTC (Cloudflare GraphQL).
CREATE TABLE IF NOT EXISTS st_budget (
  utc_day TEXT    PRIMARY KEY,
  counter INTEGER NOT NULL DEFAULT 0,
  account INTEGER NOT NULL DEFAULT 0,
  at      INTEGER NOT NULL
) WITHOUT ROWID;

-- A lease that stops two cron runs overlapping: a run takes it when `until` has passed and sets until = now + 10 min.
CREATE TABLE IF NOT EXISTS st_lock (
  name  TEXT    PRIMARY KEY,
  until INTEGER NOT NULL
) WITHOUT ROWID;
