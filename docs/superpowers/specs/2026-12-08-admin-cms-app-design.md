# Mayobe Bros Admin: desktop CMS app (design)

Date: 2026-12-08. Status: approved by the owner on 2026-12-08 (with the first-login profile step added).
Research behind it (session scratchpad, copied into `docs/admin-app/research/` when work starts):
old-panel inventory, site CMS surfaces and build portability, desktop shell/packaging/editor,
publishing/auth/CI, Blogger-style stats and APIs, the site's current measurement and growth plan.

## 1. Intent

The owner wants to run mayobebros.com without a terminal and without Claude: a desktop app for
Ubuntu and Windows with a login, where the team writes and publishes posts and pages, uploads
pictures, edits categories, ads and site settings, moderates comments, and sees accurate statistics
about the audience. Pressing **Publish** must change the real site.

It replaces the old admin panel (`MY WEBSITE PROJECTS/Main.Mayobe.Bros`, a Supabase web panel) for the
site as it is now (static HTML on GitHub Pages, Markdown posts, `scripts/build.mjs`, Cloudflare Workers).
The old panel's lessons are part of the brief (section 13).

"Professional" here means: roles enforced on a server, never only in the screens; drafts private;
every action logged; numbers that are real and labelled with their source; updates that cannot be faked.

## 2. People and roles (decided by the owner: owner, admin, publisher)

| Can do | Owner (one person) | Admin | Publisher |
|---|---|---|---|
| Write drafts, upload pictures | yes | yes | own posts only |
| Send a post for review | yes | yes | yes |
| Approve and publish, edit live posts | yes | yes | no: a change to a live post is a revision that goes to review |
| Unpublish or delete posts | yes | yes | no |
| Pages (About, Contact, policies), categories, labels | yes | yes | no |
| Comments: approve, hide, delete, reply as Team | yes | yes | no |
| Stats | yes | yes | own posts only |
| Ads, site settings, newsletter overview | yes | no | no |
| Team (add people, roles, reset passwords), activity log, sessions | yes | no | no |

The split of admin vs owner is the designer's proposal shown to the owner on 2026-12-08 and not
objected to. The server checks every one of these rules on every request.

**Every team member is a public author (owner, 2026-12-08):** "everyone uses their own name and author
page when they publish content with their own account". Each CMS account has an author profile (name,
slug, role line, bio, optional real photo with alt text, optional social links); it becomes an entry in
`authors` in `site.config.json`, which gives the person a byline and an `/author/<slug>/` page. A post's
`author` is always the account that wrote it (an owner/admin can reassign it). The author entry is
committed together with that person's first published post; later profile edits by a publisher go to
review like a post. Site rules stay: no stock or generated faces (silhouette until a real photo), and the
author page's "How articles are made" list must still match the Editorial Policy.

## 3. Goals, non-goals, anti-goals

**Goals**
1. Owner, admins and publishers sign in with email + password; owner and admin also with a 6-digit
   authenticator-app code (TOTP).
2. Posts: list, write, preview exactly as the site draws them, quality checks, cover pictures made to
   the site's rules automatically, drafts, review, scheduling, publish, unpublish, delete.
3. Pages, categories and labels, picture library, comments, newsletter overview, site settings, team,
   activity log.
4. Ads: AdSense controls, the owner's own sponsored banners, and other ad networks' code, all owner-only,
   all locked off until the owner marks AdSense approved (override with a warning).
5. Stats like Blogger's Stats, with real numbers, each labelled with its source (section 9).
6. Publish reaches the live site in about 2 to 4 minutes, and the app shows the progress.
7. Installers: Windows `.exe` (per-user, no admin) and Ubuntu `.deb`; both update themselves and verify
   a signature before installing an update.

**Non-goals** (owner, 2026-12-08: "no readers account or payments")
- Reader accounts, followers, payments, subscriptions.
- Results imports and past-papers processing (they run for hours on the owner's Linux machine; they stay
  with Claude Code and the existing scripts).
- AI writing tools (Google AdSense refuses mass AI-written content; the writing guide forbids invented text).
- A visual page/theme builder or custom CSS/JS box (the old panel had one; it bypasses the site's security
  policy).

**Anti-goals** (would make it a failure even if it "works")
- Any role rule enforced only in the app.
- A fake, estimated or blended number shown as a fact; numbers from different sources added together.
- A publish that silently breaks the live site (for example an emptied `content/papers-manifest.json`
  deletes 1,755 past-papers files without an error).
