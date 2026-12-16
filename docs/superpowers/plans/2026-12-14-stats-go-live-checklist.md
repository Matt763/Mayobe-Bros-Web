# Owner's go-live checklist: the visit counter and the Stats screens (2026-12-14)

Plain steps to switch the visit counter on and connect the Stats screens. Do them in this order, one at a time.

**Nobody has run these steps.** The counter, the rollup, the guard and the screens were built and tested on one computer against
made-up data and fakes. Nothing has been deployed, no secret has been set and nothing has been pushed. Every "You should see" line
below is what the code is written to do, not something anyone has seen live. If a step shows something else, stop and tell Claude
what you saw.

**"Owner only"** means the step creates something in the cloud, sets a secret, changes the live site or is a legal decision. Claude can
sit with you and read the output, but only after you say so. Never paste a token, key or password into the chat.

Commands with `wrangler` need `export NODE_OPTIONS=--dns-result-order=ipv4first` first (wrangler has stalled on IPv6 on this network).
Where a value is written `FILL-IN-...`, you put in your own value. No real id, token or address is written in this file.

Needs first: the admin app and its server must be live, meaning steps up to 21 of
`docs/superpowers/plans/2026-12-09-owner-go-live-checklist.md` are done (the database `mayobe-cms`, the GitHub App and the five base secrets).
The Stats part is a second deploy of the same server.

Which checkout you deploy from: the Stats code lives on the branch `worktree-admin-cms` (the admin app and server branch; later `main`, once it
is merged). That checkout already holds migrations `0001` to `0022` and the `*/15 * * * *` cron in `cms-worker/wrangler.jsonc`. If you set up
the server from it with the earlier checklist, then `0014` to `0017` were already applied in its step 10 and the cron started in its step 21, with
no stats secret yet: step 11 below then says "nothing to apply", which is correct. Until the secrets of step 12 are set, the `guard` and `rollup`
rows in Data quality are recorded `failed` every 15 minutes. That is expected and harmless.

The owner's helper prompt for the Cloudflare and Google screens is `docs/stats-connections-extension-prompt.md` (a local file, not committed).
It does the clicking in the consoles; you copy every secret yourself.

## A. Decide first (owner only)

1. **Read the current daily numbers.** Cloudflare dashboard > Web Analytics > mayobebros.com: note the busiest recent day's page views.
   Then Workers and Pages > Overview > Requests: note the busiest recent day's Worker requests.
   You should see: two numbers. The account may use 100,000 Worker requests a day. The counter's share is 50,000 (`stats.budget` in
   `site.config.json`). If the busiest day has more than about 40,000 page views, or the Worker already uses more than about 40,000
   requests, ask Claude before going on (the share may need to be lower). The guard lowers the counter by itself before the free plan runs out.
2. **Ask the legal question.** Ask a Tanzanian lawyer or the Personal Data Protection Commission: is the daily hashed visitor number
   (made from the day, the network address and the browser kind; the secret is deleted by the next morning) personal data under the
   Personal Data Protection Act 2022, and is counting allowed before the reader presses Accept? This is a legal decision for you and
   your adviser. It is not a technical one and Claude cannot answer it.
   You should see: a written answer you can keep.
3. **Choose the consent setting from that answer.** `"consent": "none"` counts every reader at once and stores nothing on the reader's
   device (the default). `"consent": "accept"` counts only readers who pressed Accept in the cookie notice; the screens then say the
   numbers are partial. Both texts are already in the Privacy and Cookie policies.
   You should see: one word, `none` or `accept`, written down for step 17.

## B. Cloudflare (owner only)

4. **Account id.** Cloudflare dashboard > Account Home > the account that holds mayobebros.com > the account id (32 characters).
   Put it into `cms-worker/wrangler.jsonc` as the value of `CF_ACCOUNT_ID` (now `FILL-IN-cloudflare-account-id`). Keep the quotes and the comma at the end of the line.
   You should see: the file no longer holds `FILL-IN` on that line. The id is not a secret.
5. **Web Analytics site tag.** Cloudflare dashboard > Web Analytics > mayobebros.com: the site tag (32 characters). Put it into
   `cms-worker/wrangler.jsonc` as `CWA_SITE_TAG`. Keep the quotes and the comma at the end of the line, for example `"CWA_SITE_TAG": "FILL-IN-your-tag",` (the last line of the list has no comma). It must equal the `token` in the Web Analytics snippet the site already loads
   (`analytics.cloudflareToken` in `site.config.json`); if they differ, the site tag belongs to another entry.
   You should see: the two values are equal.
