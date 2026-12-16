-- Stats (Phase 4, live and redesign work 2026-12-16): Cloudflare Web Analytics breakdowns, saved one finished UTC day at a
-- time by the cron job `cwa_dims` (src/stats/cwa.js), next to the day totals of st_cwa_day (migration 0017).
-- Every statement is IF NOT EXISTS, so the file can be applied again without harm.
--
-- Why: Cloudflare keeps only about 31 days of its Web Analytics data, and the counter (our own, Analytics Engine) is new.
-- Until the counter has its own history, the app shows what Cloudflare saw, and this copy in D1 is the permanent record.
-- It is a SEPARATE source: Cloudflare's own sampled (adaptive) dataset for real visitors (bot = 0), never added to the counter.
--
-- One row per day, dimension and key. `day` is a UTC date exactly as Cloudflare reports it (not a Dar es Salaam day).
--   dim   page      key = the page path (Cloudflare requestPath)
--         referrer  key = the referrer host (refererHost); '' = no referrer
--         country   key = Cloudflare's countryName, stored exactly as it answers
--         device    key = deviceType (desktop, mobile, tablet ...)
--         browser   key = userAgentBrowser
--   visits  Cloudflare's sum.visits of the group. For dim 'page' a visit that touched several pages is in each of them, so
--           the visits of the pages add up to MORE than the day's visits (views do add up). NULL on the page dimension's
--           '(other)' row (it cannot be worked out), and never 0 for "unknown".
--   views   Cloudflare's count (page loads) of the group.
-- The top N keys of each dimension are kept per day (page 50, referrer 30, country 30, device 10, browser 15); everything
-- below them is summed into one '(other)' row (views = the day's page loads minus the kept ones, never negative), so the rows of
-- a dimension add up to the day's page loads. A dimension Cloudflare would not answer for a day has no rows that day: the
-- day's st_jobs row (job 'cwa_dims') says which in its `error`, and the app shows a gap, never zeros.
CREATE TABLE IF NOT EXISTS st_cwa_dim_day (
  day    TEXT    NOT NULL,
  dim    TEXT    NOT NULL CHECK (dim IN ('page', 'referrer', 'country', 'device', 'browser')),
  key    TEXT    NOT NULL,
  visits INTEGER,
  views  INTEGER NOT NULL,
  PRIMARY KEY (day, dim, key)
) WITHOUT ROWID;