- Tokens or passwords in plain files, logs, the repo, or the app bundle.
- Ads or third-party code that ignore the cookie notice, or switch on before AdSense approval without the
  owner's explicit override.
- Anything that weakens the AdSense application (thin, placeholder, scaled or misleading content).

## 4. Constraints (from the repo and the research)

- **Site rules stay in force** (`CLAUDE.md`, `docs/writing-guide.md`): quality bar, no invented facts,
  no picture reused on two pages (`scripts/tests/pictures.test.mjs`), covers WebP about 1400 px under
  250 KB (the build does not check this: the app must), literal alt text, generated files never edited
  by hand (`popular.json`, `qa.json`, `results-manifest.json`, `papers-manifest.json`, built HTML).
- **Front matter** is parsed by a small YAML subset (`scripts/lib/frontmatter.mjs`): an inline `# comment`
  becomes part of the value, `True` is a string (so `draft: True` would publish), multi-line values are
  dropped. The app must WRITE front matter itself (never let people type raw YAML for the fixed fields)
  and must validate with the same code as the build.
- **Special posts** (`app: results`, `app: papers`) have fixed slugs and must keep an empty body: the app
  shows them read-only.
- **Content Security Policy** is built per page with script hashes (`render.mjs`); any new third party
  must be added in the builder, not by pasting code.
- **Worker CORS** only allows mayobebros.com; calls from the desktop app go through the app's main
  process to the CMS server, never from the page inside the app.
- **Cloudflare Workers free plan (owner confirmed 2026-12-08):** 100,000 requests a day for the whole
  account (comments, newsletter, reads, results pages, PDFs, the CMS and the new counter together),
  10 ms CPU per request, D1 100,000 row writes a day, 5 cron triggers per account (one used). Expensive work
  (password hashing) must not run in a Worker. Peak daily page views are not known yet: the counter has a
  budget guard (section 9).
- **The GitHub repository is public** (`Matt763/Mayobe-Bros-Web`): drafts must never be committed;
  installers published on its Releases are public (they contain no secrets).
- **The build is portable** (checked 2026-12-08): a clean Linux clone rebuilds all 2,727 generated files
  byte for byte in about 1.6 s of checking; Chromium and ffmpeg are only needed for new share and email
  pictures. Windows clones need `.gitattributes` (`* text=auto eol=lf`) or every hash changes.
- **Share cards** use Lato / Noto Sans system fonts (`scripts/tools/share-card.html`): a CI runner without
  them draws different cards. Bundle the fonts or install them in CI.
- **Windows code signing** is out of reach for now (Azure Artifact Signing: individuals in the USA/Canada
  only; OV certificates cost money and still start with warnings). Ship unsigned: SmartScreen shows
  "More info > Run anyway" once; Windows 11 Smart App Control, if on, blocks unsigned apps entirely
  (document it for the team).
- **Privacy law:** Tanzania's Personal Data Protection Act 2022 may treat a hashed visitor count as
  personal data; the owner must ask a Tanzanian lawyer or the Personal Data Protection Commission. The
  privacy and cookie policies must describe the new counter before it goes live.

## 5. Approaches considered

| | How | Trade-offs | Verdict |
|---|---|---|---|
| **A. Team accounts on a small CMS server** | Desktop app talks to a new Cloudflare Worker (`mayobe-cms`) that holds users, roles, drafts and the audit log, and alone can commit to GitHub through a GitHub App. GitHub Actions builds and deploys. | Most code; one-time Cloudflare/GitHub setup. Roles really enforced, drafts private, writers need no GitHub account, no GitHub token on team laptops. | **Chosen by the owner, 2026-12-08** |
| B. Everyone signs in with GitHub | App commits with each person's GitHub token; publishers open pull requests. | No new server for posts, but drafts are public (public repo), admin vs publisher cannot be told apart on a personal account (needs a GitHub organisation), every writer needs GitHub. | Rejected |
| C. App builds and pushes from one laptop | Like Claude does today. | One machine only, Chromium/ffmpeg on Windows, no team. | Rejected |

**App shell:** Electron (current 45.x) with electron-builder and electron-updater, UI in Svelte 5 +
TypeScript + Vite. Why: the preview must look exactly like the site, and Electron renders with Chromium
on both systems; Node is built in for picture processing (`sharp`) and for running the site's own
renderer and lint. Tauri 2 was the alternative (smaller, mandatory update signatures) but its Linux
webview shows blank windows on some NVIDIA systems and renders differently from Chrome. Cost of Electron:
plan two Electron upgrades a year; add our own update signature check (section 11).