6. **The read-only token.** My Profile > API Tokens > Create Token > Custom: one permission only, **Account > Account Analytics > Read**,
   limited to this account. Copy the value into your password manager at once; Cloudflare shows it once.
   You should see: a token with exactly one permission. Never give it write permissions.
7. **Analytics Engine.** Cloudflare dashboard > Workers and Pages > Analytics Engine.
   You should see: it is turned on for the account. The dataset `mayobe_hits` appears at the first write; the test in step 10 makes that first write.
8. **The rate-limit rule** (free plan, one rule only). First look: domain mayobebros.com > Security > WAF > rate limiting rules. A rule named
   "Stats hit flood brake" was made on 2026-12-13 (path equals `/v1/hit`, 40 requests per 10 seconds per IP, block for 10 seconds). If it is there
   and active, do nothing. If it is not there, make it with exactly those numbers. A blocked beacon is only not counted; no page is blocked.
   Important: this rule covers addresses on mayobebros.com only. The site sends its beacons to the Worker's own address
   (`commentsApi` in `site.config.json`, a `workers.dev` address), so the rule does **not** protect them today. What protects the
   account today: the flood brake in the Worker (soft, per Cloudflare location), the guard (switches the counter off at 85,000 requests
   an account day) and the Worker's own limits. To make the rule useful, the Worker needs an address on mayobebros.com (a separate job,
   it changes `commentsApi`); ask Claude when you want that.
   You should see: the rule listed and active.

## C. Database changes and the two Workers (owner only)

Order matters: tables first, then secrets, then the code that uses them.

9. **The counter's table (engage Worker).**
   `cd worker && npx wrangler d1 migrations apply mayobe-engage --remote` (wrangler asks to apply; type `y`)
   You should see: `0011_stats_salt.sql` applied (earlier ones already applied, nothing else new). It adds one small table for the day's secret.
