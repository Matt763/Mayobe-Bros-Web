# Admin app and website in one flow: profile, site settings, comments, pictures, pages (design, 2026-12-15)

Owner's request (2026-12-15): "when I change on the app it also communicates with the website and the change applies to both, like posts." Then, for the same idea: site details, social links and contact, home page picks, newsletter and stats switches, comments (approval in the app and a notification for every new comment so the team can answer), hero section pictures, posts, editing page texts and pictures, and the app converting every picture and video before upload so files stay small and look good.

## 0. The one rule behind all of it

A change made in the app becomes ONE guarded commit on `main` (the way a post is published). The site is rebuilt by GitHub Actions from that commit, and the app follows the build to Live (`BuildStatus`). Nothing writes to the site any other way.

Already built (this session, local, not deployed): **Phase A, the author profile** (`POST /v1/me/site`, see CLAUDE.md "Profile reaches the website").

What every phase reuses, so each is small:

| Piece | Where | What it gives |
| --- | --- | --- |
| `guardedCommit()`, `withRetry()`, `site()`, `message()` | `cms-worker/src/publish.js` (now exported) | one commit, head check, one retry, 503 when GitHub cannot be read |
| `guardChange()` | `cms-worker/src/guards.js` | the last line of defence: allowed paths only, semantic check of `site.config.json` |
| `BuildStatus` | `admin-app/src/renderer/components` | the four steps to Live, the 15-minute give-up, a failed-build alert |
| audit, limits, roles | `audit.js`, `limits.js`, `requireSession` | who did what; 30 publishes per window; the server (never the menu) refuses a wrong role |

## 1. Research (2026-12-15) and what it decides