**Editor:** CodeMirror 6 source editor for the article body, with a side-by-side live preview rendered by
the site's own `scripts/lib/markdown.mjs` and `css/style.css`. Fixed fields are a form above it. Why: the
posts use custom syntax (`::video[..](..){..}`, `:::carousel`, tables) that every rich-text Markdown editor
tested (Milkdown, MDXEditor, TipTap, BlockNote, Toast UI) rewrites or breaks on save. A toolbar inserts
headings, links, pictures, tables, videos, PDFs and carousels as text, so writers need not learn the syntax.

## 6. Architecture

```
 Desktop app (Electron)                     Cloudflare                         GitHub
 ┌──────────────────────┐  HTTPS + session  ┌───────────────────────┐ GraphQL  ┌──────────────────────┐
 │ renderer (Svelte UI)  │ ───────────────▶ │ mayobe-cms Worker      │ ───────▶ │ repo main branch      │
 │  sandboxed, no Node   │                  │  D1 mayobe-cms (users, │ commit   │ content/, assets/     │
 │ preload: typed IPC    │                  │   drafts, audit, stats │          └──────────┬───────────┘
 │ main: session token,  │                  │   rollups)             │ Actions API         │ push
 │  sharp, renderer, lint│                  │  R2 cms-media (draft   │ ◀─────── ┌──────────▼───────────┐
 └──────────────────────┘                  │   pictures)            │  status  │ Actions: build +      │
                                            │  secrets: GitHub App   │          │ deploy-pages          │
                                            │   key, engage admin    │          └──────────┬───────────┘
                                            │   token, Google OAuth, │                     ▼
                                            │   Cloudflare API token │              mayobebros.com
                                            └──────────┬────────────┘                     │ beacon
                                                       │ admin API                         ▼
                                            ┌──────────▼────────────┐  Analytics Engine + D1 rollups
                                            │ mayobe-engage Worker   │ ◀── POST /v1/hit (new)
                                            │ (comments, newsletter, │
                                            │  reads, NEW counter)   │
                                            └───────────────────────┘
```

### 6.1 Where things live
- `admin-app/` in this repo: the Electron app. It imports the site's `scripts/lib/markdown.mjs`,
  `lint.mjs`, `frontmatter.mjs` and the shared validator (6.4) at app build time, so the preview and
  checks always match the site version the app was built from. A change to those files triggers a new
  app release.
- `cms-worker/` in this repo: the CMS server (plain ES modules like `worker/`, tests with `node:test`
  like `scripts/tests/*`).
- `.github/workflows/`: `deploy.yml` (site), `admin-app.yml` (installers).
- Neither folder is served by the site (6.6 deploys only public files).

### 6.2 Sign-in and sessions
- **Passwords:** the app derives a key with Argon2id (64 MiB, t=3, p=4, per-user salt from the server)
  and sends only that; the server stores `HMAC-SHA-256(pepper, derivedKey)` (pepper is a Worker secret).
  A stolen database still needs one Argon2id run per guess; the Worker never does expensive hashing.
  Minimum 12 characters; checked against a small common-password list in the app.
- **Second step:** TOTP (RFC 6238) required for every role (owner, admin and publisher; owner's decision
  2026-12-09, no SMS). Ten one-time recovery codes shown once at setup (stored hashed); setup is not done
  until the person confirms they saved them.
