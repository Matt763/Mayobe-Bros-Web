-- Stats (Phase 4, Task C1): Google Search Console figures saved by the 15-minute cron (src/stats/gsc.js), plus the last
-- URL Inspection answer of each article. Every statement is IF NOT EXISTS, so the file can be applied again without harm.
--
-- `day` is a Search Console day: a PACIFIC TIME (America/Los_Angeles) date, 'YYYY-MM-DD', exactly as Search Console reports
-- it (it is NOT a Dar es Salaam day, unlike the tables of 0014). The screens say so. Search Console keeps 16 months; the
-- cron keeps the same 16 months here (older days are deleted by the day job) and does not keep more than Google shows.
-- Only the top 1,000 rows of each dimension per day are saved (the API's own limit for one question is far higher; 1,000
-- keeps a day small). `position` is Google's average position for that row and day (1 = top), NULL when Google sent none (never 0);
-- the screens weight it by impressions, rows with no position are left out of the average. Times (`checked_at`) are INTEGER milliseconds since 1970. No table holds a person: Search Console queries
-- are already anonymised by Google, and only article addresses and the words searched are stored.

-- One row per page address and day. `page` is the path (the site's own address cut off), or the full address for another host.
CREATE TABLE IF NOT EXISTS st_gsc_page_day (
  day         TEXT    NOT NULL,
  page        TEXT    NOT NULL,
  clicks      INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  position    REAL,
  PRIMARY KEY (day, page)
) WITHOUT ROWID;

-- One row per search wording and day.
CREATE TABLE IF NOT EXISTS st_gsc_query_day (
  day         TEXT    NOT NULL,
  query       TEXT    NOT NULL,
  clicks      INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  position    REAL,
  PRIMARY KEY (day, query)
) WITHOUT ROWID;

-- The last URL Inspection answer of each article address (full address). verdict: PASS (on Google), NEUTRAL, FAIL or
-- UNKNOWN; coverage: Google's own words for it ("Submitted and indexed", "Crawled - currently not indexed", ...).
CREATE TABLE IF NOT EXISTS st_gsc_inspect (
  url        TEXT    PRIMARY KEY,
  verdict    TEXT    NOT NULL DEFAULT 'UNKNOWN',
  coverage   TEXT    NOT NULL DEFAULT '',
  checked_at INTEGER NOT NULL
) WITHOUT ROWID;
