# Admin CMS, Phase 4: Stats. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner and admins see accurate, source-labelled numbers about the audience in the desktop admin app
(publishers see their own posts only), fed by the site's own privacy-respecting counter and by Google Search
Console, Cloudflare Web Analytics and AdSense, all inside the Workers free plan.

**Architecture:** `js/stats.js` sends one `sendBeacon` per visible page view (and a few named events) to
`POST /v1/hit` on `mayobe-engage`, which filters bots, hashes the visitor with a salt that exists for one day only,
and writes one Workers Analytics Engine (AE) data point; no D1 write per hit. The `mayobe-cms` Worker gets a
15-minute cron that (a) rolls finished Dar es Salaam days from AE into D1 tables in `mayobe-cms`, (b) runs the budget
guard that lowers the send rate in `content/stats-rate.json` through a guarded commit, and (c) pulls the external
sources once a day. The app reads only `mayobe-cms` stats routes (rolled days from D1, today and the last 30
minutes live from AE), draws hand-made SVG charts with a data table beside each, and labels every number with its
source.

**Tech Stack:** Cloudflare Workers (plain ES modules, no npm dependencies), Workers Analytics Engine (write binding +
SQL API over HTTPS), D1, Cloudflare GraphQL Analytics API; Google Search Console API v1 (service account), AdSense
Management API v2 (OAuth installed app); site JS (ES5-style like `js/reads.js`); Electron 45, Svelte 5, TypeScript,
Vitest, Playwright `_electron`; tests with `node:test` and `scripts/lib/d1-shim.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` sections 4 (Workers free plan, privacy law),
6 (architecture), 9 (Stats, binding), 10 (security), 12 phase 4, 14 (owner's tasks). Look, roles in the app,
wording, motion and contrast: `docs/superpowers/specs/2026-12-09-admin-app-redesign-design.md` (sections 3, 5.1, 5.2,
5.3, 5.7, 6, 7a). KPIs and exam calendar: `docs/growth-plan.md` sections 3 and 6. Charts: the `dataviz` skill
(read it before Part B; its non-negotiables bind).

## Global Constraints

- Every Global Constraint of `docs/superpowers/plans/2026-12-08-admin-cms-phase1-server-and-app.md` and
  `docs/superpowers/plans/2026-12-09-admin-app-redesign-1b.md` still binds (roles, Electron options, renderer CSP,
  wording, contrast, motion, never deploy or push).
- Sources are never added together: every number on screen and in every route answer carries `source` (one of
  `counter`, `engage`, `search-console`, `cloudflare`, `adsense`) and the screen names it next to the number or in
  its tooltip. No cross-source total, ratio or chart line.
- An estimate is never shown as a count: views from sampled hours are labelled "estimated from 1 in N views" with the
  exact hours; visitors over more than one day are "average daily visitors" (the visitor hash lasts one day, so a
  weekly unique count does not exist and is never shown).
- Days are Africa/Dar_es_Salaam days (UTC+3, no daylight saving): `eatDay(ms) = new Date(ms + 3*3600e3).toISOString().slice(0,10)`.
  Exceptions, labelled on screen: engaged reads (`post_reads`, UTC days, unchanged) and the budget guard (Cloudflare's
  daily allowance resets at 00:00 UTC).
- Privacy: no IP address, full user agent, query string, URL fragment, cookie or browser storage (except the opt-out
  key `mayobebros-stats-off`) is stored or sent. The visitor hash uses a random salt made per Dar es Salaam day and
  deleted by the next cron run after that day ends. Raw AE rows: 3 months (Cloudflare's fixed retention). D1 daily
  totals: kept (they hold no hash).
- Free plan budget (spec 4, 9): account 100,000 Worker requests a day; counter share `stats.budget` = 50,000; 10 ms
  CPU per request; D1 100,000 row writes a day; AE free allowance (verify on the Cloudflare pricing page in Task A2
  and write the figures beside the constants): 100,000 data points written and 10,000 SQL queries a day; at most 5
  cron triggers per account (in use after this plan: engage 1, cms 1).
- Worker code: plain ES modules, no npm dependencies; CMS requests at most 45 subrequests.
- Site JS: no cookies, no storage except the opt-out key, nothing on hidden or prerendered pages, no new third party,
  CSP changes only in `contentSecurityPolicy()` in `scripts/lib/render.mjs`.
- New dependencies: none. Charts are hand-drawn SVG Svelte components (spec 15 "chart library: small, no CDN"; the
  six palette checks of the `dataviz` skill are re-implemented in `admin-app/test/chartPalette.test.ts` on top of the
  existing `theme/contrast.ts`, not copied from the skill).
- Wording: short; no "Sorry", "Please", "!", internals, or the user-visible words "code"/"codes" (`test/wording.test.ts`).
  The second-factor names stay "email OTP", "authenticator OTP", "backup OTPs".
- Every chart: a data table alternative one press away, a legend for 2+ series with direct labels for at most 4, no
  colour-only meaning, one y-axis, status colours never used as series colours, series colours validated in all six
  role x mode variants.
- Motion: transform and opacity only, 200-450 ms, off under `prefers-reduced-motion`; no live-ticking counters.
- Commits: `git add` the task's listed files by name (never `git add -A`); messages as given.
- **Owner only** (marked on each step): `wrangler deploy`, `wrangler d1 migrations apply`, `wrangler secret put`,
  creating Cloudflare tokens, Google Cloud projects, OAuth clients, Search Console users, AdSense consent, `git push`,
  and the legal question. Implementers write code, tests and docs, and commit locally.

## Budget arithmetic (free plan)

- Traffic implied by `docs/growth-plan.md`: 35 search clicks in 3 months (under 1 a day) and an unknown direct and
  WhatsApp share; the real daily views are not known (Cloudflare Web Analytics has them; the owner reads them in Task
  D2 step 1). Plan for two cases: a normal day of about 200 to 2,000 views, and a results day (CSEE results, late
  January) of an unknown size, assumed 20,000 to 100,000 views.
- Counter cost: 1 request per counted view plus events. Events are capped at 3 per view and are rare (PDF opens,
  results centre opens, candidate lookups, site searches): planning figure 0.3 per view, so 1.3 requests per view.
  Normal day: 260 to 2,600 requests (0.3% to 2.6% of the account). The share of 50,000 covers full counting up to
  about 38,000 views a day.
- Guard ladder (Task A8), checked every 15 minutes on the UTC day: counter requests >= 70% of the share (35,000) ->
  rate 2; >= 85% (42,500) -> rate 4; >= 95% (47,500) or account total >= 85,000 -> rate 0 (counter off) until 00:00
  UTC. Worst lag from decision to browsers: cron 15 min + Actions build and Pages deploy about 4 min + Pages cache 10
  min + browser cache of `/data/stats.json` 10 min = about 39 minutes. At 8,000 views an hour that lag costs about
  6,800 requests, inside the 15,000 left between the first step and the share.
- CPU per hit: JSON parse of at most 1 KB, two SHA-256 digests, one AE `writeDataPoint` (no await), the salt from
  isolate memory (one D1 read per isolate per day). Expected well under 1 ms; Task A2 has a test that fails above an
  average of 2 ms over 1,000 calls in Node.
- D1 writes: 0 per hit; about 1 per day for the salt; rollup about 500 to 3,000 rows a day; Search Console up to
  2,000; Cloudflare and AdSense under 100. Under 6% of 100,000.
- AE: data points <= hits (<= 50,000 + filtered); queries: rollup about 20 a day, guard 96, real time 1 per minute
  while that screen is open (at most 600 a day by the app's own limit). Under 10,000.
- CMS requests: 96 cron runs + app use. Negligible.
- Beyond this: the Workers Paid plan (about $5 a month) removes the guard; the counter code does not change.

## Rulings made for the owner (each can be reversed; cost if wrong in brackets)

1. **Rollups live in `mayobe-cms` D1, not `mayobe-engage`.** The engage Worker only writes AE; the CMS cron rolls up
  and is the only reader. [If wrong: one migration moved; no data lost while AE holds 3 months.]
2. **Guard resets at 00:00 UTC, not Dar es Salaam midnight** (spec 9 says midnight Dar es Salaam): Cloudflare's daily
  allowance is a UTC day, so resetting at 21:00 UTC would spend the same allowance twice. [Three hours a night
  counted at a lower rate than needed.]
3. **No per-network view cap that drops real people.** Tanzanian mobile networks share addresses (carrier NAT), so a
  plain per-network cap would erase results-day readers. Instead: a flood brake (one network + one browser kind over
  60 hits a minute in one isolate) and, at rollup, views of one path from one network + browser kind beyond 200 a day
  are set aside; both counts are shown. Visitors are labelled "a lower estimate: people sharing a mobile network
  address with the same kind of browser count as one". [Some scripted inflation gets through; visible in the
  data-quality panel.]
4. **No ad-blocker evasion.** File `js/stats.js`, route `/v1/hit`, named plainly; readers who block it are not
  counted, and the data-quality panel says so and shows Cloudflare's figure beside it (never merged). [Undercount of
  unknown size.]
5. **Publishers** get the Posts panel and the per-post view for posts whose `author` is their profile name: views,
  average daily visitors, engaged reads, comments, reactions, top 5 sources, and Search Console clicks and
  impressions for that page. Every other stats route answers 403 `stats_forbidden` to them. Earnings: owner only
  (ads are owner only in spec 2). Admin: everything except Earnings. [A publisher sees less than they might expect.]
6. **Search terms** are kept only when at least 2 different visitor hashes searched them that day; digits runs of 5+
  or an `@` turn the term into "(number or address removed)". Results-app search text is never sent, only counts.
  [Rare but real terms hidden.]
7. **Back/Forward restores from the browser cache count as a view** (same as a reload-based Back); `?centre=` opening
  is an event, not a view. [Small difference against Cloudflare's count, explained in the panel.]
8. **Google Search Console via a service account** with Restricted (read-only) access; **AdSense via a one-time
  OAuth sign-in** (AdSense has no service-account access) whose refresh token becomes a Worker secret. [If the
  owner's Google project stays in "Testing", the AdSense token dies after 7 days; the step says so.]
9. **Readiness line `search-console`** becomes "Indexed articles": URL Inspection of every ordinary article at most
  once a week (about 150 of the 2,000 daily inspections); pass at >= 90% indexed, fail below, unknown when not
  connected or older than 8 days. [Threshold is a judgment; one constant.]
10. **Path cardinality**: per day the top 500 paths by views are kept; the rest roll into "(other pages)" per
  section (school-result pages alone are about 590,000 addresses). [A rarely read page shows no own row.]
11. **Countries as a bar list, not a map**: a map needs a geography file and reads by colour alone. [The owner may
  want the map later; it can sit beside the list.]

## Review Focus

1. **Double counting on in-page navigation:** pager.js and the results switcher change the address with `pushState`;
   "Show more", typing, `replaceState`, `?centre=` and a second `mb:view` for the same path must not add a view, while
   Back to an earlier results page does. Tests in Tasks A4 and A5.
2. **Time-zone edges:** a hit at 20:59:59 UTC and one at 21:00:00 UTC land on different Dar es Salaam days; the salt
   of a finished day is gone after the next cron; a sample-rate change at 00:00 UTC (03:00 in Dar es Salaam) splits
   one Dar es Salaam day into exact and estimated hours. Tests in Tasks A1, A7, A8.
3. **A failed or late rollup:** a day whose rollup throws is retried on every cron until done, shows as a gap (never
   zero) on charts, and a day older than AE's retention is marked lost. Tests in Tasks A7 and B4.
4. **A publisher asking for others' numbers** through every stats route (other slug, overview, dims, real time,
   search terms, earnings): 403, never a filtered-but-leaky answer. Test in Task B1.
5. **The account hitting its daily cap:** the guard switches the counter off at 85,000 account requests, and the
   data-quality panel says from what time views were not counted. Tests in Tasks A8 and B7.

Other risks with their tests: bot inflation (A1, A2), Do Not Track / GPC and opt-out (A4), consent switch (A4, D1).

---

## File map

- Site: `js/stats.js` (new), `js/pager.js`, `js/results-app.js`, `js/site.js`, `js/papers-reader.js`,
  `js/pdf-embed.js`, `js/search.js` or the search page script (whichever draws `/search/` results; find it with
  `grep -l "search.json" js/`), `scripts/lib/render.mjs`, `scripts/build.mjs`, `content/stats-rate.json` (new),
  `site.config.json` (`stats` block), `content/pages/privacy-policy.html`, `content/pages/cookie-policy.html`.
- Engage Worker: `worker/src/stats.js` (new: pure rules), `worker/src/hit.js` (new: route + salt),
  `worker/src/index.js`, `worker/wrangler.jsonc` (AE binding), `worker/migrations/0011_stats_salt.sql`.
- CMS Worker: `cms-worker/src/stats/` (new: `ae.js`, `cf.js`, `rollup.js`, `guard.js`, `routes.js`, `google.js`,
  `gsc.js`, `cwa.js`, `adsense.js`, `cron.js`, `scope.js`), `cms-worker/src/index.js` (routes + `scheduled`),
  `cms-worker/src/guards.js` (one allowed system path), `cms-worker/src/github.js` (RS256 helper shared),
  `cms-worker/wrangler.jsonc` (cron, vars), `cms-worker/migrations/0014_stats.sql`, `0015_stats_external.sql`,
  `cms-worker/scripts/google-adsense-auth.mjs` (new, owner runs it).
- App: `src/main/routes.ts`, `src/renderer/lib/pages.ts`, `src/renderer/shell/nav.ts`,
  `src/renderer/lib/stats.ts` (new: pure shaping), `src/renderer/charts/` (new: `palette.ts`, `scale.ts`,
  `LineChart.svelte`, `BarList.svelte`, `ChartFrame.svelte` (title, source label, table toggle), `DataTable.svelte`,
  `markers.ts`), `src/renderer/screens/stats/` (new: `Stats.svelte` + one file per panel),
  `src/renderer/screens/Dashboard.svelte`, `src/renderer/lib/dashboard.ts`, `src/renderer/lib/readiness.ts`,
  `src/renderer/screens/Account.svelte`.
- Tests: `scripts/tests/stats-*.test.mjs`, `scripts/tests/cms-stats-*.test.mjs`, `admin-app/test/stats*.test.ts`,
  `admin-app/test/chart*.test.ts`, `admin-app/e2e/stats.spec.ts`, fake AE in `cms-worker/test/fake-ae.mjs`.

---

## Part A: the counter (shippable alone: counts, rolls up and guards; nothing in the app yet)

### Task A1: Pure counting rules

**Files:**
- Create: `worker/src/stats.js`
- Modify: `worker/src/reads.js` (export the bot pattern list it already has; no behaviour change)
- Test: `scripts/tests/stats-rules.test.mjs`

**Interfaces:**
- Produces (all pure, in `worker/src/stats.js`):
  - `eatDay(ms: number): string`, `eatHour(ms: number): number` (0-23)
  - `cleanPath(raw: string): string | null`: pathname only (query and fragment dropped), must start with `/`, at most
    200 characters, percent-decoding errors -> null
  - `refHost(raw: string, siteHost: string): string`: lowercased host of an `http(s)` URL, `''` when empty,
    `'(self)'` for the site's own host and `www.` form, `'(app)'` for `android-app://` referrers (keeps the package:
    `'(app) com.whatsapp'`)
  - `utm(v: unknown): string`: `/^[a-z0-9._-]{1,40}$/` after lowercase, else `''` (empty) or `'other'`
  - `channel({ ref, utmSource, utmMedium }): Channel` where `Channel` is one of `search`, `whatsapp`, `facebook`,
    `instagram`, `x`, `youtube`, `tiktok`, `linkedin`, `oldblog`, `email`, `referral`, `internal`, `direct`. Order:
    utm source first (`whatsapp`, `facebook|fb`, `instagram|ig`, `oldblog`, `newsletter|email`), then referrer
    (google.*, bing.com, yandex.*, duckduckgo.com, search.yahoo.com, ecosia.org, baidu.com -> search;
    `mbagamc.blogspot.*` -> oldblog; `(app) com.whatsapp` -> whatsapp; `(app) com.google.android.gm` -> email;
    `(self)` -> internal; `''` -> direct; anything else -> referral)
  - `screenClass(w: unknown): 'phone'|'tablet'|'laptop'|'wide'|'unknown'` (<640, <1024, <1440, else)
  - `uaFamily(ua): { os, browser }` (split of the existing `browserClass`)
  - `isBotUa(ua): boolean` = existing `looksLikeBot` plus `looksTooBare` plus: `HeadlessChrome`, `Prerender`,
    `Google-InspectionTool`, `Chrome-Lighthouse`, `GTmetrix`, `Pingdom`, `UptimeRobot`, `Bytespider`, `GPTBot`,
    `ClaudeBot`, `PerplexityBot`, `CCBot`, `Amazonbot`, `facebookexternalhit`, `WhatsApp/` (link previews)
  - `cleanTerm(raw: string): string | null` (NFKC, lowercase, collapse spaces, trim, 2-60 characters; 5+ digits in a
    row or `@` -> `'(number or address removed)'`)
  - `EVENTS = ['pdf_open', 'results_centre', 'results_cand', 'search', 'search_none']`, `eventKey(kind, raw): string | null`
    (`pdf_open`: 16 hex or an `assets/pdf/<name>.pdf` path; results kinds: `<exam>-<year>` with exam `[a-z]{2,6}` and
    year `19xx|20xx`; search kinds: `cleanTerm`)

- [ ] **Step 1: Write the failing tests:** `eatDay(Date.UTC(2027,0,30,20,59,59)) === '2027-01-30'` and
  `eatDay(Date.UTC(2027,0,30,21,0,0)) === '2027-01-31'`; `eatHour` of the second is 0;
  `cleanPath('/post/x/?cand=S0101-0001#top') === '/post/x/'`; `cleanPath('https://evil/')` is null;
  `refHost('https://www.google.co.tz/search?q=a', 'mayobebros.com') === 'www.google.co.tz'` and its channel is
  `search`; `channel({ ref: '', utmSource: 'whatsapp' }) === 'whatsapp'`; `mbagamc.blogspot.com` -> `oldblog`;
  `https://www.mayobebros.com/x` -> `(self)` -> `internal`; `screenClass(390) === 'phone'`, `screenClass('x') === 'unknown'`;
  `isBotUa` true for 10 bot strings (Googlebot, bingbot, HeadlessChrome, GPTBot, facebookexternalhit, WhatsApp/2.23,
  curl/8, python-requests, Lighthouse, empty) and false for 6 real phone and desktop browsers (Android Chrome, iPhone
  Safari, Opera Mini, Samsung Internet, Windows Edge, Firefox); `cleanTerm('  NECTA   Results ') === 'necta results'`,
  `cleanTerm('S0101/0045/2025')` and `cleanTerm('me@x.com')` give the removed marker; `eventKey('results_centre','csee-2025') === 'csee-2025'`, `eventKey('pdf_open','../x')` is null.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-rules.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `worker/src/stats.js` with the signatures above; import the shared bot pattern from `reads.js`.
- [ ] **Step 4: Run** the new test and `node --no-warnings --test scripts/tests/reads.test.mjs`. Expected: both PASS.
- [ ] **Step 5: Commit** `git add worker/src/stats.js worker/src/reads.js scripts/tests/stats-rules.test.mjs && git commit -m "Stats: counting rules (days in Dar es Salaam, paths, channels, bots, terms)"`

### Task A2: `POST /v1/hit`, the daily salt and the AE data point

**Files:**
- Create: `worker/src/hit.js`, `worker/migrations/0011_stats_salt.sql`
- Modify: `worker/src/index.js` (route before `/v1/read`; purge in `scheduled`), `worker/wrangler.jsonc`
  (`"analytics_engine_datasets": [{ "binding": "STATS", "dataset": "mayobe_hits" }]`, comment with the AE free
  allowance as checked on the Cloudflare pricing page and the date)
- Test: `scripts/tests/stats-hit.test.mjs` (fake `STATS` = `{ points: [], writeDataPoint(p) { this.points.push(p) } }`)

**Interfaces:**
- Consumes: Task A1 functions; `visitorNet`, `sha`, `readJson`, `reply` from `worker/src/util.js`; the existing
  Origin check for POSTs in `handle()`.
- Produces:
  - Table `stats_salt(day TEXT PRIMARY KEY, salt TEXT NOT NULL)` (32 random bytes, base64url).
  - `daySalt(env, day): Promise<string>`: module-memory cache by day; on miss `INSERT OR IGNORE` then `SELECT`.
  - `purgeSalts(env, now)`: deletes rows with `day < eatDay(now)` (called from `scheduled`, which runs 07:00-07:50
    Dar es Salaam: a finished day's salt lives at most 7 h 50 min past its end).
  - Request body (text/plain JSON, at most 1,000 characters): `{ k: 'v'|'e', p: path, r: referrer, w: innerWidth,
    u: { s, m, c, t } (utm source/medium/campaign/content), n: rateDenominator (1-64), d: 1 when DNT or GPC,
    f: 1 on the 404 page, l: 1 when landing (referrer not own host), ev: eventKind, ek: eventKey, c: 'a' when
    consent mode is accept }`.
  - AE data point (the contract Task A7 reads; keep the order): `indexes: [kind]` where kind is `v`, `e` or `x`
    (set aside); `blobs: [b1 day, b2 path, b3 refHost, b4 channel, b5 utmSource, b6 utmMedium, b7 utmCampaign,
    b8 utmContent, b9 screen, b10 browser, b11 os, b12 country, b13 region, b14 city, b15 visitorHash ('' when d=1),
    b16 groupHash, b17 event kind or set-aside reason, b18 event key, b19 flags (comma list of `404`, `land`, `dnt`,
    `ca`), b20 '' (spare)]`; `doubles: [d1 rate, d2 hour]`. `visitorHash = sha(day|net|os-browser|salt).slice(0,16)`;
    `groupHash = sha('g'|day|net|os-browser|salt).slice(0,12)` (used only for the 200-views cap at rollup).
    Country, region, city from `request.cf` (`country`, `region`, `city`), `''` when absent.
  - Set-aside reasons written as kind `x` (so the panel can count them): `bot_ua`, `flood`, `bad_body`,
    `unknown_event`. Bad origin is refused by the existing check (403) and is not counted (not visible to AE).
  - Every answer to a valid-origin request is `204` with no body (the visitor never learns whether it counted).
  - Flood brake: module-memory map per isolate, key `groupHash`, more than 60 hits in 60 s -> kind `x` `flood`;
    map pruned to 5,000 keys.
  - No `HASH_SALT`-style secret is needed; if `env.STATS` is missing the route answers 204 and writes nothing.

- [ ] **Step 1: Write the failing tests:** a valid view writes exactly one point whose `blobs[1]` is the cleaned path,
  `blobs[0]` is the Dar es Salaam day, `doubles[0]` is the rate sent, and `blobs[14]` is 16 hex; the same body from
  the same IP and UA on the same day gives the same `blobs[14]`, from another IP a different one, and after the salt
  row is deleted a different one; `d: 1` gives `blobs[14] === ''` and flag `dnt`; a Googlebot UA writes kind `x`
  `bot_ua` and still answers 204; a body of 1,001 characters writes kind `x` `bad_body`; 61 hits in a minute from one
  network write the 61st as `x` `flood`; a request with `Origin: https://evil.example` gets 403 and writes nothing;
  an IPv6 address and another in the same /64 get the same hash; no blob contains the IP, the UA or `?`; a timing
  test: 1,000 calls with fakes average under 2 ms.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-hit.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `hit.js` (`hitRoute(request, env, ctx)`), the migration, the route and the `scheduled`
  call (`Promise.all([runNewsletter, purgeReads, purgeSalts])`), the binding.
- [ ] **Step 4: Run** the new test and the whole Worker suite `node --no-warnings --test scripts/tests/worker.test.mjs scripts/tests/security.test.mjs scripts/tests/reads.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Stats: POST /v1/hit with a one-day salt, set-aside reasons and an Analytics Engine point"` (files above by name).

### Task A3: Engagement figures for one day (engage admin route)

**Files:**
- Modify: `worker/src/index.js` (admin block)
- Test: `scripts/tests/stats-engage-day.test.mjs`

**Interfaces:**
- Produces: `GET /v1/admin/stats-day?day=YYYY-MM-DD` (admin token; counts toward the existing 60-per-10-minutes
  limit) -> `{ day, tz: 'Africa/Dar_es_Salaam', comments: [{slug, n}], reactions: [{slug, type, n}],
  signups: { confirmed, unsubscribed }, reads: { utcDay, rows: [{slug, n}] } }`. Comments and reactions count rows
  created in that Dar es Salaam day (`created` between its UTC bounds) with status `approved`; sign-ups count
  `confirmed` / `unsubscribed` timestamps in the day; reads come from `post_reads` for the same date string, labelled
  as a UTC day. No names, emails or bodies.

- [ ] **Step 1: Failing tests:** seeded comments at 20:59 and 21:01 UTC fall on two days; a held comment is not
  counted; the answer has no `email`, `name` or `body` key anywhere (deep scan); no token -> 401; a bad `day` -> 400.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-engage-day.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `scripts/tests/worker.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Stats: engagement figures per Dar es Salaam day for the CMS"`

### Task A4: `js/stats.js`, the beacon

**Files:**
- Create: `js/stats.js`
- Test: `scripts/tests/stats-client.test.mjs` (fake `window`/`document`/`navigator` in a `vm` context, like
  `scripts/tests/reads-client.test.mjs`)

**Interfaces:**
- Consumes: the script tag written by Task A5: `<script src="/js/stats.js?v=…" defer data-api="<commentsApi origin>"></script>`;
  `/data/stats.json` = `{ rate: number (0 = off, 1 = all, N = 1 in N), consent: 'none'|'accept' }`.
- Produces:
  - Sends `navigator.sendBeacon(api + '/v1/hit', new Blob([json], { type: 'text/plain' }))`, falling back to
    `fetch(..., { method: 'POST', keepalive: true, mode: 'no-cors' })`; never retries.
  - View rule: one view per distinct `location.pathname` per "page show". First view when the page is visible
    (`visibilityState === 'visible'` and not `document.prerendering`; otherwise on the first change to visible); a
    `pageshow` with `persisted` starts a new page show; `document` event `mb:view` (dispatched by Task A5 after an
    in-page swap) counts when its path differs from the last counted path of this page show. Nothing else counts.
  - Sampling: a random draw per page show (`Math.random() < 1/rate`), reused for its events, so a sampled visit keeps
    its views and events together; `n` carries the rate.
  - Skips everything when: `rate` is 0 or the file cannot be read; `localStorage['mayobebros-stats-off'] === '1'`;
    `navigator.webdriver`; `consent === 'accept'` and `localStorage['mayobebros-cookie-consent'] !== 'accepted'`
    (it listens for `mb:consent` from `js/site.js` and sends the waiting view after Accept).
  - DNT (`navigator.doNotTrack === '1'`) or GPC (`navigator.globalPrivacyControl === true`) -> `d: 1` (counted as a
    view without a visitor hash).
  - `window.MBStats = { event(kind, key) }`: at most 3 events per page view and one per kind+key per page view.
  - Opt-out: the hashes `#stats-off` and `#stats-on` set / remove the key, remove the hash with `replaceState`, and
    fill any `[data-stats-state]` element with "Visits from this browser are not counted." or "Visits from this
    browser are counted."; a `[data-stats-toggle]` button does the same.
  - ES5 syntax, no storage other than the opt-out key, under 3 KB.

- [ ] **Step 1: Failing tests:** a visible page sends one beacon; a hidden page sends nothing until a
  `visibilitychange` to visible; `document.prerendering` waits for `prerenderingchange`; two `mb:view` events with
  the same path add nothing, a different path adds one; `pageshow` with `persisted: true` sends one more; with the
  opt-out key set nothing is sent; `rate: 0` sends nothing; `rate: 4` with `Math.random` stubbed to 0.3 sends nothing
  and to 0.1 sends with `n: 4`; GPC gives `d: 1`; `navigator.webdriver` sends nothing; consent `accept` waits until
  `mb:consent` with `accepted`; the body never contains `location.search` or `location.hash`; a fourth event in one
  page view is dropped; `#stats-off` sets the key and clears the hash.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-client.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `js/stats.js`; in `js/site.js` dispatch `document` event `mb:consent` (`detail: 'accepted'|'rejected'`) where the choice is saved.
- [ ] **Step 4: Run** the test and `scripts/tests/reads-client.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Stats: page-view beacon (visible pages only, one per address, opt-out)"`

### Task A5: Site wiring (builder, CSP, swaps, events)

**Files:**
- Create: `content/stats-rate.json` (`{ "rate": 1, "set": "2026-12-09", "reason": "start" }`)
- Modify: `site.config.json` (`"stats": { "enabled": false, "consent": "none", "budget": 50000 }`),
  `scripts/build.mjs` (writes `data/stats.json` = `{ rate, consent }`; validates `rate` integer 0-64 and `consent`),
  `scripts/lib/render.mjs` (script tag in `layout()` after `js/site.js` when `stats.enabled` and `commentsApi` are
  set, on normal pages, the 404 page and `results-shell.html`; not on status pages or redirect stubs; `connect-src`
  already lists the API origin: assert it), `js/pager.js` (dispatch `mb:view` after a pushState swap and after a
  popstate swap), `js/results-app.js` (`mb:view` after the switcher's swap and its Back/Forward; `MBStats.event('results_centre', '<exam>-<year>')` when a centre opens; `results_cand` when a candidate lookup runs),
  `js/papers-reader.js` and `js/pdf-embed.js` (`pdf_open` with the paper hash or the `assets/pdf/` path), the site
  search scripts (`search` with the term after results show and 1.5 s without typing, `search_none` when none; at
  most once per term per page view), `.build-manifest.json` handling of `data/stats.json` (generated).
- Test: `scripts/tests/stats-site.test.mjs`

**Interfaces:**
- Consumes: `window.MBStats.event` (Task A4), `mb:view` contract (Task A4).
- Produces: `content/stats-rate.json` shape `{ rate: number, set: 'YYYY-MM-DD', reason: string }` (Task A8 writes it).

- [ ] **Step 1: Failing tests** (build into a temp copy as the other build tests do): with `stats.enabled: false`
  no page has `js/stats.js`; with it on every post, listing, the 404 page and `results-shell.html` have exactly one
  `js/stats.js` tag with `data-api`, and `manage/` and `newsletter/` have none; `data/stats.json` equals
  `{"rate":1,"consent":"none"}`; `rate: 65` or `consent: "maybe"` fails the build with a message naming the file;
  every page's CSP `connect-src` includes the API origin; `js/results-app.js` and `js/pager.js` contain
  `mb:view`; `js/results-app.js` sends no search text (no `MBStats.event('search'` in it); the existing CSP,
  skeleton and motion tests still pass.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-site.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** `node scripts/build.mjs` and the site suite `node --no-warnings --test scripts/tests/*.test.mjs`. Expected: all PASS, build reports no new warnings.
- [ ] **Step 5: Real browser check:** `node scripts/serve.mjs` + `node --no-warnings scripts/dev-api.mjs` (add a
  `/v1/hit` handler there that logs bodies) with a build using `--api http://127.0.0.1:8787`; in Chromium load a
  post, a listing and press page 2, open a results post and switch years, press Back; the log shows one body per
  distinct address and none for "Show more" or typing. Rebuild without `--api` before committing.
- [ ] **Step 6: Commit** `git commit -m "Stats: site wiring (script tag, rate file, in-page views, events)"`

### Task A6: CMS cron, schema and the AE / Cloudflare clients

**Files:**
- Create: `cms-worker/migrations/0014_stats.sql`, `cms-worker/src/stats/ae.js`, `cms-worker/src/stats/cf.js`,
  `cms-worker/src/stats/cron.js`, `cms-worker/test/fake-ae.mjs`
- Modify: `cms-worker/src/index.js` (export `scheduled(event, env, ctx)` calling `runCron`), `cms-worker/wrangler.jsonc`
  (`"triggers": { "crons": ["*/15 * * * *"] }` (shared with Phase 2 scheduling if it lands first), vars
  `CF_ACCOUNT_ID`, `ENGAGE_ORIGIN`, `STATS_DATASET: "mayobe_hits"`; secrets listed in the comment: `CF_API_TOKEN`
  (Account Analytics Read), `ENGAGE_ADMIN_TOKEN`)
- Test: `scripts/tests/cms-stats-cron.test.mjs`

**Interfaces:**
- Produces tables (all `WITHOUT ROWID`, `day` = Dar es Salaam date):
  - `st_page_day(day, path, section, views, views_est, visitors, entries, PRIMARY KEY(day, path))`
  - `st_dim_day(day, dim, key, views, views_est, visitors, PRIMARY KEY(day, dim, key))`, `dim` in `channel`,
    `ref`, `utm_source`, `utm_medium`, `utm_campaign`, `landing`, `country`, `region`, `city`, `screen`, `browser`, `os`
  - `st_page_src_day(day, path, channel, views, PRIMARY KEY(day, path, channel))` (top 5 channels per path)
  - `st_event_day(day, kind, key, n, n_est, PRIMARY KEY(day, kind, key))` (events plus `notfound` paths)
  - `st_engage_day(day, kind, slug, n, PRIMARY KEY(day, kind, slug))` (`comment`, `reaction:<type>`, `read`,
    `signup`, `unsubscribe`; slug `''` for site-wide)
  - `st_hour(day, hour, views, views_est, rate_max, PRIMARY KEY(day, hour))`
  - `st_quality_day(day, accepted, bot_ua, flood, bad_body, unknown_event, capped, dnt, consent_accept, PRIMARY KEY(day))`
  - `st_jobs(job, day, status CHECK IN ('done','failed','lost'), tries, rows, at, error, PRIMARY KEY(job, day))`
  - `st_rate_log(at, utc_day, rate, reason, commit_oid)`, `st_budget(utc_day PRIMARY KEY, counter, account, at)`
  - `st_lock(name PRIMARY KEY, until)`
- `ae.js`: `aeQuery(env, sql: string): Promise<object[]>` (POST `https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/analytics_engine/sql`, bearer `CF_API_TOKEN`, 10 s timeout, throws `Error('ae_failed')` on non-200); `sqlString(s)` quoting; every count in SQL is `SUM(_sample_interval)`.
- `cf.js`: `cfGraphql(env, query, variables): Promise<object>`; `accountRequestsToday(env, utcDay): Promise<number>`
  (sum of `workersInvocationsAdaptive` `requests` for the account on that UTC day).
- `cron.js`: `runCron(env, ctx, now = Date.now())` runs in order, each in try/catch, recording failures in `st_jobs`:
  `guard` (every run), `rollup` (every run, works on missing days), `engage` (once per day after 01:00 Dar es
  Salaam), external jobs (Part C, registered later in `JOBS`). A `st_lock` row (`until = now + 10 min`) stops two runs
  overlapping. Total subrequests per run counted and capped at 45 (a job that would pass the cap waits for the next run).
- `fake-ae.mjs`: `fakeAe(rows)` answers a minimal SQL subset used by Task A7 (filters on `index1`, `blob1`, grouping)
  by running the same JavaScript aggregations the rollup asks for; tests may instead stub `aeQuery` per call.

- [ ] **Step 1: Failing tests:** migration applies twice on the shim; `runCron` with a lock held does nothing; a
  job that throws records `failed` with its message and the next job still runs; the subrequest counter stops at 45.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-stats-cron.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `node --no-warnings --test scripts/tests/cms-*.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS: 15-minute cron, stats schema, Analytics Engine and GraphQL clients"`

### Task A7: Nightly rollup

**Files:**
- Create: `cms-worker/src/stats/rollup.js`
- Test: `scripts/tests/cms-stats-rollup.test.mjs`

**Interfaces:**
- Consumes: `aeQuery`, tables of Task A6, engage route of Task A3 (`ENGAGE_ORIGIN` + `ENGAGE_ADMIN_TOKEN`).
- Produces:
  - `rollupDay(env, day): Promise<{ rows: number }>`: one AE query per table group (pages, dims, sources per page,
    events, hours, set-aside counts, capped groups), then one D1 `batch` that deletes the day's rows and inserts the
    new ones (idempotent). Views: `views` = count where rate 1, `views_est` = `SUM(rate)` where rate > 1;
    `visitors` = distinct non-empty visitor hashes (rate-1 rows only; when the day had sampled hours the screens say
    "at least"). Capped: per `(path, groupHash)` views beyond 200 are subtracted and added to `capped`. Paths: top 500
    by views kept, the rest summed per section into `(other pages)`; `section` from the path (`/post/<category>/`,
    `/category/<c>/`, `/results/<exam>/`, `/past-papers/<exam>/`, `/` home, else `pages`). Search terms kept only with
    2+ visitor hashes, the rest into `(rare terms)`. 404 views go to `st_event_day` kind `notfound` keyed by path.
  - `rollupPending(env, now)`: for Dar es Salaam days from yesterday back 85 days without a `done` job, oldest
    first, at most 3 days per run; a day older than 90 days without data gets `lost`.
  - `engageDay(env, day)`: calls the engage route once and writes `st_engage_day`; job `engage`.

- [ ] **Step 1: Failing tests** with the fake AE: two views of one path (rate 1) and four sampled points (rate 4)
  give `views 2`, `views_est 16`; a visitor hash seen on three paths counts once in `visitors`; 210 views of one path
  from one group give 200 views and `capped 10`; 600 paths keep 500 rows plus `(other pages)` per section summing to
  the rest; a term searched by one visitor goes to `(rare terms)`, by two stays; running `rollupDay` twice gives the
  same rows; an AE failure records `failed`, writes no rows, and the next `rollupPending` retries it; a day 91 days
  old with no data is `lost`; points with `blob1` of another day are ignored (the day comes from the blob, not the
  timestamp); `st_quality_day` has the set-aside counts per reason.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-stats-rollup.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS: nightly stats rollup (idempotent, retried, sampled hours kept apart)"`

### Task A8: Budget guard

**Files:**
- Create: `cms-worker/src/stats/guard.js`
- Modify: `cms-worker/src/guards.js` (a system-only allowance: `content/stats-rate.json`, alone in its commit,
  matching the Task A5 shape), `cms-worker/src/publish.js` (export the guarded commit helper for system commits, or
  move it to `github.js`; the message trailer reads `Published-by: budget guard (system)`)
- Test: `scripts/tests/cms-stats-guard.test.mjs`

**Interfaces:**
- Consumes: `aeQuery` (count of all points, any kind, since 00:00 UTC), `accountRequestsToday`, the guarded commit.
- Produces:
  - `decideRate({ counter, account, share, current, utcHour }): { rate, reason }`: ladder of the Budget arithmetic
    section; never raises the rate during a UTC day; at the first run of a new UTC day returns 1 when the current rate
    is not 1.
  - `runGuard(env, now)`: writes `st_budget`; commits only when the rate changes, at most 4 guard commits per UTC day
    (then logs and waits); records `st_rate_log` and an audit row `stats.rate` (actor `system`). Reads `share` from
    the live `site.config.json` `stats.budget` through the catalog (default 50,000).

- [ ] **Step 1: Failing tests:** `decideRate` gives 1 at 34,999, 2 at 35,000, 4 at 42,500, 0 at 47,500, 0 when
  account is 85,000 and counter 1,000; current 4 and counter 20,000 later in the same day stays 4; the first run after
  00:00 UTC with current 2 gives 1; `runGuard` commits `content/stats-rate.json` only, with `reason` naming the
  threshold; a fifth change in one UTC day is not committed and is logged; the commit guard refuses the rate file
  together with any other path and refuses it from a user route; an AE or GraphQL failure changes nothing and records
  `failed`.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-stats-guard.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and the publish tests `node --no-warnings --test scripts/tests/cms-publish*.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS: budget guard lowers the send rate before the free allowance runs out"`

---

## Part B: the app's Stats screens (shippable after Part A is deployed; reads only `mayobe-cms`)

### Task B1: Stats routes and who may read what

**Files:**
- Create: `cms-worker/src/stats/routes.js`, `cms-worker/src/stats/scope.js`
- Modify: `cms-worker/src/index.js` (ROUTES)
- Test: `scripts/tests/cms-stats-routes.test.mjs`

**Interfaces:**
- Consumes: `requireSession`, `catalog`/`postIndex` (post path, title, author, date, category), tables of A6, `aeQuery`.
- Produces (all `GET`, all answers `{ source, tz: 'Africa/Dar_es_Salaam', range: { from, to }, estimated: [{ day, hours: [h...], rate }], gaps: [day...], partial: boolean, ... }`; `partial` true when any day in range had consent mode accept):
  - `/v1/stats/overview?range=today|week|month|year|all` -> `{ cards: { views, viewsEst, avgDailyVisitors, visitorsAtLeast: boolean }, series: [{ day, views, viewsEst }], since }` (today and the last 30 minutes come live from AE; finished days from D1)
  - `/v1/stats/realtime` -> `{ minutes: [{ at, views }], pages: [{ path, title, views }], channels: [...], countries: [...] }` (last 30 minutes, AE)
  - `/v1/stats/posts?range=…&sort=best|weakest|rising|falling|none` -> `{ rows: [{ slug, title, path, date, author, views, viewsEst, avgDailyVisitors, reads, comments }] }`; rising/falling = this range against the same-length range before, only posts with at least 20 views in one of them; `none` = published 30+ days ago with zero views in the last 30 days; `weakest` = lowest views among posts older than 30 days
  - `/v1/stats/post/:slug?range=…|since-publish` -> `{ series, sources: [{ channel, views }], engage: { reads, comments, reactions }, search: { clicks, impressions } | null }`
  - `/v1/stats/dim/:dim?range=…` (dims of A6 plus `section`) -> `{ rows: [{ key, views, viewsEst, avgDailyVisitors }] }`
  - `/v1/stats/events?range=…` -> `{ counter: { pdf_open, results_centre, results_cand, search, search_none }, engage: { reads, comments, reactions, signups, unsubscribes } }` (two sources, two objects)
  - `/v1/stats/search-terms?range=…` -> `{ rows: [{ term, n, none: boolean }] }`; `/v1/stats/notfound?range=…` -> `{ rows: [{ path, n }] }`
  - `/v1/stats/quality` -> `{ sources: [{ id, connected, lastSync, lastError }], days: [{ day, accepted, setAside: {...}, capped, dnt }], jobs: [...failed or lost], rate: { now, log: [...] }, budget: { utcDay, counter, account, share }, capHitAt: string | null }`
  - `scope.js`: `statsScope(user, catalog): { all: true } | { slugs: Set<string> }` (publisher: posts whose front-matter `author` equals the user's profile name); `assertStats(scope, route, slug?)` throws 403 `stats_forbidden`.
- Rules: owner and admin may call all; publisher only `posts` (filtered to own slugs) and `post/:slug` for an own slug; Earnings routes (Part C) owner only. Range `all` starts at the first rolled day (`since`).

- [ ] **Step 1: Failing tests:** owner and admin get every route; a publisher gets 403 `stats_forbidden` from
  overview, realtime, dim/country, events, search-terms, notfound, quality and `post/<someone else's slug>`, and
  `posts` returns only their own slugs (a deep scan finds no other slug or title); a gap day appears in `gaps`, never
  as 0 in `series`; a sampled day appears in `estimated` with its hours; week totals of `avgDailyVisitors` are the
  mean of daily visitors, not a sum; `rising` excludes posts under 20 views; no answer contains a visitor hash.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-stats-routes.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `scripts/tests/cms-*.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS: stats routes with role scope (publishers see their own posts)"`

### Task B2: App routes, page and menu

**Files:**
- Modify: `src/main/routes.ts` (one entry per B1 route, params checked with zod: `range` enum, `sort` enum, `dim`
  enum, `slug` = `SLUG`), `src/renderer/lib/pages.ts` (`'stats'` in `Page`, `PAGES`, `BUILT`; publishers may open
  it), `src/renderer/shell/nav.ts` (Insight: `{ id: 'stats', label: 'Stats', icon: 'chart-line' }` first),
  `src/renderer/ui/icons.ts` (icons used by the panels, from `lucide-static`), `src/renderer/screens/Shell.svelte`
- Test: `test/routes.test.ts`, `test/nav.test.ts`

**Interfaces:**
- Produces route names `stats.overview`, `stats.realtime`, `stats.posts`, `stats.post`, `stats.dim`, `stats.events`,
  `stats.searchTerms`, `stats.notfound`, `stats.quality` (later Part C: `stats.search`, `stats.speed`, `stats.earnings`).

- [ ] **Step 1: Failing tests:** `stats.dim` refuses `dim: 'ip'`; `stats.post` refuses `slug: '../x'`; `navFor`
  shows Stats for all three roles; `BUILT.has('stats')`.
- [ ] **Step 2: Run** `cd admin-app && npx vitest run test/routes.test.ts test/nav.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with a placeholder-free `Stats.svelte` that shows the panel tabs only (the panels land in B4-B7; until then the tabs that exist are the only tabs).
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: Stats page, menu entry and routes"`

### Task B3: Chart kit

**Files:**
- Create: `src/renderer/charts/palette.ts`, `scale.ts`, `markers.ts`, `ChartFrame.svelte`, `LineChart.svelte`,
  `BarList.svelte`, `DataTable.svelte`
- Modify: `src/renderer/theme/tokens.ts` (series tokens `series1..series4`, `grid`, `axis` per role x mode)
- Test: `test/chartPalette.test.ts`, `test/chartScale.test.ts`, `test/chartMarkers.test.ts`

**Interfaces:**
- Consumes: `ROLE_THEMES`, `contrast.ts` (`ratio`, `over`), `src/renderer/data/exam-dates.json`.
- Produces:
  - `palette.ts`: `seriesColors(role, mode): string[]` (fixed order, at most 4; a 5th series folds into "Other"),
    `checkPalette(colors, surface): { pass: boolean, failures: string[] }` implementing the `dataviz` checks that
    matter here: each colour >= 3:1 against the surface, adjacent pairs distinguishable under simulated protanopia,
    deuteranopia and tritanopia (OKLab distance x100 >= 8), normal-vision pairs >= 15, never equal to a status colour.
  - `scale.ts`: `niceTicks(min, max, count): number[]`, `xDays(from, to): string[]`, `pathFor(points, x, y): string`
    (breaks the line at `null`, so a gap day is a gap).
  - `markers.ts`: `examMarkers(from: string, to: string): { name, from, to, note }[]` (each year in range; marked
    "Approximate. Check the official date." as the JSON says).
  - `ChartFrame.svelte` props `{ title, source: string, note?: string, table: { columns, rows } }`: title, the source
    label under it ("Source: our counter"), a "Show table" / "Show chart" toggle (`aria-pressed`), the slot.
  - `LineChart.svelte` props `{ series: { name, points: (number|null)[] }[], days: string[], estimatedDays: string[], markers }`:
    2 px lines, one y-axis, recessive grid, estimated days drawn dashed with a texture band and named in the legend
    ("estimated"), exam markers as labelled bands, a crosshair tooltip on hover and on arrow keys (focusable plot,
    `role="img"` with an `aria-label` summary), draws in with opacity only, no motion under reduced motion.
  - `BarList.svelte` props `{ rows: { key, label, value, est?: number }[], max?: number }`: horizontal bars, value as
    text in the text colour, est part hatched and labelled.
  - `DataTable.svelte`: sortable table, numbers right-aligned and tabular.

- [ ] **Step 1: Failing tests:** `checkPalette(seriesColors(role, mode), surface)` passes for all six variants with
  the surface composited over the brightest mesh pool; it fails a fixture with two near-identical greens;
  `pathFor([1, null, 3], …)` has two `M` commands; `niceTicks(0, 97, 5)` is `[0, 20, 40, 60, 80, 100]`;
  `examMarkers('2027-01-01', '2027-12-31')` has 4 entries and `examMarkers('2026-12-01','2027-02-01')` has CSEE results only.
- [ ] **Step 2: Run** `npx vitest run test/chartPalette.test.ts test/chartScale.test.ts test/chartMarkers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; adjust series token values until the palette test passes and note each adjustment beside the value.
- [ ] **Step 4: Run** `npx vitest run test/theme.test.ts test/chart*.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: SVG chart kit with table view, exam markers and validated series colours"`

### Task B4: Overview and Real time panels

**Files:**
- Create: `src/renderer/screens/stats/Overview.svelte`, `Realtime.svelte`, `src/renderer/lib/stats.ts`
- Modify: `src/renderer/screens/stats/Stats.svelte`
- Test: `test/stats.test.ts`, `e2e/stats.spec.ts` (with a seeded dev CMS: extend `cms-worker/dev.mjs` with a `--seed-stats` option that fills the tables of A6 for 400 days and fakes `aeQuery`)

**Interfaces:**
- Consumes: routes of B2, chart kit of B3.
- Produces in `lib/stats.ts` (pure): `cardText(n, est, kind): { value: string, note: string | null }` (thousands
  separators, "estimated from 1 in N views, 14:00 to 18:00" notes built from `estimated`), `rangeLabel(range, since)`,
  `estimatedNote(estimated): string | null`.
- Overview: range pills Now (opens Real time), Today, Week, Month, Year, All time ("since <date>"); cards Views,
  Average daily visitors (with "at least" and the lower-estimate tooltip), Engaged reads (source engage, UTC days
  noted), newest post card (views since publishing); the line chart with gaps and estimated days; growth-plan KPI
  cards from sources that exist (search ones appear with Part C).
- Real time: last 30 minutes, minute bars, top pages, channels, countries; refreshes every 60 s only while visible
  and the window is focused, stops after 30 minutes without input (a Refresh button stays), at most 600 calls a day
  counted in the renderer.

- [ ] **Step 1: Failing tests:** `cardText(1234, 0)` is `1,234` with no note; with an estimated range the note names
  the rate and hours; `estimatedNote([])` is null; e2e: owner opens Stats > Overview > Month, sees the source label
  under every card and chart, presses "Show table" and the table has one row per day with an empty cell (not 0) for a
  gap day; Real time stops refreshing when the window loses focus (count of calls in the fake stays still).
- [ ] **Step 2: Run** `npx vitest run test/stats.test.ts` and `npx playwright test e2e/stats.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: Stats overview and real time"`

### Task B5: Posts panel and the per-post view

**Files:**
- Create: `src/renderer/screens/stats/Posts.svelte`, `PostStats.svelte`
- Modify: `src/renderer/screens/Posts.svelte` (row action "Stats"), `e2e/stats.spec.ts`
- Test: `test/stats.test.ts`

**Interfaces:**
- Consumes: `stats.posts`, `stats.post`.
- Produces: tabs Best, Weakest, Rising, Falling, No readers in 30 days (definitions of B1, each explained in one line
  under the tab); the per-post view: chart since publishing with exam markers, sources, engagement (source engage),
  Search Console clicks and impressions when connected (source search-console, a separate card).

- [ ] **Step 1: Failing tests:** a publisher sees only their own posts in every tab and the "Stats" row action only
  on their own rows; opening another post's stats from the address of a stale screen shows the server's refusal as
  "This post's numbers are for its author and the editors." and no figure; an owner sees all.
- [ ] **Step 2: Run** `npx vitest run test/stats.test.ts` and `npx playwright test e2e/stats.spec.ts -g posts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: post rankings and per-post stats"`

### Task B6: Pages and sections, Traffic sources, Audience, Engagement, Site search, 404 pages

**Files:**
- Create: `src/renderer/screens/stats/Pages.svelte`, `Sources.svelte`, `Audience.svelte`, `Engagement.svelte`,
  `SearchTerms.svelte`, `NotFound.svelte`
- Test: `test/stats.test.ts`, `e2e/stats.spec.ts`

**Interfaces:**
- Consumes: `stats.dim`, `stats.events`, `stats.searchTerms`, `stats.notfound`.
- Produces: Pages (section bars, then pages; `(other pages)` explained); Sources (channels with named rows for
  WhatsApp and Old blog, referring sites, campaigns `utm_campaign` with source and content, landing pages); Audience
  (countries as a bar list, not a map: a map would need a geography file and colour-only meaning; Tanzanian regions
  and cities when the country is TZ, with the note "from the network's location, often the operator's city";
  devices = screen classes, browsers, systems); Engagement (two cards groups: counter events, engage figures; never
  summed); Site search (terms with a "no results" mark word, `(rare terms)` explained); 404 pages (path and count,
  a link to open it on the site through the existing allow-list).

- [ ] **Step 1: Failing tests:** `lib/stats.ts` `channelLabel('oldblog') === 'Old blog'`, `channelLabel('whatsapp') === 'WhatsApp'`;
  the Engagement panel's DOM has no element whose text adds counter and engage numbers (test: no total row); the
  search panel shows "(number or address removed)" literally when present; every panel has a source label and a
  table toggle (e2e loop over panels).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run && npx playwright test e2e/stats.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: pages, sources, audience, engagement, site search and 404 panels"`

### Task B7: Data quality, Dashboard cards, "Don't count my visits"

**Files:**
- Create: `src/renderer/screens/stats/DataQuality.svelte` (tab name "Data quality", distinct from the Insight
  "Quality" report)
- Modify: `src/renderer/lib/dashboard.ts`, `src/renderer/screens/Dashboard.svelte`, `src/renderer/screens/Account.svelte`
- Test: `test/dashboard.test.ts`, `test/stats.test.ts`, `e2e/stats.spec.ts`, `e2e/dashboard.spec.ts`

**Interfaces:**
- Consumes: `stats.quality`, `stats.overview?range=today`.
- Produces:
  - Data quality: each source with connected state, last sync, last error in plain words; per day accepted and set
    aside by reason, capped, counted without a visitor hash (Do Not Track / GPC); failed and lost days; the current
    send rate and its log; the UTC budget figures and, when the account ran out, "From HH:MM (UTC) the daily
    allowance was used up; views after that were not counted."; fixed notes: time zone Africa/Dar_es_Salaam, reads in
    UTC days, ad blockers hide some readers, visitors are a lower estimate, consent mode when `partial`.
  - Dashboard (owner, admin): cards "Views today" and "Average daily visitors (7 days)", source label "our counter",
    shown only once `stats.quality` reports the counter connected (redesign spec 5.3: cards only for sources that
    exist). Publishers: "Views of my posts (7 days)".
  - Account: a button "Don't count my visits" that opens `https://mayobebros.com/privacy-policy/#stats-off` in the
    browser (allow-listed https link) with the line "Do this once in every browser you use to read the site."

- [ ] **Step 1: Failing tests:** dashboard model hides the stats cards when the counter is not connected and shows
  them with the source when it is; the quality panel shows a lost day and a cap time from a fixture; the Account
  button calls the external-open IPC with exactly that address.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run && npx playwright test e2e/stats.spec.ts e2e/dashboard.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: data quality panel, dashboard stats cards, opt-out link"`

### Task B8: Look pass for the Stats screens

**Files:**
- Modify: `e2e/stats.spec.ts`, `e2e/look.spec.ts` (add the Stats panels), any panel file the pass fixes
- Test: those specs, `test/wording.test.ts`

- [ ] **Step 1: Write the failing check:** `lowContrast` (from `e2e/support/contrast.ts`) on every Stats panel for
  owner, admin and publisher, light and dark, at 1440 x 900, 1280 x 800 and 1000 x 700, with `roles` for panels one
  person reaches; chart marks counted as marks (3:1); tooltips and the table toggle measured; reduced-motion run has
  no running animation (`document.getAnimations()` empty after 500 ms).
- [ ] **Step 2: Run** `npx playwright test e2e/stats.spec.ts e2e/look.spec.ts`. Expected: FAIL until fixed (or PASS on the first run: then record it).
- [ ] **Step 3: Fix** what the checker reports; screenshot every panel to `~/.cache/mayobe-admin-shots/stats/` and look at each for label collisions and overflow (long Swahili page titles, 80-character campaign names).
- [ ] **Step 4: Run** the full unit suite and `npx playwright test` (about 14 minutes). Expected: all PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: Stats look pass (contrast in six themes, motion, long labels)"`

---

## Part C: external sources (each needs owner-supplied access; each ships alone)

### Task C1: Google Search Console (daily, kept beyond 16 months)

**Owner supplies (owner only):** a Google Cloud project with the Search Console API enabled; a service account and
its JSON key (secret `GOOGLE_SA_KEY` on `mayobe-cms`); the service account's email added as a **Restricted** user
of the property `sc-domain:mayobebros.com` (var `GSC_PROPERTY`).

**Files:**
- Create: `cms-worker/src/stats/google.js`, `cms-worker/src/stats/gsc.js`, `cms-worker/migrations/0015_stats_external.sql`
- Modify: `cms-worker/src/github.js` (move RS256 signing to `signRs256(pem, payload)`, used by both), `cron.js` (`JOBS`), `routes.js` (`/v1/stats/search?range=…&by=page|query`, `/v1/stats/indexing`)
- Test: `scripts/tests/cms-stats-gsc.test.mjs`

**Interfaces:**
- Produces tables `st_gsc_page_day(day, page, clicks, impressions, position, PRIMARY KEY(day, page))`,
  `st_gsc_query_day(day, query, clicks, impressions, position, PRIMARY KEY(day, query))` (top 1,000 rows each per
  day, `position` = Google's average), `st_gsc_inspect(url PRIMARY KEY, verdict, coverage, checked_at)`.
- `googleToken(env, scope): Promise<string>` (JWT bearer grant, cached in memory until 5 minutes before expiry).
- Job `gsc`: once a day, fetches the day 3 days back (Search Console's own delay; Search Console days are Pacific
  Time, labelled so on screen), then backfills one older day per run until 16 months are stored. Job `inspect`:
  inspects at most 40 article URLs per run, each at most once in 7 days.
- Routes: search answers carry `source: 'search-console'`, CTR computed per row from clicks and impressions of the
  same source; `indexing` -> `{ articles, inspected, indexed, checkedFrom, checkedTo }`.

- [ ] **Step 1: Failing tests** (fake Google endpoints): the JWT has `iss` = the service account email and `scope`
  `https://www.googleapis.com/auth/webmasters.readonly`; a day is written once and a rerun is idempotent; backfill
  moves one day per run and stops at 16 months; a 403 records `failed` with "Search Console refused the service
  account" and no rows; inspection never re-checks a URL inside 7 days and stops at 40 per run.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-stats-gsc.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and `scripts/tests/cms-*.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS: Search Console clicks, impressions, positions and article indexing, saved daily"`

### Task C2: Google Search panel, KPI cards, readiness line

**Files:**
- Create: `src/renderer/screens/stats/Search.svelte`
- Modify: `src/main/routes.ts` (`stats.search`, `stats.indexing`), `src/renderer/lib/readiness.ts`
  (`search-console` line), `src/renderer/screens/Readiness.svelte`, `Overview.svelte` (KPI cards), `PostStats.svelte`
- Test: `test/readiness.test.ts`, `test/stats.test.ts`, `e2e/stats.spec.ts`

**Interfaces:**
- Produces: panel tabs Words and Pages (clicks, impressions, CTR, position, each sortable, a chart of clicks and a
  separate chart of impressions: never two y-axes); "Good position, few clicks" list = position <= 10, impressions
  >= 100 in range, CTR under half the median CTR of rows at a similar position, with the hint "Rewrite the title and
  description."; KPI cards from `docs/growth-plan.md` section 6 that now have a source (clicks, impressions, average
  position, top 10 words, indexed articles); `rewriteCandidates(rows): Row[]` pure in `lib/stats.ts`.
- Readiness `search-console` line: text "Indexed articles", pass at >= 90% of articles indexed by the last
  inspections, fail below, unknown when not connected or the oldest inspection is over 8 days old; detail names the
  counts and dates.

- [ ] **Step 1: Failing tests:** `rewriteCandidates` picks a fixture row at position 4 with 300 impressions and 0.5%
  CTR and skips one at position 30; readiness gives pass for 140 of 150, fail for 120 of 150, unknown for stale or
  missing data; the panel's two charts are separate elements.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run && npx playwright test e2e/stats.spec.ts e2e/insight.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: Google Search panel, KPI cards and a real indexing line"`

### Task C3: Cloudflare Web Analytics and Page speed

**Owner supplies (owner only):** the `CF_API_TOKEN` of Task A6 must include Account Analytics Read (it already does);
the Web Analytics **site tag** of mayobebros.com (Cloudflare dashboard > Web Analytics > the site; var `CWA_SITE_TAG`).

**Files:**
- Create: `cms-worker/src/stats/cwa.js`, `src/renderer/screens/stats/Speed.svelte`
- Modify: `0015_stats_external.sql` (if not yet applied anywhere; else `0016`), `cron.js`, `routes.js`
  (`/v1/stats/speed?range=…`), `src/main/routes.ts`, `Overview.svelte` (a separate "Cloudflare visits (sampled)" card)
- Test: `scripts/tests/cms-stats-cwa.test.mjs`, `test/stats.test.ts`

**Interfaces:**
- Produces `st_cwa_day(day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled, PRIMARY KEY(day))` (days in UTC
  as Cloudflare reports them, labelled) from `rumPageloadEventsAdaptiveGroups` and the Web Vitals group; job `cwa`
  daily for yesterday plus a 30-day backfill. Speed panel: p75 LCP, INP, CLS with the status words Good / Needs work
  / Poor and icons (thresholds: LCP 2.5 s / 4 s, INP 200 ms / 500 ms, CLS 0.1 / 0.25), source "Cloudflare Web
  Analytics (sampled)".

- [ ] **Step 1: Failing tests:** GraphQL variables carry the site tag and the day bounds; a sampled answer stores
  `sampled = 1`; `vitalStatus('lcp', 2400) === 'good'`, `vitalStatus('inp', 600) === 'poor'`; the overview's
  Cloudflare card is a separate element with its own source and never feeds the counter chart.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** server and app suites. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Stats: Cloudflare Web Analytics cross-check and page speed panel"`

### Task C4: AdSense: review state now, earnings after approval

**Owner supplies (owner only):** an OAuth client of type "Desktop app" in the same Google Cloud project with the
AdSense Management API enabled, the consent screen set to **In production** (otherwise the refresh token expires
after 7 days); runs `node cms-worker/scripts/google-adsense-auth.mjs --client <id> --secret <secret>` on their own
computer (loopback sign-in, scope `https://www.googleapis.com/auth/adsense.readonly`), then sets the printed values
as secrets `GOOGLE_ADSENSE_CLIENT`, `GOOGLE_ADSENSE_SECRET`, `GOOGLE_ADSENSE_REFRESH` on `mayobe-cms`.

**Files:**
- Create: `cms-worker/scripts/google-adsense-auth.mjs`, `cms-worker/src/stats/adsense.js`,
  `src/renderer/screens/stats/Earnings.svelte`
- Modify: migration (`st_ads_state(at, state, pending_json)`, `st_ads_day(day, metric, key, value_micros, currency,
  PRIMARY KEY(day, metric, key))`), `cron.js`, `routes.js` (`/v1/stats/earnings?range=…`, owner only),
  `src/main/routes.ts`, `src/renderer/lib/pages.ts` (Earnings tab owner only)
- Test: `scripts/tests/cms-stats-adsense.test.mjs`, `test/stats.test.ts`

**Interfaces:**
- Job `adsense`: daily; `accounts.list` then the account's `state` and `pendingTasks`; when the state is `READY` and
  `content/ads.json` (Phase 5) or `site.config.json` says approved, `reports.generate` for yesterday by `DATE`,
  `PAGE_URL` and `COUNTRY_NAME` with `ESTIMATED_EARNINGS`, `PAGE_VIEWS`, `CLICKS`, `IMPRESSIONS`; amounts stored in
  micros with the currency AdSense gives. The panel shows the state in words before approval and earnings after;
  AdSense calls its own figures "estimated earnings", so the label keeps that word with the source.
- The helper script binds only `127.0.0.1`, uses PKCE, prints the refresh token once, writes nothing to disk.

- [ ] **Step 1: Failing tests:** an admin and a publisher get 403 from `/v1/stats/earnings`; before approval no report
  call is made; a report row is stored in micros with its currency and never converted; a revoked token records
  `failed` with "AdSense sign-in expired. The owner signs in again." (no internals); the helper refuses to listen on
  any address but 127.0.0.1 (unit test of its option parser).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** server and app suites. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Stats: AdSense review state and, after approval, earnings (owner only)"`

---

## Part D: policies and go-live

### Task D1: Privacy policy, cookie policy, consent switch in words

**Files:**
- Modify: `content/pages/privacy-policy.html` (new section "Counting visits" inside `{{#stats}}…{{/stats}}`: purpose
  (which pages are read, where readers come from, so we can write better articles), fields (page address without
  its query, the site that sent you (its name only), campaign tags, screen size class, browser and system family,
  country, region and city as Cloudflare estimates them from the network, a daily visitor number made from your
  network address and browser kind with a secret that is deleted after the day), what is never kept (IP address,
  full browser string, cookies), who processes it (Cloudflare), retention (raw records 3 months, daily totals kept
  without any visitor number), Do Not Track / GPC (counted without the daily visitor number), the opt-out button
  `{{stats-optout}}` (a `<button data-stats-toggle>` and `<span data-stats-state>`), and the consent mode sentence
  that differs for `none` and `accept`; the retention list gains both lines; the date at the top changes),
  `content/pages/cookie-policy.html` (row `mayobebros-stats-off`, Local storage, "Remembers that you asked us not to
  count visits from this browser. Created only when you press the button on the Privacy Policy page.", "Until you
  clear it or press the button again"), `scripts/build.mjs` / `scripts/lib/render.mjs` (the `stats` section flag and
  the `{{stats-optout}}` token)
- Test: `scripts/tests/stats-policy.test.mjs`, existing `messages.test.mjs`, `pages.test.mjs`

- [ ] **Step 1: Failing tests:** with `stats.enabled` the privacy page holds "Counting visits", the 3-month and
  "deleted after the day" sentences and one `data-stats-toggle` button; with it off none of these appear; the
  cookie page lists `mayobebros-stats-off` exactly when stats are on; `consent: accept` swaps in the "only after you
  press Accept" sentence; every key `js/stats.js` touches (`grep localStorage`) is in the cookie policy.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stats-policy.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node scripts/build.mjs && node --no-warnings --test scripts/tests/*.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Policies: describe the visit counter, its retention and the opt-out"`

### Task D2: Documentation, deploy order, rollback, owner checklist

**Files:**
- Modify: `CLAUDE.md` (new section "Stats: the visit counter and the app's Stats screens": what is counted, the AE
  contract, rollup tables, the guard ladder and its file, rulings 1-10, the switches `stats.enabled`, `stats.consent`,
  `stats.budget`, tests to run, "never edit `content/stats-rate.json` by hand except to roll back"),
  `cms-worker/README.md` ("Stats" section: secrets and vars, the owner checklist below), `worker/README.md`
  (the AE binding and `/v1/hit`), `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` (a dated note under
  section 9 recording rulings 2, 3 and 5)
- Test: `scripts/tests/stats-docs.test.mjs` (CLAUDE.md names every env var and secret the stats code reads; the
  README's deploy order lists migrations before deploys)

**Deploy order (owner only, in this order):**
1. Read the current daily views in Cloudflare Web Analytics; adjust `stats.budget` if the account already uses a lot.
2. Legal answer (spec section 4): ask a Tanzanian lawyer or the Personal Data Protection Commission whether the
   daily hashed visitor number is personal data under the Personal Data Protection Act 2022 and whether counting
   before consent is allowed. Owner decision: `stats.consent` = `none` (count everyone, spec default) or `accept`.
3. Cloudflare: create the API token (Account > Account Analytics > Read; nothing else), note the account id.
4. `cd worker && npx wrangler d1 migrations apply mayobe-engage --remote && npx wrangler deploy` (AE binding, `/v1/hit`,
   admin day route), with `NODE_OPTIONS=--dns-result-order=ipv4first`.
5. `cd cms-worker && npx wrangler d1 migrations apply mayobe-cms --remote`, `wrangler secret put CF_API_TOKEN`,
   `ENGAGE_ADMIN_TOKEN`, set vars, `npx wrangler deploy` (cron starts; the guard runs; rollup finds nothing yet).
6. Site: set `stats.enabled: true` and the chosen `consent`, rebuild, review `git status`, commit, push (policies and
   the script go live together).
7. Next morning: open Stats > Data quality in the app; check yesterday rolled up and the set-aside counts look sane
   against Cloudflare's figure.
8. Part C, when ready: Search Console service account (C1), site tag (C3), AdSense sign-in (C4).

**Rollback (owner only):** fastest: set `content/stats-rate.json` `rate` to 0 and push (no beacons within about 20
minutes); full: `stats.enabled: false`, rebuild, push (script and policy sections disappear together); the Worker
routes can stay (they only answer 204). Rollup tables are kept; deleting them is a separate owner decision.

- [ ] **Step 1: Failing test** `node --no-warnings --test scripts/tests/stats-docs.test.mjs`. Expected: FAIL.
- [ ] **Step 2: Write** the docs above.
- [ ] **Step 3: Run** it. Expected: PASS.
- [ ] **Step 4: Checkpoint** `yolo-mem checkpoint --project "/run/media/mclean/New Volume/my-site/.claude/worktrees/admin-cms" --goal "Stats phase" --done "plan tasks A1-D2" --next "owner deploy order step 1"`.
- [ ] **Step 5: Commit** `git commit -m "Stats: documentation, deploy order, rollback and owner checklist"`

---

## Owner checklist (everything outward-facing, owner only)

| Item | When | What is needed |
| --- | --- | --- |
| Legal answer, `stats.consent` choice | before D2 step 6 | lawyer or PDPC answer; `none` or `accept` |
| Cloudflare API token + account id | before A6 deploy | Account Analytics Read only |
| Engage admin token as a `mayobe-cms` secret | before A7 runs | the existing `ADMIN_TOKEN` value |
| Deploy engage, then CMS, then push site | D2 steps 4-6 | wrangler login, push rights |
| Search Console service account (Restricted) | C1 | Google Cloud project, JSON key, property user |
| Web Analytics site tag | C3 | from the Cloudflare dashboard |
| AdSense OAuth (consent screen In production) | C4 | Desktop OAuth client, one sign-in on the owner's computer |
| Raise or lower `stats.budget`, or move to Workers Paid | any time | owner's decision |

---

## Amendment A (2026-12-13): presentation research folded in (owner's request)

Source: `docs/stats-presentation-research.md` (read it; section 7 lists every change with MUST/SHOULD/COULD). Rulings:
- **Do all MUST and SHOULD items. Defer COULD** (custom date range and step arrows, hour x weekday heatmap, small multiples of top posts, optional 7-day average line). No map and no donut anywhere.
- The five rules above still bind: every number shows its source, sources never added together, estimated days dashed and named, gaps are gaps never zero, no identifiers.
- A comparison chip ("vs previous 7 days", arrow, word and percent) uses COMPLETE days only (today left out of both sides), is never shown when either side has estimated hours, a gap or fewer than 50 views (tooltip says why), and compares a source only with itself.
- "Today so far, until HH:MM" is a separate style from estimated (dotted last segment) and is never compared with a full day.
- Small counts show "fewer than 5"; shares are whole percents; a footer on charts says "Days: Dar es Salaam time (UTC+3)"; weeks start on Monday.

### Task B1b: Comparison and sparkline data (server)
**Files:** `cms-worker/src/stats/routes.js` (and `rollup.js` if needed), tests `scripts/tests/cms-stats-*.test.mjs`. **No migration unless unavoidable (if so, number 0016).**
Adds to the B1 answers, each with its own `estimated`/`gaps`, same one-batch D1 budget: (1) previous same-length range totals and daily series on `overview`; (2) visitors per day on `overview`; (3) previous-range totals on `dim/:dim` and `events`; (4) per-post last-30-days daily series on `posts` (about 30 numbers x at most 200 rows, or `posts?spark=1`); (5) first and last seen day per 404 path (`MIN(day)`, `MAX(day)`). Publisher scope, whitelists, role rules and error ids of B1 are unchanged and re-tested; never add a visitor identifier; the previous range of `all` is `null`.

### Task B4b: Overview and Real time upgrades (app)
Chart kit: `Sparkline`, a `partial` (so far) style next to `estimated` in `splitPath`, previous-period faint dotted line (`fold: 'none'`), publishing ticks and gap/outage ticks on the time axis from the app's own post list and `states`, `ColumnChart` (Real time as 30 time-ordered columns, current minute dotted), CSV download on every `DataTable`. Overview: comparison chips (rules above), sparklines in the Views and Average daily visitors cards, "Today so far", one-sentence summary above the chart, Day/Week granularity on Month/Year/All time (Monday weeks), the weekly summary card ("Last 7 complete days", five sentences), UTC+3 footer. Real time: headline "Views in the last 30 minutes: N", "fewer than 5" rows.

### Additions to B5 to B8 (read research section 7 for each)
- **B5:** one-line rule under each tab; Rising/Falling rows show the absolute change first and the percent only when the smaller side is 50 or more; row age and 30-day sparkline; "Not enough data yet" under 20 views; per-post view with a day-0 "published" marker, "first 7 days vs last 7 days" in words, top 5 sources, engagement as a separate card.
- **B6:** channels as a named bar list with whole-percent shares; countries as the sentence "N% of views came from Tanzania" plus a bar list, then regions with the network-location note; devices as a 3-4 row bar list; a "vs previous" column on each table (floors above); pages with section bars first and CSV.
- **B7:** "fewer than 5" and a word mark for "no results"; 404 rows show first and last seen; a data-quality strip calendar of the range from `states`/`estimated`; engagement cards get the same chips; dashboard cards "Views today (so far)" and "Average daily visitors (7 days)" with sparkline and no percent.
- **B8:** contrast checks for comparison lines, dotted "so far" segments (3:1) and change chips (4.5:1); long labels truncate with an ellipsis and the full text in tooltip and table; one number-format helper (grouping, 24-hour time, `TSh` 0 decimals for Part C).