- **Emailed sign-in code (owner's decision 2026-12-09):** every sign-in, and every invite acceptance, also
  needs a code sent by email to the person's own address: 5 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`
  (31 symbols, about 28.6 million codes, more than NIST's "six decimal digits or equivalent"), valid 10
  minutes, single use, at most 5 wrong tries per code, a new code at most once a minute and 5 an hour per
  person, and every try counts toward the normal lockout (a new code never resets it). NIST SP 800-63B-4
  says "Email SHALL NOT be used for out-of-band authentication", so the email code is an EXTRA check on top
  of the password and the phone code, never the only second factor. A recovery code may stand in for the phone
  code at any time, and for the email code only after a real, temporary mail failure in the last 10 minutes
  (never both; a setup fault or the CMS's own daily cap never opens that door). The email has the code, the device name and the time, and no
  link. Sent with Cloudflare Email Service from the Worker (`send_email` binding): on the Workers Free plan
  it reaches only addresses verified in the Cloudflare account, which do not count toward any quota, so the
  owner verifies each team address when inviting (the newsletter's Resend allowance of 100 a day stays
  untouched). If the email cannot be sent the sign-in answers `mail_unavailable` and a recovery code can
  stand in.
- **Devices (owner's decision 2026-12-09):** the app makes a random device id on first run and sends it
  with every sign-in. The server remembers each person's devices (name, first and last use). A sign-in from
  a device not seen before (or removed) emails an alert to that person and, when it is not the owner, to the
  owner, and is written to the activity log. "My account" lists my devices with Remove (signs that computer
  out); the owner's Team screen lists everyone's. The device id is an identifier for alerts and the list,
  not a secret: the codes are the protection.
- **Lockout:** 5 failed tries per account per 15 minutes and per network (reuse `visitorNet()` logic),
  then a growing wait. Same error text for unknown email and wrong password.
- **Sessions:** random 32-byte token, stored hashed in D1 with device name, created/last-seen time;
  12 hours idle, 30 days absolute. The app keeps it with Electron `safeStorage` (async API) and **refuses
  to remember a login if the Linux backend is `basic_text`** (asks for the password each start instead).
  The app locks after 15 minutes idle and when the computer locks (password again, not TOTP).
- **New people:** the owner adds email, name, role; the server makes a one-time invite code the owner
  sends privately; the person sets their own password and TOTP in the app. Password reset by the owner
  works the same way. The owner's own lost access: recovery codes, else a documented `wrangler` command run
  by the owner on their machine.
- Every sign-in, failed sign-in, role change and session revoke goes to the activity log.

### 6.3 Drafts, review, publish
- **States:** draft → in review → approved (published) or scheduled; "changes requested" goes back to the
  writer with a note. A change to a live post is a revision with the same states; the live post stays as
  it is until the revision is published.
- **Storage:** draft text and fields in D1, pictures in R2, with the GitHub commit (`baseOid`) the draft
  started from. The app also keeps a local copy and autosaves to the server every few seconds while typing.
  Each save keeps a version (last 50 per post) for "restore an earlier version".
- **Publish (owner/admin):** the server re-checks the role, validates fields with the shared validator,
  checks the picture rules, then makes ONE commit on `main` with GraphQL `createCommitOnBranch` and
  `expectedHeadOid`: `content/posts/<slug>.md` plus its pictures (and deletions). Message
  `Publish: <title>` with a trailer naming the person and role. If `main` moved, it re-reads and retries
  once; if the same file changed on GitHub since the draft started (for example Claude edited it), the app
  shows both versions and lets the person choose.
- **Unpublish** writes `draft: true` (keeps history); **delete** removes the file and its pictures only if
  no other post uses them; renaming a slug adds the old slug to `aliases` automatically.
- **Guards before any commit** (server side): never touch generated files; never commit a change that
  removes or empties `content/papers-manifest.json`, `content/results-manifest.json` or
  `content/categories.json`; refuse `app: results|papers` posts; commit size and file-type allow-list
  (`.md`, `.html` under `content/pages/`, `.json` the screens edit, `.webp`, `.jpg`, `.pdf` under
  `assets/pdf/`).
- **Scheduling:** a scheduled post stays in D1 until its time; the CMS Worker's cron (every 15 minutes)
  publishes due posts the same way. The daily rebuild that dated ad banners need is a `schedule:` trigger
  in `deploy.yml` (so the GitHub App keeps read-only Actions access).

### 6.4 One validator for build and app
Move the front-matter rules now inside `scripts/build.mjs` into `scripts/lib/validate.mjs` (no behaviour
change; the build imports it; tests prove the build output is unchanged). The app, the CMS server and the
build all use it, so a post the app accepts is a post the build accepts.

### 6.5 Status after Publish
The server finds the Actions run for the commit (`actions/runs?head_sha=`), its jobs and steps (progress
bar), then the Pages deployment, then checks a small `/build.json` stamp on the live site. The app shows
"Building… Deploying… Live" and "live in about N minutes" from the median of recent runs. GitHub Pages
caches pages up to 10 minutes for returning readers: the app says so.

### 6.6 Building on GitHub Actions (site change)
- `deploy.yml`: on push to `main` and on request; `runs-on: ubuntu-24.04` (pinned); Node 22; install
  ffmpeg and the share-card fonts; restore a cache of share/email pictures and their hash files;
  `node scripts/popular-sync.mjs` with the engage admin token as a repository secret (skip on failure, as
  today); `node scripts/build.mjs`; copy only public files into `_site/` (allow-list built from
  `.build-manifest.json` plus static folders `css/ js/ assets/ vendor/ data/` and root files); upload with
  `actions/upload-pages-artifact`, deploy with `actions/deploy-pages`; `concurrency: pages`.
- Then the owner switches Pages source from "branch" to "GitHub Actions". Side benefit: the live site
  stops serving `content/*.md`, `scripts/` and `worker/` (CLAUDE.md "Not fixable from the repo").
- **Built files leave git (designer's call).** Once the Actions deploy is proven, one cleanup commit removes
  the generated output from git and adds it to `.gitignore` (the build manifest lists it); CI is the only
  place that builds for the live site. The hash caches (`.share-cards.json`, `.email-images.json`) and the
  pictures they describe stay committed, so CI does not redraw them. `content/popular.json` is refreshed in
  CI for the deployed copy only and never committed back.
- **Claude's workflow after the switch (designer's call):** work on `main` directly, `git pull --rebase`
  before every push (the CMS commits to `main` too), push source only; a local build is for preview and
  tests. CLAUDE.md "Publishing a post" step 6 and the "Live branch is main" memory are rewritten.
- Before switching: build in CI, crawl every address in the sitemaps on the artifact and compare with the
  live site (same files, same bytes except the expected).

### 6.7 Talking to the existing Worker
Comments and the newsletter overview reuse `mayobe-engage`'s admin API. The CMS server holds its admin
token as a secret and calls it for people whose role allows it; nobody's laptop holds that token. Admin
calls are limited to 60 per 10 minutes there, so the app never polls them on a timer.

## 7. Screens

1. **Sign in / unlock**, first-run setup (owner, 2026-12-08): after an account is created, the first sign-in
   cannot go further until the person has (a) set their own password, (b) set up TOTP if their role needs
   it and saved the recovery codes, and (c) **completed their author profile**: display name, page address
   (slug, suggested from the name, checked unique), short role line, bio (with the site's writing rules: a
   length range, no invented claims), optional real photo with alt text (otherwise the silhouette), and
   optional social links. A preview shows their future author page and byline. Until the profile is
   complete the app shows only this setup; the server refuses every other request from that account.
2. **Dashboard**: drafts waiting for review, my drafts, comments waiting, last publish status, today's
   visitors and page views (from Stats), site warnings (lint warnings count, build failures).
3. **Posts**: list with filters (published, drafts, in review, scheduled, mine), search, category and
   label filters. Read-only rows for results and past-papers posts.
4. **Post editor**: title, slug (from title, editable until first publish), category, label, section,
   tags (suggests existing tags, 3 to 5), excerpt (counter 120 to 160), meta title/description, author,
   date/updated, featured, cover picture + literal alt text + credit/source + focus point with a live
   link-preview crop, hero picture, email picture, aliases; body editor + preview (desktop and phone width,
   light and dark); toolbar for site syntax; **quality panel** = the build's lint warnings live (reading
   level, AI-sounding phrases, sources, alt text, income promises, word count 1,200 to 2,200, required
   sections "Common questions", "What to do next", "Sources and further reading"). Publishing with
   warnings needs a written reason (owner/admin), saved in the activity log. Buttons by role: Save, Send
   for review, Request changes, Schedule, Publish, Unpublish.
5. **Review queue** (owner/admin): side-by-side changes, approve/publish, request changes with a note.
6. **Pages** (owner/admin): the 13 pages in `content/pages/`; HTML source editor with preview; token helper
   for `{{contact-form}}`, `{{latest-posts:N}}` etc.; status pages (`manage`, `newsletter`) read-only.
   Legal pages show a reminder that policies must match what the site does.
7. **Categories and labels** (owner/admin): edit `content/categories.json` (names, short names, slugs,
   descriptions, hero pictures, sections). Adding a category also needs its menu icon: move `CAT_ICON` /
   `LABEL_ICON` from `render.mjs` into `categories.json` (site change, tests updated) and give the screen
   an icon picker. Slug changes are refused for categories that have posts (URLs).
8. **Pictures**: every picture in `assets/posts/` and in drafts, where each is used, upload (converted
   with `sharp` to WebP, longest side 1400 px, quality lowered until under 250 KB), credit and source fields,
   and a refusal to reuse a picture on a second post.
9. **Comments** (owner/admin): held comments with the reason, approve, hide, delete, reply as Team.
10. **Newsletter** (owner): subscriber counts by status, today's mail budget, what is queued (read-only;
    the Worker's own rules keep sending).
11. **Ads** (owner): section 8.
12. **Settings** (owner): a typed form for the safe keys of `site.config.json` (site name, description,
    social links, authors and their bios, home reading paths, `showEmptyTopics`, `copyGuard`, `aiAnswers`,
    `postsPerPage`). Keys that must match a deployed Worker or a data host (`resultsData.*`,
    `newsletterAction`, `commentsApi`, `pastPapers.*`) are shown read-only with the reason.
13. **Stats**: section 9.
14. **Team** (owner): people, roles, invite, deactivate, reset, sessions per device with "sign out";
    each person's author profile (name, slug, bio, photo, social links).
15. **Activity log** (owner): who did what and when; filter by person and action.
16. **My account**: password, TOTP, recovery codes, my sessions, my author profile.

Look: the site's own tokens (colours, type, light and dark) so the app feels like Mayobe Bros; the
`ui-ux-pro-max` lookups and a Playwright check at the app's window sizes.

## 8. Ads (owner's choice: own banners AND other networks' code, plus AdSense)

- **Data:** a new `content/ads.json` edited only by the Ads screen: `adsenseApproved` (bool, default false),
  `spots` (fixed list: `article-top`, `article-inside`, `article-end`, `sidebar`, `home-between`, `footer`),
  `banners` (picture, alt, link, start/end date, spots, advertiser name), `networks` (name, code, the
  addresses it loads from, spots, on/off), AdSense units per spot (`adsense.client` stays in the config).
- **Banners:** plain `<a href rel="sponsored noopener" target="_blank"><img></a>` from our own `assets/ads/`,
  labelled "Sponsored", shown only between start and end date (the daily rebuild in 6.3 turns them on and
  off). No outside code.
- **Other networks:** the builder writes an empty slot; `js/ads.js` loads a network's code only after the
  visitor pressed Accept (same gate as AdSense today). The builder adds that network's addresses to the
  CSP only on pages that show it, and hashes any inline part of its code. The privacy and cookie policies
  list every switched-on network automatically. When adding a network, the app scans the code and warns
  about pop-ups/pop-unders, redirects, anti-adblock and `document.write`, and says plainly when a network
  needs the policy loosened (`https:` wildcard) on ad pages; the owner must tick a confirmation.
- **Lock:** while `adsenseApproved` is false, every spot renders nothing; switching a spot on shows a
  warning and needs a typed confirmation. The rule in CLAUDE.md ("do not turn on ads until approved") is
  updated to describe this lock.
- `ads.txt` is edited on the same screen (the build writes it).

## 9. Stats (owner: "accurate analytics to understand my audience", like Blogger, real numbers)

**Sources, each shown with a label on every number; never added together:**
1. **Our counter** (new, primary): `js/stats.js` on every page sends one beacon per page view when the
   page is visible (`sendBeacon`, text/plain, no cookie, nothing stored in the browser except the owner's
   "don't count me" flag). `mayobe-engage` gets `POST /v1/hit`: path, referrer host, UTM tags, screen size
   class, browser and system family, country (`request.cf.country`) and city/region if Cloudflare gives it.
   Unique visitors: daily salted hash of network + browser family (salt deleted after the day; IP and full
   user agent never stored). Raw events go to Workers Analytics Engine (3 months), a nightly job rolls them
   up into D1 daily totals per page, source, country, device (kept for history). Bots: page-script only,
   `isbot`-style user-agent list, existing `looksLikeBot`/`looksTooBare`, per-network caps, origin check;
   the number set aside is shown. Visitors with Do Not Track / GPC count as page views without a visitor
   hash, and the data-quality panel says so (designer's call).
2. **Google Search Console API:** clicks, impressions, CTR, position per page and per search words; saved
   daily in D1 to keep more than 16 months.
3. **Cloudflare Web Analytics (GraphQL):** cross-check of visits and page speed (Core Web Vitals); marked
   "sampled".
4. **AdSense Management API:** earnings by day, page, country once approved; before that, the review state.
5. Existing site numbers: engaged reads, comments, reactions, newsletter sign-ups.

**Panels:** Overview (Now / Today / Week / Month / Year / All time; cards, chart, newest post card);
Real time (last 30 minutes); Posts (best, weakest, rising, falling, no readers in 30 days, per-post chart
since publishing); Pages and sections; Traffic sources (channel, site, campaign incl. old blog and WhatsApp
UTM tags, landing pages); Google Search (words, pages, "good position but few clicks: rewrite the title");
Audience (countries map, Tanzanian regions/cities, devices, browsers, systems, screen sizes); Engagement
(reads, sign-ups, comments, reactions, PDF opens, results searches); Site search terms incl. no-result;
404 pages; Page speed; Earnings; Data quality (sources, filtered counts, last sync, time zone
Africa/Dar_es_Salaam). Charts follow the `dataviz` skill.

**Strategy hooks** (`docs/growth-plan.md`): the KPIs listed there (indexed pages and 4xx, clicks,
impressions, position, top queries, users by source incl. WhatsApp, newsletter sign-ups, visits) each have
a card; the exam calendar (CSEE results late January, HESLB June to August, TCU July to October, PSLE
November) is drawn as markers on the charts.

**Who is counted (owner, 2026-12-08: "count everyone"):** every visitor, without waiting for the cookie
notice, because nothing identifying is stored. A switch (`stats.consent`: `none` | `accept`) is built in
so the owner can move to "only after Accept" if the legal answer requires it; the screens then label the
numbers as partial.

**Budget guard (free plan):** the counter may use at most a set share of the account's 100,000 daily
requests (start: 50,000). `js/stats.js` reads its send rate from a static file served by GitHub Pages
(`/data/stats.json`, costs no Worker request). The CMS cron watches the day's count; when it passes 70% of
the budget it commits a lower rate (for example 1 in 2) and the site rebuilds; at midnight (Africa/Dar_es_Salaam)
it goes back to 1. Hours counted from a sample are shown as "estimated from 1 in N views" with the exact
hours, never mixed silently with full counts. Cloudflare Web Analytics keeps counting meanwhile as the
cross-check. If traffic outgrows this, the Workers Paid plan (about $5 a month) removes the guard.

**Before it goes live:** privacy and cookie policies updated (new purpose, fields, retention, opt-out);
Cookie Policy lists the "don't count me" key; owner gets the legal answer in section 4.

**Note, 2026-12-14 (rulings made while building; the plan `docs/superpowers/plans/2026-12-09-stats-phase.md` has the full list, each can be reversed):**
- **Guard reset time (ruling 2).** The guard resets at 00:00 UTC, not at Dar es Salaam midnight as written above: Cloudflare's daily allowance of Worker
  requests is a UTC day, so a reset at 21:00 UTC would spend the same allowance twice. Within a UTC day the guard only lowers the rate; at the
  first run of a new UTC day it follows usage again. Consequence: a rate set by hand is undone at the next 00:00 UTC while the cron runs.
- **No per-network cap that drops real readers (ruling 3).** Tanzanian mobile networks share addresses, so a plain cap per network would erase
  readers on results day. Instead: a flood brake in the Worker (one network and browser kind over 60 hits a minute in one isolate) and, at
  rollup, views of one path from one network and browser kind beyond 200 a day are set aside; both numbers are shown in Data quality and visitors
  are labelled a lower estimate. The cap is soft: a script can still inflate counts, and only a Cloudflare rate-limit rule is a hard cap.
- **Who sees which post (ruling 5, changed in the build).** A publisher sees the Posts panel and the per-post view for posts they published
  (views, average daily visitors, engaged reads, comments, reactions, top 5 sources, Search Console figures); every other stats route answers 403.
  Earnings: owner only; admin: everything else. The plan matched the author name; the build matches the user id recorded at publish time
  (`drafts.published_author_id`, migration 0015), because a name can be freed by a rename and taken by someone else. Posts published before that
  migration, or outside the app, are in nobody's publisher scope.
- **Part C sources.** Search Console is read by a service account with Restricted access, or by an OAuth refresh token when Google refuses the add
  (a project left in "Testing" ends the token after 7 days); days are Pacific time, kept 16 months, plus URL Inspection of each article at most
  once in 7 days. Cloudflare Web Analytics is read through the GraphQL API with the site tag, one UTC day at a time, sampled, with the three Core
  Web Vitals as each day's 75th percentile. Neither is added to the counter's numbers. AdSense earnings are not built (held until approval).
- **Days:** rollups are Dar es Salaam days; engaged reads, the guard and Cloudflare Web Analytics are UTC days; Search Console is Pacific.

## 10. Security checklist

- Electron: `contextIsolation`, `sandbox`, `nodeIntegration: false`, a strict CSP in the app, no remote
  content loaded in the app windows, `will-navigate` and `setWindowOpenHandler` locked, every IPC message
  validated by schema, file access only through dialogs, no `shell.openExternal` except `https:` links the
  user clicked. Preview renders site HTML in a sandboxed `iframe` with no scripts.
- CMS server: every route checks session and role; input size limits; CSRF not applicable (bearer token,
  no cookies); rate limits; audit log; secrets only in Worker secrets; GitHub App with only Contents
  read/write, Actions read, Pages read, Metadata read on this one repository (never Workflows or
  Administration); short-lived installation tokens.
- Never log tokens or passwords; redact them in error reports.
- `security-review` before the first release; OWASP items checked are listed in the release notes.

## 11. Installers and updates

- `admin-app.yml`: on a tag `admin-v*`, matrix `ubuntu-24.04` and `windows-2025`, electron-builder makes
  `Mayobe-Admin-Setup-x.y.z.exe` (NSIS, per-user) and `mayobe-admin_x.y.z_amd64.deb`, uploads them to
  GitHub Releases.
- Updates: electron-updater from GitHub Releases, plus our own Ed25519 signature on every file (private
  key as a GitHub secret, public key built into the app); the app refuses an update whose signature does
  not match. Windows code signing can be added later without changing this.
- First install on Windows: "More info > Run anyway" once. Team guide in `admin-app/README.md`.

## 12. Order of work (each phase ends with tests, a check in the real app, and the owner's go)

0. **Site preparation:** `.gitattributes`; `scripts/lib/validate.mjs`; `deploy.yml` + public allow-list +
   parity crawl; fonts for share cards; owner switches Pages to Actions; CLAUDE.md updated.
1. **CMS server core + app shell:** sign-in, TOTP, sessions, team (owner only at first), posts list,
   editor + preview + quality panel, pictures, publish with status. Usable by the owner alone.
2. **Team workflow:** invites, review queue, revisions, versions, scheduling, activity log.
3. **Rest of the content:** pages, categories/labels (icons into JSON), picture library, comments,
   newsletter overview, settings.
4. **Stats:** counter + policies, Search Console, Cloudflare, data-quality panel.
5. **Ads:** `content/ads.json`, builder + `js/ads.js` + CSP, banners, networks, AdSense lock, policies.
6. **Installers and updates**, team guide, Earnings tab when AdSense approves.

## 13. Lessons from the old panel (do not repeat)

Writes open to anyone with a public key; any reader could make themselves admin; paid AI endpoints with
no login; admin password in about 12 committed files; settings saved but never applied (theme, analytics
id, custom CSS); autosave by a non-owner silently unpublished a live post; approval fields dropped on save
so submissions vanished; two ad screens with different field names; versions kept only in one browser;
publish date replaced by "now"; estimated revenue from made-up rates. Each has a matching rule above.

## 14. Owner's tasks (outward-facing; done only with the owner, step by step)

Create the GitHub App and install it on the repository; `wrangler` create D1 `mayobe-cms`, R2
`cms-media`, deploy `mayobe-cms` and set its secrets; add the engage admin token as a GitHub secret;
switch Pages to GitHub Actions; Google Cloud OAuth client for Search Console (and later AdSense);
Cloudflare API token with Analytics Read; generate the update-signing key; ask the legal question in
section 4.

## 15. Left to the builder

File layout inside `admin-app/` and `cms-worker/`; Svelte component structure; D1 schema details; the
exact public allow-list for `_site/`; the CMS server's address (`cms.mayobebros.com` route or a
workers.dev name); how the share-card cache is kept in CI; chart library (small, no CDN); wording of
messages (site rules: short, no "Sorry"/"Please", no internals).

## Decision: canvas editor (2026-12-09)

The post editor stays a Markdown editor, as section 5 already says; there is no visual (WYSIWYG) canvas.
The redesign (`2026-12-09-admin-app-redesign-design.md`, decision 2 and section 5.9) put the old panel's
editor layout on top of it: cover picture block and big title on the page, a words / reading strip, the
full formatting toolbar, a right panel of cards, Hide panel and Preview. The "canvas" in that spec is only
this layout; underneath, the text is the site's own Markdown in CodeMirror, and every toolbar button writes
the site's syntax (`::video`, `::youtube`, `::pdf`, `:::carousel`, tables) and nothing the site cannot
render (no font size, colour or alignment).

Why: the owner chose the old panel's layout on top of Markdown, because every rich-text editor tested
rewrote or broke the custom syntax on save (section 5), and the build's validator and lint read the same
text the editor shows.

What it means for later phases: Pages (Phase 3) keep an HTML source editor with preview in the same frame;
the preview stays the sandboxed `srcdoc` frame that runs no scripts; a later visual editor would need its
own spec and a round-trip test proving it never changes a post's Markdown. No phase plans one.
