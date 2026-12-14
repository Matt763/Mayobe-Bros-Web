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
   Put it into `cms-worker/wrangler.jsonc` as the value of `CF_ACCOUNT_ID` (now `FILL-IN-cloudflare-account-id`).
   You should see: the file no longer holds `FILL-IN` on that line. The id is not a secret.
5. **Web Analytics site tag.** Cloudflare dashboard > Web Analytics > mayobebros.com: the site tag (32 characters). Put it into
   `cms-worker/wrangler.jsonc` as `CWA_SITE_TAG`. It must equal the `token` in the Web Analytics snippet the site already loads
   (`analytics.cloudflareToken` in `site.config.json`); if they differ, the site tag belongs to another entry.
   You should see: the two values are equal.
6. **The read-only token.** My Profile > API Tokens > Create Token > Custom: one permission only, **Account > Account Analytics > Read**,
   limited to this account. Copy the value into your password manager at once; Cloudflare shows it once.
   You should see: a token with exactly one permission. Never give it write permissions.
7. **Analytics Engine.** Cloudflare dashboard > Workers and Pages > Analytics Engine.
   You should see: it is turned on for the account. The dataset `mayobe_hits` appears only after the first counted visit.
8. **The rate-limit rule** (free plan, one rule): domain mayobebros.com > Security > WAF > rate limiting rules. Path equals `/v1/hit`,
   40 requests per 10 seconds per IP, block for 10 seconds. A blocked beacon is only not counted; no page is blocked.
   Important: this rule covers addresses on mayobebros.com only. The site sends its beacons to the Worker's own address
   (`commentsApi` in `site.config.json`, a `workers.dev` address), so the rule does **not** protect them today. What protects the
   account today: the flood brake in the Worker (soft, per Cloudflare location), the guard (switches the counter off at 85,000 requests
   an account day) and the Worker's own limits. To make the rule useful, the Worker needs an address on mayobebros.com (a separate job,
   it changes `commentsApi`); ask Claude when you want that.
   You should see: the rule listed and active.

## C. Database changes and the two Workers (owner only)

Order matters: tables first, then secrets, then the code that uses them.

9. **The counter's table (engage Worker).**
   `cd worker && npx wrangler d1 migrations apply mayobe-engage --remote`
   You should see: `0011_stats_salt.sql` applied (earlier ones already applied, nothing else new). It adds one small table for the day's secret.
