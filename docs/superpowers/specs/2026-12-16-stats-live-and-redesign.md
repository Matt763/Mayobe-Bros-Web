# Stats live data and the app redesign (2026-12-16, owner's request)

Owner's words: "make sure all these items show real data, remove all unnecessary wording and texts, go online for the best way to design showing the data ... the app when opened should be live reading directly on the site, so if a new user just visits the app shows the change ... redesign settings as a professional expert in designing ... use /unslop to review the full app to remove any vibe coding by AI designs ... copy old viewers data from Cloudflare ... i want my app to read directly on the site visits, not third parties, because it's my site, i want real data of my own."

Tabs in scope: Overview, Real time, Posts, Pages, Traffic sources, Audience, Engagement, Google Search, Page speed, On-site search, 404 pages, Data quality.

## Where the data comes from (facts, checked 2026-12-16)

- Our own counter (`js/stats.js` -> engage Worker `POST /v1/hit` -> Workers Analytics Engine, AE) has been live since 2026-12-16. Before that there is NO own-counter data. A first visit reaches AE at once; the 15-minute cron rolls a Dar es Salaam day into D1 only after that day has ended (00:30 EAT). So today's numbers can only come live from AE; yesterday and earlier come from D1 rollups.
- Cloudflare Web Analytics history (31 days, 15 Nov to 15 Dec 2026) is saved in `st_cwa_day` (visits, page views, vitals per day). It is a separate, sampled source: it is NEVER added to the counter's numbers; it is shown beside them, labelled.
- Search Console is not connected yet (Google refuses the service account; the owner is fixing it). It must show a calm "not connected" state, not an error.
- Meta's and other bots' link scanners are refused by the engage Worker (403) and are not counted. Correct.

## Design direction (unslop skill, written for this product)

- Product: a desktop app where the Mayobe Bros team writes, publishes and watches a Tanzanian education and guides website.
- Character: calm, exact, plain-spoken.
- World: an editor's desk and a wall clock set to Dar es Salaam time. Ink on paper, one lamp.
- Moments (the only rich places): (1) the live visitors strip on Real time and the Overview (one big number that ticks, a thin per-minute pulse, the last few arrivals), (2) the main views-per-day chart. Everything else is quiet.
- Signature: one small live dot with the time of the last update ("Live, 19:13"), used ONLY where data is really live.
- Surfaces neutral and flat; no gradient washes, no glows, no colored shadows. Hairline borders. The role accent (CEO gold, admin blue, publisher graphite from `theme/tokens.ts`) stays and is the ONE accent; do not change the role identity, only how much of the surface it tints. Sentence case, no tracked uppercase labels, weights 400 and 500 (600 rarely), tabular figures, 4 px grid, one icon set and stroke, nested radii, hover/focus states, ONE easing curve, only transform and opacity animated, nothing loops except the live dot's single soft pulse (and not under reduced motion).

## Copy rules for every screen

- Delete explanation that a reader does not need. A card is: a label, a big figure, one short change line ("+12% vs previous 30 days") or nothing.
- The source of a number lives in the card's `i` tooltip, NOT in a "Source: ..." line under it (project rule: "named next to every number or in its tooltip"). Honesty stays: an estimate is dashed and says "estimated" in its tooltip, a gap is a break (never 0), "not connected", "connected, nothing saved yet" and "failing" stay three different states with short plain sentences, Cloudflare numbers are labelled "Cloudflare (sampled)" and never summed with ours, days are Dar es Salaam time stated ONCE per screen footer, not per card.
- No "Some days counted only readers who accepted the cookie notice" paragraph unless it is true for the range shown (then one short line).
- Wording rules still in force (`admin-app/test/wording.test.ts`): the word "code" never appears in user text (except "QR code"), no "Sorry", "Please", no "!" after a word, "OTP" names as in CLAUDE.md. Short labels, no trailing periods on labels, no hype words.
- Empty states say what will appear and when, in one sentence ("Visits appear here as they happen"). Never an explanation of how the counter works.