10. **Deploy the engage Worker** (adds the visit route `/v1/hit`, the Analytics Engine binding `STATS` and the day route for the cron).
    `cd worker && npx wrangler deploy`
    Then: `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://mayobe-engage.mattmclean763.workers.dev/v1/hit -H "Origin: https://mayobebros.com" --data '{}'`
    You should see: `204` (it always answers 204 to the site's own address; an empty body is only recorded as one set-aside request, never as a visit).
    Then: `curl -s -o /dev/null -w "%{http_code}\n" https://mayobe-engage.mattmclean763.workers.dev/v1/admin/stats-day?day=2026-12-01`
    You should see: `401` (the day route needs the admin token).
11. **The CMS tables, in this order.**
    `cd cms-worker && npx wrangler d1 migrations apply mayobe-cms --remote` (wrangler asks to apply; type `y`)
    You should see these applied, in this order (or "no migrations to apply" if they were applied already, see the top of this file): `0014_stats.sql` (the daily totals and the cron's own tables),
    `0015_published_author.sql` (who published a post, so a publisher sees only their own posts), `0016_stats_external.sql`
    (Search Console), `0017_stats_cwa.sql` (Cloudflare Web Analytics) and, since 2026-12-16, `0022_stats_cwa_dims.sql` (Cloudflare's pages, referrers,
    countries, devices and browsers per day; apply it BEFORE step 13, the new cron job `cwa_dims` writes to it). Migrations `0018` to `0021` are
    the accounts, key vault and passkeys of the CMS and sit between them. Wrangler applies each file once. Do not run one by hand a second time: `0015`
    adds two columns and a second run fails with "duplicate column" (no damage done); the stats ones (`0014`, `0016`, `0017`, `0022`) can be repeated.
12. **Set the two secrets the counter needs** (inside `cms-worker/`; the command asks for the value):
    `npx wrangler secret put CF_API_TOKEN` (paste the token from step 6)
    `npx wrangler secret put ENGAGE_ADMIN_TOKEN` (the same value as the engage Worker's `ADMIN_TOKEN`; paste it at the prompt from your password manager or your git-ignored `.admin-token` file, with no space or new line at the end; never use `< .admin-token`)
    You should see: each command ends with `Success`. `npx wrangler secret list` now shows `CF_API_TOKEN` and `ENGAGE_ADMIN_TOKEN` besides the five base names.
13. **Deploy the CMS server** (starts the cron that runs every 15 minutes).
    `cd cms-worker && npx wrangler deploy`
    You should see: the deploy output lists the schedule `*/15 * * * *` and the service binding `ENGAGE` (the engage Worker, called by name: the cron's
    `engage` job used to fail with `engage_failed (status 404)` because a Worker cannot reliably fetch another Worker of the same account over its
    public workers.dev address). The Worker has used 2 of the account's 5 cron triggers (engage 1, cms 1).
    If the deploy stops with an error about Analytics Engine, or says the service `mayobe-engage` was not found, stop and ask Claude (deploy the engage Worker first, step 10).
14. **Wait for the first runs.** The dataset already exists (step 10). In the first few minutes the guard and the rollup may be recorded as
    `failed` in Data quality. That is expected. If they are still failing one hour after step 19, tell Claude.
    **The `engage` job:** after the deploy of step 13, read it once with
    `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --command "SELECT day, status, tries, error FROM st_jobs WHERE job = 'engage' ORDER BY at DESC LIMIT 3"`.
    You should see `done`. If the error still says `engage_failed (status 404)` the line after it says who answered: "the engage Worker has no
    stats-day route: deploy worker/" means step 10 was not done with this checkout (deploy it); "the answer is not from the engage Worker" means the
    address or the binding is wrong. To check the engage Worker by hand with your admin token (never paste the token in a chat):
    `curl -H "Authorization: Bearer <ADMIN_TOKEN>" "https://mayobe-engage.mattmclean763.workers.dev/v1/admin/stats-day?day=2026-12-15"` should give `200`.

## D. The site (owner only; push only when you decide)

15. Make sure the site's comments address is set (`commentsApi` in `site.config.json` is already set; the counter uses it).
16. Look at the rate file: `content/stats-rate.json` should say `"rate": 1`. Never edit it by hand except to roll back (see Rollback).
17. In `site.config.json` change the `stats` block to
    `"stats": { "enabled": true, "consent": "none", "budget": 50000 }`
    (use `"accept"` if your answer in step 3 says so; use a lower `budget` if step 1 said so). Then:
    `node scripts/build.mjs`
    You should see: the build finishes with no error, and the Privacy Policy and Cookie Policy now have the "Counting visits" parts.
18. **Look at what changed. Do not use `git add -A`.**
    `git status`
    You should see: the changed files. The committed built pages were already out of date compared with `js/site.js` before this work (a plain
    build rewrites about 2,277 files), and with the counter on every page also gains one script line, so expect **a very large list**. If the built
    pages are no longer tracked in git (step 3 of the earlier checklist is done), the list is short and only the source files appear.
    Ask Claude to sort the list for you: the files you meant to change (`site.config.json`, the two policy pages, the pages
    that load the script; `data/stats.json` is made by the build and is not tracked in git) and the files changed only because the site was out of date. Add files by name or review the list first.
    The empty file `css/Mayobe AI` is yours: leave it alone and do not commit it.
19. **Owner only.** Commit and push the way you always do (with the ancestor check from the earlier checklist). Policies and the counter
    go live together. The guard may already have committed `content/stats-rate.json` on `main`: if the push is rejected, run `git pull --rebase`
    and push again. Never force-push.
    You should see: GitHub Actions "Build and deploy" finishes; opening `https://mayobebros.com/data/stats.json` shows `{"rate":1,"consent":"none"}`
    (or `accept`).
20. First make one counted visit: open `https://mayobebros.com/` in a private window (it has no opt-out saved, so it is counted) and close it.
    Then, to keep your own visits out of the numbers, open `https://mayobebros.com/privacy-policy/#stats-off` once in every normal browser you
    use (the app's Account page has the same link). Do it in this order: opting out first means the visit above would not be counted.
    You should see: "Visits from this browser are not counted." in the normal browser.

## E. The next morning (check it worked)

21. Open the admin app > Stats > Data quality.
    You should see: yesterday as rolled up (a day with no visits is a gap, never a zero; the first rolled-up day is only partly counted if the site went live part-way through it), the sources listed as connected or not connected, the
    set-aside numbers (bots, floods, bad requests) small compared with the views, and the last time each job ran. "Not connected" means the
    server has no credentials for that source. "Connected, nothing saved yet" means it has credentials and no day is stored yet. "Failing" means the
    last attempt was refused or timed out, with a short reason; older numbers stay on screen.
22. **Compare with Cloudflare.** The app's "Visits seen by Cloudflare" (Overview, from the Cloudflare Web Analytics job, UTC days) against the
    same UTC day in the Cloudflare dashboard.
    You should see: close numbers. They are never added to the counter's views (a different source, sampled, UTC days). A large gap is not an error
    by itself: readers who block the counter are missing from ours. Tell Claude if they differ by more than a few percent on a day with real traffic.
22b. **Cloudflare's breakdowns (`cwa_dims`, since 2026-12-16).** After a few runs after step 13:
    `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --command "SELECT dim, COUNT(*) AS rows, COUNT(DISTINCT day) AS days FROM st_cwa_dim_day GROUP BY dim"`
    and the `st_jobs` rows of job `cwa_dims` (one row a day, newest first, one older day a run, up to 60 days back; Cloudflare keeps about 31, older days stay `lost`).
    You should see: five dims, the same number of days, `done` rows. A note "Some breakdowns were not available: <dim>" means Cloudflare refused that field
    name (they were written from its documentation, not a live answer): tell Claude which one. In the app: Stats > Overview > "Earlier visits (Cloudflare)".
23. **Check the page speed numbers once.** Stats > Page speed: LCP in seconds, INP in milliseconds, CLS a plain score, one day each.
    Compare one day with Cloudflare dashboard > Web Analytics > Core Web Vitals (the 75th percentile).
    You should see: the same order of size (LCP of 1 to 4 seconds is normal). If LCP shows thousands of seconds, or no number
    while visits are fine, the unit or a field name is wrong; tell Claude. The field names and the units were written from Cloudflare's
    documentation and not from a live answer.
24. **The by-hand checks of the Cloudflare queries** (Claude sits with you; the token is read from a hidden prompt):
    a. One Analytics Engine question: `read -s CF_API_TOKEN; export CF_API_TOKEN` then
       `curl -s "https://api.cloudflare.com/client/v4/accounts/FILL-IN-ACCOUNT-ID/analytics_engine/sql" -H "Authorization: Bearer $CF_API_TOKEN" --data "SELECT blob1 AS day, SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' GROUP BY blob1 ORDER BY n DESC LIMIT 5 FORMAT JSON"`
       then `unset CF_API_TOKEN`. You should see: JSON with a row for yesterday whose `n` is about the views Data quality shows.
    b. The account request count: in the Cloudflare GraphQL explorer run the query `ACCOUNT_REQUESTS_QUERY` from `cms-worker/src/stats/cf.js`
       (accountTag = your account id, start and end = today's UTC midnight and now). You should see: a number close to the Worker requests in the dashboard.
    c. After the first cron runs: `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --command "SELECT job, day, status, tries, rows, error FROM st_jobs ORDER BY at DESC LIMIT 20"`
       and `npx wrangler tail` for a minute (press Ctrl+C to stop). You should see: `guard` and `rollup` rows as `done` (or `failed` with a short reason, never a secret) and
       no "subrequest" or CPU-limit errors in the log.
25. **Check the rows guard against the real database** (after a few weeks of data; the guard was tested only on a local SQLite).
    The free plan allows 5,000,000 D1 reads a day for the account; one Stats request may read at most 150,000 by the server's estimate. Since
    2026-12-14 the server first reads only small tables, works the estimate out, and sends the big statements only when they fit. D1's own
    `rows_read` also counts index entries, so the estimate is a guide and not D1's exact figure.
    a. A request that fits (about a week): `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --json --command "SELECT COUNT(*) AS n FROM st_page_day WHERE day >= '2026-12-01'"`
       (use a date a week back). Read `rows_read` in the `meta` part.
    b. A year: the same command with a date a year back (or `'2000-01-01'`). Read `rows_read` again. You can put `EXPLAIN QUERY PLAN` in front to let Claude
       read which index is used.
    You should see: both numbers far under 150,000. A request over the estimate would send none of the big statements: it would read only the
    small tables (a few hundred rows) and the answer would say it was shortened (`clamped`), or answer `503 rows_budget` when even one day did not fit.
    With this site's real data an over-budget request is hard to reach, so that path is tested on made-up data only and has never been seen live.
    If `rows_read` in (b) is above 150,000, tell Claude.

## F. Search Console (optional, later; owner only)

26. **Service account (the better choice, no 7-day limit).** Google Cloud project with the Search Console API turned on and a service account
    with a JSON key (the extension prompt Part 2 does this). Search Console > Settings > Users and permissions > Add user: the service account's
    address (shown on its Google Cloud page, ends `iam.gserviceaccount.com`), permission **Restricted**. On 2026-12-13 this step was refused three
    times with "email not found"; try again later (Google can take time to know a new service account). The extra URL-prefix property the extension
    made is harmless.
    You should see: the account listed as a Restricted user.
27. **If Google keeps refusing, use the sign-in route instead.**
    `read -s GOOGLE_GSC_CLIENT; read -s GOOGLE_GSC_SECRET; export GOOGLE_GSC_CLIENT GOOGLE_GSC_SECRET` then `cd cms-worker && node scripts/google-gsc-auth.mjs`
    It prints an address; open it, sign in with the Google account that owns the property, allow read-only access. The refresh token is printed once.
    The consent screen must be set to **In production** (Google Auth platform > Audience): in "Testing" Google ends the token after 7 days
    and the job fails every hour with "Search Console refused the sign-in".
    You should see: a refresh token in the terminal and nothing written to a file.
28. **Put the secret on the server**, then the property:
    service account: `cd cms-worker && npx wrangler secret put GOOGLE_SA_KEY < FILL-IN-key-file.json` (then delete the key file);
    or the sign-in route: `npx wrangler secret put GOOGLE_GSC_CLIENT`, `npx wrangler secret put GOOGLE_GSC_SECRET`, `npx wrangler secret put GOOGLE_GSC_REFRESH`.
    Put the property into `cms-worker/wrangler.jsonc` as `GSC_PROPERTY` (`sc-domain:mayobebros.com` or `https://mayobebros.com/`, exactly as
    Search Console names it), then `cd cms-worker && npx wrangler deploy`.
    You should see: Data quality lists Search Console as connected; the first day appears within a few runs and older days fill in one a run
    (16 months). Search Console days are Pacific Time and 3 days behind; the screens say so.

## G. AdSense (held)

29. The AdSense earnings part is **not built**. It waits until the site is approved by AdSense and the owner has chosen the ad network
    (`docs/ad-networks-comparison.md`). Until then the app shows no earnings and the "Indexed articles" readiness line is the only Google part
    that runs. Do nothing here.

## Rollback (owner only)

- **Stop the counting quickly (a brake, not a stop).** Set `content/stats-rate.json` to `{ "rate": 0, "set": "FILL-IN-today-UTC", "reason": "stopped by the owner" }`.
  The `set` date must be **today's date in UTC (the date in London), not Tanzania's date**: run `date -u +%F` to read it. Between 00:00 and 03:00 in
  Tanzania the two dates differ, and with the wrong date the guard treats the file as stale and commits `"rate": 1` within 15 minutes.
  Run `node scripts/build.mjs --check` before you push (a typo makes the build fail on every deploy until the guard repairs the file).
  Push. If the push is rejected because the guard committed on `main`, run `git pull --rebase` and push again; never force-push.
  Pages stop sending within about 10 to 20 minutes (the script re-reads the file when its copy is 10 minutes old, and the site must redeploy first).
  This is the only time to edit that file by hand. **The guard undoes this at the next 00:00 UTC** (it follows the real usage again and commits
  `"rate": 1` when usage is low), as long as the CMS server's cron runs. For a lasting stop use the next line.
- **Full stop.** Set the rate to 0 (above) AND set `stats.enabled` to false (`"stats": { "enabled": false, ... }`) in `site.config.json`, run
  `node scripts/build.mjs --check`, rebuild and push: the script, the policy sections and the opt-out button disappear together. Setting
  `stats.enabled` to false alone does not stop pages that are already loaded: `data/stats.json` still takes its rate from the rate file, and a page keeps
  sending until its HTML is refreshed. The Worker's route has no rate check: it still writes one Analytics Engine point per call (and 204 to the sender).
  To stop the Worker writing at all, remove `analytics_engine_datasets` from `worker/wrangler.jsonc` and run `cd worker && npx wrangler deploy`
  (without the binding the route answers 204 and writes nothing). Pages take about 10 to 20 minutes to stop sending. The guard may keep committing the
  rate file while the cron runs; that is harmless while the counter is off.
- Stop the 15-minute cron only if you must: deploy `cms-worker` with `"triggers": { "crons": [] }`. It also stops the other cron jobs.
- The rollup tables are kept. Deleting them is a separate decision: it would erase history that no longer exists in Analytics Engine after 3 months.

## Later (not needed now)

- A real address on mayobebros.com for the Worker so the rate-limit rule covers `/v1/hit`.
- The map of countries, the heat map and a custom date range (left out on purpose; the bar lists are in).
- A check on Windows and a real 200% display; the screens were looked at on Linux only.