10. **Deploy the engage Worker** (adds the visit route `/v1/hit`, the Analytics Engine binding `STATS` and the day route for the cron).
    `cd worker && npx wrangler deploy`
    Then: `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://mayobe-engage.mattmclean763.workers.dev/v1/hit -H "Origin: https://mayobebros.com" --data '{}'`
    You should see: `204` (it always answers 204 to the site's own address; an empty body is only recorded as one set-aside request, never as a visit).
    Then: `curl -s -o /dev/null -w "%{http_code}\n" https://mayobe-engage.mattmclean763.workers.dev/v1/admin/stats-day?day=2026-12-01`
    You should see: `401` (the day route needs the admin token).
11. **The CMS tables, in this order.**
    `cd cms-worker && npx wrangler d1 migrations apply mayobe-cms --remote`
    You should see these four applied, in this order: `0014_stats.sql` (the daily totals and the cron's own tables),
    `0015_published_author.sql` (who published a post, so a publisher sees only their own posts), `0016_stats_external.sql`
    (Search Console), `0017_stats_cwa.sql` (Cloudflare Web Analytics). Each can be applied twice without harm.
12. **Set the two secrets the counter needs** (inside `cms-worker/`; the command asks for the value):
    `npx wrangler secret put CF_API_TOKEN` (paste the token from step 6)
    `npx wrangler secret put ENGAGE_ADMIN_TOKEN` (the same value as the engage Worker's `ADMIN_TOKEN`; it is in your git-ignored `.admin-token` file, or in your password manager)
    You should see: each command ends with `Success`. `npx wrangler secret list` now shows `CF_API_TOKEN` and `ENGAGE_ADMIN_TOKEN` besides the five base names.
13. **Deploy the CMS server** (starts the cron that runs every 15 minutes).
    `cd cms-worker && npx wrangler deploy`
    You should see: the deploy output lists the schedule `*/15 * * * *`. The Worker has used 2 of the account's 5 cron triggers (engage 1, cms 1).
14. **Open the site once** after step 17 (a first counted visit makes the dataset). Until then the guard and the rollup may be recorded as
    failed in Data quality because the dataset does not exist yet. That is expected. If it is still failing an hour after the first visit,
    tell Claude.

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
    Ask Claude to sort the list for you: the files you meant to change (`site.config.json`, `data/stats.json`, the two policy pages, the pages
    that load the script) and the files changed only because the site was out of date. Add files by name or review the list first.
    The empty file `css/Mayobe AI` is yours: leave it alone and do not commit it.
19. **Owner only.** Commit and push the way you always do (with the ancestor check from the earlier checklist). Policies and the counter
    go live together.
    You should see: GitHub Actions "Build and deploy" finishes; opening `https://mayobebros.com/data/stats.json` shows `{"rate":1,"consent":"none"}`
    (or `accept`).
20. Open your own site in a browser window. To keep your own visits out of the numbers, open
    `https://mayobebros.com/privacy-policy/#stats-off` once in every browser you use (the app's Account page has the same link).
    You should see: "Visits from this browser are not counted." Do this before you test, or your test visit is counted.

## E. The next morning (check it worked)

21. Open the admin app > Stats > Data quality.
    You should see: yesterday as rolled up (a day with no visits is a gap, never a zero), the sources listed as connected or not connected, the
    set-aside numbers (bots, floods, bad requests) small compared with the views, and the last time each job ran. "Not connected" means the
    server has no credentials for that source. "Connected, nothing saved yet" means it has credentials and no day is stored yet. "Failing" means the
    last attempt was refused or timed out, with a short reason; older numbers stay on screen.
22. **Compare with Cloudflare.** The app's "Visits seen by Cloudflare" (Overview, from the Cloudflare Web Analytics job, UTC days) against the
    same UTC day in the Cloudflare dashboard.
    You should see: close numbers. They are never added to the counter's views (a different source, sampled, UTC days). A large gap is not an error
    by itself: readers who block the counter are missing from ours. Tell Claude if they differ by more than a few percent on a day with real traffic.
23. **Check the page speed numbers once.** Stats > Page speed: LCP in seconds, INP in milliseconds, CLS a plain score, one day each.
    Compare one day with Cloudflare dashboard > Web Analytics > Core Web Vitals (the 75th percentile).
    You should see: the same order of size (LCP of 1 to 4 seconds is normal). If LCP shows thousands of seconds, or no number
    while visits are fine, the unit or a field name is wrong; tell Claude. The field names and the units were written from Cloudflare's
    documentation and not from a live answer.
24. **The four by-hand checks of the Cloudflare queries** (Claude sits with you; the token is read from a hidden prompt):
    a. One Analytics Engine question: `read -s CF_API_TOKEN; export CF_API_TOKEN` then
       `curl -s "https://api.cloudflare.com/client/v4/accounts/FILL-IN-ACCOUNT-ID/analytics_engine/sql" -H "Authorization: Bearer $CF_API_TOKEN" --data "SELECT blob1 AS day, SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' GROUP BY blob1 ORDER BY n DESC LIMIT 5 FORMAT JSON"`
       then `unset CF_API_TOKEN`. You should see: JSON with a row for yesterday whose `n` is about the views Data quality shows.
    b. (No longer needed.) The earlier plan asked for a quote test; the code now refuses quote characters instead of escaping them.
    c. The account request count: in the Cloudflare GraphQL explorer run the query `ACCOUNT_REQUESTS_QUERY` from `cms-worker/src/stats/cf.js`
       (accountTag = your account id, start and end = today's UTC midnight and now). You should see: a number close to the Worker requests in the dashboard.
    d. After the first cron runs: `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --command "SELECT job, day, status, tries, rows, error FROM st_jobs ORDER BY at DESC LIMIT 20"`
       and `npx wrangler tail` for a minute. You should see: `guard` and `rollup` rows as `done` (or `failed` with a short reason, never a secret) and
       no "subrequest" or CPU-limit errors in the log.
25. **Check the rows guard on the real database** (once there are a few weeks of data; this was tested on a different SQL engine, not on Cloudflare's D1).
    The guard stops a wide range from reading too many rows (the free plan allows 5,000,000 reads a day for the account; one request may read at most 150,000).
    `cd cms-worker && npx wrangler d1 execute mayobe-cms --remote --json --command "SELECT COUNT(*) AS n FROM st_page_day WHERE (SELECT 0) <> 0 AND day BETWEEN '2000-01-01' AND '2100-01-01'"`
    then the same command without `(SELECT 0) <> 0 AND`. You can also put `EXPLAIN QUERY PLAN` in front of the first one and let Claude read the plan. In each answer read `rows_read` in the `meta` part.
    You should see: the first reads almost nothing, the second reads about the size of the table. If both read the whole table, the guard does not
    skip the scan on D1: tell Claude (the Stats screens stay correct, a very long range just costs more reads). The error `503 rows_budget`
    (a range too wide even after shrinking) has never been seen live and is not tested on the real database.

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

- **Stop the counting quickly (a brake, not a stop).** Set `content/stats-rate.json` to `{ "rate": 0, "set": "<today>", "reason": "stopped by the owner" }`
  and push. Pages stop sending within about 20 minutes (the script re-reads the file every 10 minutes at most). This is the only time to edit that
  file by hand. **The guard undoes this at the next 00:00 UTC** (it follows the real usage again and commits `"rate": 1` when usage is low),
  as long as the CMS server's cron runs. For a lasting stop use the next line.
- **Full stop.** Set `stats.enabled` to false (`"stats": { "enabled": false, ... }`) in `site.config.json`, rebuild and push: the script, the policy sections and the opt-out button
  disappear together. The Worker routes can stay (they only answer 204 and write nothing useful). The guard may keep committing the rate file; that is
  harmless while the counter is off.
- Stop the 15-minute cron only if you must: deploy `cms-worker` with `"triggers": { "crons": [] }`. It also stops the other cron jobs.
- The rollup tables are kept. Deleting them is a separate decision: it would erase history that no longer exists in Analytics Engine after 3 months.

## Later (not needed now)

- A real address on mayobebros.com for the Worker so the rate-limit rule covers `/v1/hit`.
- The map of countries, the heat map and a custom date range (left out on purpose; the bar lists are in).
- A check on Windows and a real 200% display; the screens were looked at on Linux only.