## Live reading

- Real time and the Overview's "today" read AE live through the CMS Worker. While the app window has focus the Real time tab asks every 15 s (not 60), the Overview's today figure every 30 s; when the window loses focus or is hidden they slow to 120 s or stop; they stop after the day's call budget (keep the existing budget idea in `lib/stats.ts`, `mb-admin-stats-calls`, but raise it to fit: 15 s polling for 8 focused hours = 1,920 asks; the free AE allowance is 10,000 read queries a day for ALL users and the cron). The server caches one AE answer for 10 s per isolate so two windows do not double the cost.
- A new arrival animates in (a row slides in, the count tweens); under reduced motion it just updates. No full-panel reload flashes: update in place, keep scroll and selection.
- On open the app shows the last saved numbers at once and then refreshes (no empty spinner screens: use the existing `lib/loading.ts` rules).

## Interface between the server job and the screens (server job writes the FINAL shapes below this line when done; screens read them before wiring)

<!-- SERVER-CONTRACT-START -->
Status: FINAL (server job, 2026-12-16; implemented and tested against fakes, NOT deployed, so nothing here has been seen live). Owner and admin only on every route below (a publisher gets 403 `stats_forbidden`). All routes are `GET`, need the session, and use the existing envelope rules: a gap or an unreadable figure is `null`, never 0; an estimate (`viewsEst`) is never added to an exact count (`views`); Cloudflare numbers are a separate source and are never added to the counter's. A query parameter that is not listed for a route is `400 bad_query`.

