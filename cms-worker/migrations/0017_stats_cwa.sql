-- Stats (Phase 4, Task C3): Cloudflare Web Analytics, saved one finished day at a time by the cron (src/stats/cwa.js).
-- Every statement is IF NOT EXISTS, so the file can be applied again without harm.
--
-- `day` is a UTC date ('YYYY-MM-DD'), exactly as Cloudflare Web Analytics reports it (NOT a Dar es Salaam day, NOT a
-- Pacific day); the screens say so. One row per day. visits and pageviews come from Cloudflare's own sampled (adaptive)
-- dataset, for real visitors only (bot = 0). They are a SEPARATE source and are never added to the counter's numbers.
-- visits and pageviews are NULL for a day where Cloudflare recorded no events and the job could not check that the site tag
-- has events at all ("no events recorded" is not a measured 0); a real 0 is stored as 0.
-- lcp_p75 and inp_p75 are milliseconds, cls_p75 is a unitless score: Cloudflare's 75th percentile OF THAT DAY. A day
-- with no vitals data holds NULL, never 0 (a 0 would read as "perfect").
-- sample_interval is Cloudflare's average sample interval of the day's page-load answer (1 = every event counted); NULL
-- when the answer did not carry it. sampled = 1 when the interval is above 1 or unknown, 0 when it is 1.
CREATE TABLE IF NOT EXISTS st_cwa_day (
  day             TEXT    PRIMARY KEY,
  visits          INTEGER,
  pageviews       INTEGER,
  lcp_p75         REAL,
  inp_p75         REAL,
  cls_p75         REAL,
  sampled         INTEGER NOT NULL DEFAULT 1,
  sample_interval REAL
) WITHOUT ROWID;