- **Pictures.** sharp's WebP default is quality 80, effort 4; AVIF default quality 50, effort 4; `smartSubsample` (better chroma) is off by default; the quality numbers of JPEG, WebP and AVIF are not comparable, so compare with a perceptual metric on our own pictures ([sharp output options](https://sharp.pixelplumbing.com/api-output), [Smashing on AVIF and WebP](https://smashingmagazine.com/2021/09/modern-image-formats-avif-webp/), [sharp YUV note](https://www.ctrl.blog/entry/webp-sharp-yuv/)). One guide suggests WebP 80 to 85 for full-width heroes and 75 to 80 for cards, and warns AVIF at high quality can outgrow WebP ([Camoa guide](https://camoa.github.io/dev-guides/media/image-media-craft/build-pipeline-optimization)); that is a blog, so it is a starting point to measure, not a rule. **Decision:** keep WebP (the site's rule, every browser, and the build already handles it). Today the app encodes in the renderer with canvas (`picture.ts`, quality stepped from 86 down to 50 until the file is at most 250 KB). Phase D keeps canvas as the default and adds a measured comparison against sharp before the owner decides on a native dependency (see 4).
- **Video.** For web delivery the common baseline is H.264 `-crf 23 -preset slow -movflags +faststart`; +6 CRF roughly halves the size; CRF values are not comparable between x264, VP9 and AV1; AV1 is about 50% smaller than H.264 but 10 to 50 times slower to encode and less supported, so VP9 WebM plus H.264 MP4 is the safe pair ([Transloadit](https://transloadit.com/devtips/reducing-video-file-size-with-ffmpeg-for-web-optimization/), [Mux](https://www.mux.com/articles/optimize-video-for-web-playback-with-ffmpeg), [FFmpeg wiki H.264](https://fftrac-bg.ffmpeg.org/wiki/Encode/H.264), [Evil Martians on AV1](https://evilmartians.com/chronicles/better-web-video-with-av1-codec)). The site already does this for the home hero (`scripts/tools/make-hero-video.mjs`: five sizes, WebM and MP4, `+faststart`). **Decision:** the app makes the same pair, with a hard size budget (the repo is on free hosting and a GitHub API commit is not a place for large files).
- **ffmpeg licence.** x264 is GPL; an FFmpeg built with it is GPL as a whole, and FFmpeg's own checklist for an LGPL build says to leave out `--enable-gpl` and libx264 ([FFmpeg legal](https://www.ffmpeg.org/legal.html), [FFmpeg LICENSE](https://ffmpeg.org/doxygen/8.0/md_LICENSE.html)). Whether shipping it as a separate program next to the app is "aggregation" was not settled by what I found, and it is not legal advice. **Decision needed from the owner (4).** Packaging facts: the binary must be unpacked from the asar (`asarUnpack`), and `ffmpeg-static` v4 downloads only the current platform's binary, so Windows and Linux installers must each be built on (or fetch for) their own platform ([electron-builder notes](https://github.com/eugeneware/ffmpeg-static/issues/35)).
- **Notifications.** Electron's main process has a `Notification` class (click event; keep a reference or it is garbage collected; on Linux clicks need the daemon's actions capability; on Windows a packaged app needs the right app id) ([Electron Notification](https://www.electronjs.org/docs/latest/api/notification), [Windows click issue](https://github.com/electron/electron/issues/18746), [Linux facts](https://github.com/withcoral/coral/issues/3760)). Cloudflare Durable Objects can hold WebSockets for push, with hibernation to save cost ([Cloudflare docs](https://developers.cloudflare.com/durable-objects/best-practices/websockets)), but SSE and polling are the simpler fallbacks for one-way notices ([comparison](https://flaviocopes.com/tools/websocket-sse-polling/)). **Decision:** the app's main process polls a cheap "anything new since N?" route every 60 seconds while it is running (tray badge, bell, OS notification). Push (a Durable Object) is Phase C2, only if the owner wants alerts with the app closed; until then the existing held-comment EMAIL stays the fallback.

## 2. Phases (each ends with tests, a real-app Playwright run and a CLAUDE.md note; nothing is deployed or pushed without the owner)

### Phase A, profile (DONE, local)
Save profile sends the author entry and photo; a person with no photo keeps the site's; Mclean's photo is on the site.

### Phase B, site settings (next)
Edit, in the app, the parts of `site.config.json` the owner chose, as a short registry of GROUPS, each with a role, a validator and its own commit:

| Group | Keys | Who | Notes |
| --- | --- | --- | --- |
| Site details | `slogan`, `title`, `description`, `keywords`, `heroBadge`, `footerText`, `footerCopyright` | owner, admin | length rules as `scripts/lib/validate.mjs` (title about 60 characters, description 70 to 160). `name`, `siteUrl`, `language` are NOT editable (they move every address and the canonical tags). |
| Social and contact | `social.*` (https links on the service's own host, like the profile), `contact.general`, `contact.support`, `contact.executive` (emails) | owner, admin | emails must be on `@mayobebros.com` unless the owner sets another domain in the form. |
| Home page picks | `homePaths` (title, kicker, sub, category, 2 to 4 existing post slugs each), `homeRecentCount`, and a post's `featured` flag | owner, admin | slugs are checked against the live post list; the build already refuses an unknown one. |
| Newsletter and stats | `newsletterAction` ("api" or ""), `stats.enabled`, `stats.consent`, `stats.budget` | owner only | each switch shows what it does on the live site and its effect on the Privacy and Cookie pages (the build already hides policy sections with the switch). A change needs the owner's authenticator OTP (the vault's step-up), because it changes what visitors are told. |

Never editable from the app: `adsense.*`, `analytics.*`, `turnstileSiteKey`, `commentsApi`, `indexNowKey`, `verification`, `blockAiCrawlers`, `aiAnswers`, `copyGuard`, `resultsData`, `pastPapers`, `pageHeroes` (a picture, handled in D). They change what scripts the site loads or what is crawled: a wrong value is a security or AdSense problem, so they stay a code change.

Server: `guards.js` stops allowing only `authors` and allows exactly the registry's keys: the new text must equal the old text everywhere outside the changed keys' value spans (the text-level merge, same as authors, so the hand-formatted file keeps every other byte), the parsed JSON must equal the old one outside those keys, and each value must pass its validator. New route `GET /v1/site/settings` (values at the head) and `PUT /v1/site/settings/:group` (one group, one commit, `409 live_changed` when the key changed on the site since the form was opened, like posts). Audit `site.settings` with the group and the key NAMES, never values that are private.
App: a "Site" screen (owner and admin) with the four groups as cards, "N changes" and a preview where cheap, then the build card. A conflict (someone changed the file on GitHub) uses the same "Use my version / Start again" choice as a post.
Risk kept in view: a bad value can fail the CI build (the site then keeps the previous version and the app shows "failed", never a broken live site); the worker runs the build's own validators first so this should not happen.

### Phase C, comments and notifications
- Engage Worker (`worker/`): add `GET /v1/admin/comments/feed?since=<id>` (new comments of any status: id, post slug and title, status and reasons, a short excerpt, `is_question`, `has_team_reply`, `needs_reply`) and keep approve, spam, delete and reply. The CMS Worker already holds `ENGAGE_ADMIN_TOKEN` (key vault).
- CMS Worker: owner and admin routes that proxy the feed and the four actions, each audited (`comment.approved`, `.spam`, `.deleted`, `.replied`); replies go out as the team (Team badge) using the person's display name in the audit; the token never reaches the app. Publishers see nothing.
- App: a **Comments** screen (Waiting for approval, Questions to answer, All), approve, spam, delete, reply in place; a **bell and tray badge** with the unread count; the main process polls every 60 s while the app runs and shows an OS notification for a new comment ("New comment on <post>", never the commenter's name or text in the OS toast: a toast can be read by anyone at the screen), click opens the comment. A cursor is kept per person so nothing is shown twice. "Needs reply" = a question with no team reply (the site's own `qa-sync` rule).
- Honest limit: with the app closed there is no notification except the existing email for held comments; Phase C2 (a Durable Object that pushes) is optional.

### Phase D, pictures and videos made by the app
- One module (`media.ts` in main or renderer, decided by the measurement below) that every upload goes through: posts' covers and inline pictures (today), author photo (today), **hero and page pictures** (new), **videos** (new).
- Pictures: WebP, longest side by kind (cover 1400, hero 1920, inline 1400, author 512), quality chosen by stepping until the budget (cover 250 KB, hero 250 KB, author 120 KB) and never below a floor; checked on real files with SSIM against the source (the compress tool for the papers already uses SSIM >= 0.985 as its gate; use the same gate).
- Videos: MP4 H.264 + WebM VP9, 720p by default (480p option), no sound unless asked, `+faststart`, poster frame as WebP, size budget 8 MB per file (the repo is on free hosting); a video over the budget is refused with the size it would need, not silently degraded.
- Guard: `assets/img/heroes/<slug>.webp`, `assets/img/pages/<slug>.webp`, `assets/video/<slug>.{mp4,webm,vtt}` added to the allowed paths, each with its own size ceiling checked by the Worker (not only the app).
- Hero section pictures: `pageHeroes` and the category and label photos are `site.config.json` / `content/categories.json` values: Phase D adds `categories.json` to the registry with the same rules as B (picture path must exist and be a WebP from the app).

### Phase E, page texts and pictures
- Pages are `content/pages/<slug>.html` with `{{...}}` template tokens, `kind:` front matter and policy wording the site's tests pin. Editing them in the app is a Markdown-like editor over the body only (never the tokens, never `kind`), with the same preview as posts. Legal pages (Privacy, Cookie, Terms, Comment policy, AI use) change what the site promises visitors and AdSense reads them: **owner only, with a reason, and a diff view before publishing**. About, Contact, Advertise, Editorial and Fact-checking: owner and admin. The build's page tests run in CI; a page that breaks them fails the build and the site stays on the previous version.
- Needs its own review of the template tokens (`{{#newsletter}}` blocks etc.) so the editor cannot remove a block the code depends on.

## 3. Order and why

B first (it is the framework every later phase uses and the owner's most direct ask), then C (the most daily value: comments need answers), then D (the pipeline both C-free posts and E need), then E. Each phase ships alone.

## 4. Decisions only the owner can make (none blocks B or C)

1. **Pictures:** keep canvas WebP (no new dependency) or add `sharp` (a native module shipped for Windows and Linux) for smaller files at the same quality. I will measure both on your own pictures and show numbers first.
2. **Video:** add an ffmpeg binary to the installer. A GPL x264 build is the best quality per byte; an LGPL-only build has no x264, so MP4 uses a weaker encoder and WebM VP9 does the work. Which licence position do you accept? (A lawyer's word beats mine.)
3. **Legal pages:** editable in the app by the owner only (recommended), or left as code?
4. **Notifications with the app closed:** email only (today) or a push service (Phase C2, an extra Cloudflare object)?

## 5. What is NOT verified and cannot be from here

Everything above that talks to GitHub, D1, R2 or Cloudflare is tested against the fakes in `cms-worker/test` and `cms-worker/dev.mjs` only; the Worker with migration 0021 and the new routes is not deployed (the deployed Worker is older); OS notifications were not tried on Windows or macOS; the Linux notification daemon's action support varies by desktop; ffmpeg was not run inside a packaged installer.