### 1. `GET /v1/stats/realtime` (extended; no query parameters)
The old fields are unchanged (`minutes`, `pages`, `channels`, `countries`, `truncated`, `available`, `realtime`, `partial`, `range`, `gaps`, `states`, `estimated`, `source: 'counter'`, `tz`). The route asks AE ONE grouped question for the window plus three shared ones (see "Cost" below). New fields, present only when `available` is true:
```jsonc
{
  "asOf": "2026-12-16T06:12:31.482Z",            // when this server instance asked AE; the window's part can be up to 10 s old and today's totals / the 30-minute visitors up to 30 s old
  "window": { "from": "ISO", "to": "ISO", "minutes": 30 },   // the last 30 whole minutes, the current one included (to = the end of the current minute)
  "last30": { "views": 12, "viewsEst": 0, "visitors": 7 },     // visitors = distinct readers with an exact view (a lower figure); null when that one question failed (then "visitors" is in sectionsUnavailable)
  "today":  { "day": "2026-12-16", "since": "ISO (00:00 Dar es Salaam)", "until": "09:12", "views": 140, "viewsEst": 0, "visitors": 61 } | null,   // today so far (Dar es Salaam day, "until" = Dar es Salaam clock); null when today's hours could not be read ("today" in sectionsUnavailable); today.visitors alone can be null
  "minutes": [{ "at": "ISO", "views": 0, "viewsEst": 0 }],   // exactly 30, oldest first, one whole minute apart, zero-filled (a minute with no view is 0 here: the window is a live count, not a rolled day)
  "pages":     [{ "path": "/post/...", "title": "..."|null, "views": 3, "viewsEst": 0 }],   // last 30 min, most viewed first; title null when the article list could not be read
  "sources":   [{ "channel": "search", "host": "www.google.com", "views": 2, "viewsEst": 0 }],   // channel + referrer host; host "" = none
  "channels":  [{ "channel": "search", "views": 2, "viewsEst": 0 }],
  "countries": [{ "country": "TZ", "views": 5, "viewsEst": 0 }],           // "" = unknown
  "devices":   [{ "device": "phone", "views": 6, "viewsEst": 0 }],          // phone | tablet | laptop | wide | unknown
  "browsers":  [{ "browser": "Chrome", "views": 6, "viewsEst": 0 }],        // "" = unknown
  "arrivals":  [{ "t": "ISO (second)", "path": "/...", "title": "..."|null, "country": "TZ", "channel": "search", "device": "phone" }],   // the latest 15 counted views, newest first; never a visitor id, address, browser string or hash
  "sectionsUnavailable": []                      // "visitors" and/or "today": optional parts that could not be read this time (their value is null; everything else still answers)
}
```
Each list holds at most 200 rows (`truncated: true` when more existed or the window held more than 3,000 groups). Exact (`views`, rate 1) and estimated (`viewsEst`, from sampled points) are summed apart. When the counter samples (rate 2 or 4), `arrivals` are the points that were written (1 in N views). `partial` is true when any counted view in the window, or today, was counted only after Accept. When AE cannot answer, or answers a row in a shape this code does not read (a time that is not `YYYY-MM-DD HH:MM:SS` inside the window), the answer is `available: false`, `realtime: { unavailable: true, reason: "ae_unavailable" | "unexpected_ae_format" }`, `minutes: []`, `gaps: [today]`, `states: [{ day: today, state: "live_unavailable" }]` and none of the new fields: show "real-time figures are unavailable", never zeros. An unavailable answer is never cached.
**Cost and polling:** AE allows 10,000 read questions a day for the whole account. One call is at most 4 AE questions; the server instance shares each for 10 s (the window question) or 30 s (today's hours, today's visitors, the 30-minute visitors) across every person and every route, so a 15 s poll costs about 2.5 questions on average. **Poll no faster than every 15 s** (the app's call budget of 2,400 a day per person stays).

### 2. Today's live figures in the range routes
`GET /v1/stats/dim/:dim?range=` (every dim: channel, ref, utm_source, utm_medium, utm_campaign, country, region, city, screen, browser, os, landing, section) now includes TODAY so far read live from AE (it was a gap before). Each row's `views` / `viewsEst` already contain today's part; a key that only today has is a row of its own, with `avgDailyVisitors: null`; `complete` and `previous` stay finished days only. New fields: `today: { "views", "viewsEst", "until": "HH:MM" } | null` (today's own total for that dimension; `null` = the live figures could not be read, and today is then a gap with state `live_unavailable`, as on overview and posts) and `visitorsThrough: "rolled"` (`avgDailyVisitors` counts finished days only). `partial` is true when today had readers counted only after Accept. A day that is already rolled is never also read live (live is only today's Dar es Salaam day, which the rollup never touches before it ends). Overview, Posts and one Post already did this and are unchanged. Events, 404, search terms and Quality stay finished-days only. Today's questions are shared 30 s per server instance with the real-time route and the overview.

### 3. Cloudflare dimension history: `GET /v1/stats/cloudflare/dims`
Query: `dim` = `page` | `referrer` | `country` | `device` | `browser` (required, else `400 bad_query`), and EITHER `range` = `today` | `week` | `month` | `year` | `all` (default `week`; counted back from the newest day Cloudflare data can exist, which is yesterday in UTC; `today` = that newest day; `all` = the newest 400 days; an unknown value is `400 bad_range`) OR `from` and `to` as real `YYYY-MM-DD` UTC days (`from <= to`, fewer than 400 days, `from` not after yesterday UTC; a `to` after yesterday is cut to it). `range` together with `from`/`to`, or only one of `from`/`to`, is `400 bad_query`. A repeated parameter is `400 bad_query`.
```jsonc
// not connected (CWA_SITE_TAG / account / token not set): nothing is asked of Cloudflare
{ "source": "cloudflare", "connected": false, "tz": "UTC", "dim": "page" }
// connected
{
  "source": "cloudflare", "connected": true, "sampled": true, "tz": "UTC", "dim": "page",
  "state": "ok" | "empty" | "failing", "lastError": null | "fixed sentence",    // empty = connected but no day saved yet; failing = the newest run of the job failed after the newest success; the older numbers stay
  "asked": "week" | "today" | "month" | "year" | "all" | "custom",
  "range": { "from": "2026-12-10", "to": "2026-12-15" },                       // the days looked at; from = the first SAVED day when the job has not reached further back yet
  "days": { "from": "2026-12-11", "to": "2026-12-15", "saved": 5 },           // the saved days inside the range (null / null / 0 when none)
  "gaps": ["2026-12-14"],                                                       // days of the range after the first saved day with no saved breakdown
  "states": [{ "day": "2026-12-14", "state": "pending" | "failed" | "gave_up" | "lost" | "no_events" | "unavailable" }],   // why: pending = not asked yet; lost = older than Cloudflare keeps (about 31 days); no_events = Cloudflare had no page loads that day; unavailable = the day has page loads but this dimension could not be read
  "rows": [{ "key": "/post/educational/...", "title": "..."|null, "visits": 41, "views": 55 }],   // summed over the saved days, most page loads (views) first, at most 200; key "" = none (referrer: direct); "(other)" last = everything below each day's saved top N, with visits null; title only for dim=page
  "total": { "visits": 120, "views": 190 } | null,                              // Cloudflare's own totals of the saved days (visits, page loads); views = the sum of rows[].views including "(other)"; visits do NOT add up (one visit can sit in several rows); null when nothing saved
  "truncated": false,                                                           // more than 200 distinct keys existed
  "clamped": null,                                                              // always null: the 400-day cap keeps every answer under the rows-read budget
  "notes": [{ "id": "sampled" | "utc" | "top" | "overlap" | "today", "text": "..." }]
}
```
Top N saved per day: page 50, referrer 30, country 30, device 10, browser 15 (by page loads), the rest as `(other)`. Keys are exactly what Cloudflare returns: page = `requestPath`, referrer = `refererHost`, country = `countryName` (probably a two-letter code like the counter's, but this was NOT seen in a live answer: show a key the screen does not know as it is), device = `deviceType` (`desktop`, `mobile`, `tablet` and so on), browser = `userAgentBrowser`. Days are saved by the cron job `cwa_dims` once the day job (`cwa`) has saved the day: newest first, one day a run (every 15 minutes), up to 60 days back; Cloudflare keeps about 31, so older days become `lost`. Numbers are Cloudflare's sampled estimates for real visitors (bot = 0). The five field names were written from Cloudflare's documentation and public examples, not from a live answer; a refused one is a note on that day's `cwa_dims` job ("Some breakdowns were not available: browser") and its dimension is simply missing for that day (`unavailable`). `GET /v1/stats/quality` -> `sources[id=cloudflare]` also reflects this job (`lastSync`, `lastError`, gaps).
<!-- notes for the screens: the app's main-process route table needs `stats.cloudflareDims` -> GET /v1/stats/cloudflare/dims (query: dim, range | from + to). The realtime route name is unchanged. -->

<!-- SERVER-CONTRACT-END -->

## File ownership (three jobs run together; do not edit another job's files)

- Server job: `cms-worker/**`, `worker/**` (engage), `scripts/tests/cms-*`, `scripts/tests/stats-*`, `scripts/tests/worker*`, migrations, READMEs of those folders.
- Stats screens job: `admin-app/src/renderer/screens/stats/**`, `admin-app/src/renderer/lib/stats*.ts`, `lib/statsView.ts`, their tests (`admin-app/test/stats*.test.ts`, `admin-app/e2e/stats*.spec.ts`), new stats-local components. NOT `ui/**`, `theme/**`, shell, Settings.
- Settings and app-wide job: `Settings.svelte`, `ConnectionDialog.svelte`, `Dashboard.svelte`, shell, `Sidebar`, `PageHeader`, `ui/**`, `theme/**`, global CSS, every screen outside Stats, their tests.
- Only the stats screens job may run Electron/Playwright and `npm run build` right now (builds write the shared `out/` folder). The others run `npx vitest run` and `npm run typecheck` only, and leave screenshots to the lead.
- Never commit, never push, never deploy, never run `wrangler`, never touch remote D1. The lead does those.
