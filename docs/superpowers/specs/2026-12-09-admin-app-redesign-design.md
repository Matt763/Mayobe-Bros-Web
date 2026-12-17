# Admin app redesign after the old admin panel (design, 2026-12-09)

Extends `2026-12-08-admin-cms-app-design.md` (the main spec; its rules on roles, honesty, security and
the site still bind). Research behind this document, all read-only:
`.superpowers/research/2026-12-09-old-panel/look-report.md` (how the old panel looked, 63 screens captured
with fake data, tokens with file:line), `feature-report.md` (40 screens, 103 features mapped to the new app),
`cms-patterns-report.md` (sourced patterns from Ghost, WordPress, Blogger, Sanity, Payload, Strapi,
Contentful, Linear, Vercel). Screenshots: `~/.cache/mayobe-admin-shots/old-panel/`.

## 1. Intent

Owner (2026-12-09): "this was my previous project, learn how the Admin CMS looked and make sure the app
adapts it, also other features in the admin CMS and how they appear and function; redesign it well."
The owner liked the old panel (`MY WEBSITE PROJECTS/Main.Mayobe.Bros`): its role colours, its calm glass
dashboard, its rich editor. The new desktop app works but looks plain. The redesign makes the new app feel
like the owner's panel, done properly, while keeping everything the new app does better (server-enforced
roles, real numbers, the site's own preview and checks, safe publishing).

## 2. Owner's decisions (AskUserQuestion, 2026-12-09)

1. **Look: the old role themes.** Gold on near-black / cream for the owner (CEO), blue for admins,
   graphite for publishers; light and dark; colour-pool ("mesh") backgrounds; glass cards; stat cards with
   a coloured top line and a tinted icon tile. Applied to every screen (the old panel themed only its frame)
   and readable (the old dark nav text failed contrast).
2. **Editor: the old editor's layout on Markdown.** Cover picture and big title on the page, a words /
   reading strip, a full formatting toolbar, a right panel of cards (Publishing, Organization, Featured
   image), Hide panel and Preview buttons. The text stays the site's Markdown so videos, PDFs and table
   carousels can never break. Not a visual (Word-like) editor.
3. **Extras: all four groups**, rebuilt with real data only: (a) old-style dashboard + badges for waiting
   work + a calendar of scheduled posts with exam-season dates; (b) a site-wide quality report + an AdSense
   readiness checklist computed from real facts; (c) bulk actions, keyboard shortcuts, Ctrl+K; (d) indexing
   monitor (Search Console) + "Tell Bing and Yandex" (IndexNow), share pack with tracked links, a helper that
   suggests links to related posts.
4. **Left out:** AI writing, rewriting, humanizer, AI pictures, topic discovery; payments; reader
   accounts; jobs board; reviews; social auto-posting (feature-report.md section 4 has each risk).

## 3. Goals, non-goals, anti-goals

**Goals**
- Anyone who used the old panel recognises the new app within a second: role colour, logo, "CMS" word,
  role badge, sidebar sections, dashboard cards, editor layout.
- One component system for every screen: the same buttons, inputs, cards, tables, chips, dialogs, toasts
  in every role theme, light and dark.
- Every text and control meets WCAG 2.2 AA in all six theme variants (3 roles x light/dark), checked by a
  test, not by eye.
- Nothing the new app does today gets worse: every existing unit and e2e test stays green (selectors may
  change with the markup; behaviour may not).

**Non-goals**
- Porting the old React code. The stack is different (Svelte 5) and the old code carries the faults listed
  in the main spec section 13. Only the look and the ideas come over.
- The features in section 2 item 4.
- Screens of later phases (Pages, Categories, Comments, Stats, Ads, Settings, Newsletter) are not built
  here; they are built later directly in the new look.

**Anti-goals**
- A number on screen without its source, or an estimate shown as a fact ("Estimated Ad Revenue", "Writing
  Score 80", invented sparklines: all gone).
- A menu item or card for something that does not exist yet ("Coming soon" pages, empty AI "ready" states).
- Colour as the only signal of a state (status chips carry a word and an icon).
- Motion that moves layout (`height`, `top`) or runs forever (the old pulsing strip pulses once, then rests).

## 4. Approaches (the owner handed over the how; my call)

| Approach | Trade-off | Verdict |
| --- | --- | --- |
| **A. Token layer + role themes + shared Svelte components, restyle every screen in place** | One CSS variable set per role x mode; components (`Button`, `Card`, `StatCard`, `Chip`, `DataTable`, `Field`, `Dialog`, `Toast`, `Sidebar`) read only variables; screens move onto them. No new runtime dependency. | **Chosen.** Keeps all behaviour and tests; themes become a data problem with a contrast test. |
| B. Adopt a UI kit (shadcn-svelte, Skeleton) | Faster widgets, but a second design system to fight for the role themes, new dependencies to vet and ship. | No. |
| C. Port the old React panel | Fastest likeness, but React in a Svelte app, the old faults, and stock-Tailwind inner pages. | No. |

Icons: Lucide (ISC), the old panel's set, as inline SVG Svelte components (only the icons used; the site
already uses Lucide paths). Font: the app keeps the system UI stack (the old panel used it too).

## 5. Design

### 5.1 Theme system
- `admin-app/src/renderer/theme/tokens.ts`: one object per role (`owner`, `admin`, `publisher`) x mode
  (`light`, `dark`) holding: page, mesh pools, surface (glass), surface-strong, border, text, text-muted,
  accent, accent-text (text on accent), accent-soft (tint), nav text / hover / active, role badge, avatar
  gradient, focus ring. Starting values are the old panel's (`look-report.md` "Role themes", "Shared
  surfaces", "Dashboard tokens"): CEO accent `#d4af37`, gradient `#d4af37 > #f5e070 > #c9a000`, page dark
  `#000205` / light `#fdfbef`; admin `#3b82f6`, `#000308` / `#edf0f8`; publisher `#94a3b8`, `#030308` /
  `#eeeef4`. Values that fail contrast are adjusted (nav text first) and the change is noted beside the value.
- Status colours are the same in every role: success green, warning amber, danger red, info blue, each with
  a light and dark value that passes on the theme's surfaces. The role accent is never used for a status.
- The primary action (Save, Publish, Invite...) uses the role accent: gold with near-black text for the
  owner, blue with white text for admins, graphite (`#475569`-ish, adjusted) with white for publishers.
  Danger actions are always red. One primary button per view.
- Applied as CSS custom properties on `<html data-role data-mode>`; `theme.css` keeps only variables.
  The role comes from the server's `me.role` (never chosen in the app). Light / Dark / System is the user's
  choice, saved locally (key `mb-admin-theme`), System by default. Before sign-in (sign-in, unlock, setup's
  first screens) the app uses a neutral "brand" theme: Mayobe navy `#070d2b`, gold `#f1d9a2`, green
  `#3f9b4d`.
- Glass: translucent surface + `backdrop-filter: blur()` over the mesh. A `lite` mode (no blur, solid
  surface) is used when `prefers-reduced-transparency` is set or frames are slow (same idea as the site's
  modal).
- **Contrast test** (`test/theme.test.ts`): for all six variants and the brand theme, every text token on
  every surface it is used on >= 4.5:1 (>= 3:1 for large text, icons and borders of inputs and focus rings).
  Glass surfaces are tested at their worst case over the brightest mesh pool.

### 5.2 Shell
- **Top bar** (56 px): menu button (toggles the sidebar), Mayobe logo, "CMS" word in the role colour, role
  badge (owner: the gold "CEO" pill; never clipped: the old one overflowed off-screen), a search button that
  opens Ctrl+K, the connection state (a small "Live" dot when the CMS server answers; "Offline" banner
  otherwise), the alerts bell (5.5).
- **Sidebar**: persistent on windows 1100 px wide and more, 256 px, collapsible to a 64 px icon rail (every
  icon keeps a tooltip and an accessible name; choice remembered locally); below 1100 px it becomes the old
  slide-in drawer over a scrim. Sections as the old panel, with only screens that exist:
  - Main: Dashboard
  - Content: Posts (later Pages, Comments)
  - Organization: (later Categories, Labels, Media)
  - Insight: Quality, AdSense readiness, Calendar (later Stats, Indexing)
  - Configuration: Team, Activity (owner only, as the main spec's roles say; later Ads, Newsletter,
    Settings for owner and admin)
  - Account: Account & Security, Author profile
  Section labels 11 px uppercase with a hairline (the old 9 px was too small). The active item has the old
  3 px accent bar. Badges are red count pills (5.5). Owner only: the "FULL ACCESS" strip under the logo
  (pulses once on sign-in). Footer card: avatar (photo or initial on the role gradient), name, role chip,
  Light / Dark / System, "Visit site" (opens mayobebros.com through the existing allow-list), Sign out.
  A publisher never sees Configuration; a screen a role can never use is hidden, an action blocked for now
  says why next to it.
- **Page header** on every screen: optional eyebrow (11 px uppercase, accent tick, e.g. "CEO DASHBOARD"),
  H1 24-28 px, one-line muted subtitle, primary action on the right. Content column max 1200 px.
- **Window**: size, position and the sidebar state are remembered (main process, `userData`).
- Motion: page content rises 14 px with 50 ms stagger on cards (as the old panel), 200-450 ms, transform and
  opacity only, all off under `prefers-reduced-motion`.

### 5.3 Dashboard (new, replaces "Posts" as the first screen)
Layout of the old dashboard, data only from sources that exist, each card naming its source in its tooltip:
1. Eyebrow + "Welcome back, <first name>" + subtitle; "Live" dot.
2. **Needs you** (shown only when non-empty): last publish failed (status route, now); drafts waiting for
   review and changes requested (when Phase 2 lands); comments held (when Phase 3 connects the comments
   Worker). Each is a row with a button to the place that fixes it.
3. **Stat cards** (old style, coloured top line, icon tile, 22 px tabular number): Published posts (post
   index), Drafts (mine, or all for owner/admin; CMS database), Scheduled (Phase 2), Pages (later), Quality
   warnings across the site (5.7), last publish (status + time). Readers / views appear only when Phase 4
   Stats exist, labelled with their source. No revenue card until AdSense reports real earnings (main spec).
4. **Quick actions**: New post, Posts, Calendar, Quality report (only screens that exist).
5. **Recent posts** (newest first, status chip, date) and **Recent activity** (owner: everyone's, from the
   activity log; others: their own recent drafts and publishes from the posts data, not the
   activity log, which stays owner-only).
6. **This month** mini calendar (5.6).

### 5.4 Posts list
Old look, new behaviour: filter pills (All, Published, Drafts, Featured, Mine; In review and Scheduled with
Phase 2), search, category and label selects, newest first. Table: checkbox (owner/admin), cover thumbnail +
title + slug, status chip (Draft, In review, Scheduled, Published, Changed, Failed: word + icon + colour),
category / label, author, date, row actions (Edit, View live, More: Unpublish, Delete). Density
Comfortable / Compact (remembered). **Bulk bar** on selection (5.8). Results and past-papers rows stay
read-only with a lock icon and the reason.

### 5.5 Alerts
Bell in the top bar and red count badges on sidebar items, only for work that waits for this person:
failed publish (now), review requests and changes requested (Phase 2), held comments (Phase 3, owner/admin),
scheduled posts due today (Phase 2). Counts come from one `GET /v1/alerts` route (server computes per user
from what exists). Never a count of things that need nothing (the old "new posts since last visit").

### 5.6 Calendar
Month view: published posts by date (post index), drafts with a target date and scheduled posts (Phase 2),
and the exam-season markers from `docs/growth-plan.md` (CSEE results late January, HESLB June to August,
TCU July to October, PSLE November; stored in a small JSON the owner can edit later in Settings; each
marker says "approximate, check the official date"). Read-only now; drag to reschedule after Phase 2.

### 5.7 Quality report and AdSense readiness (Insight)
- **Quality report**: every post on `main` and every open draft, run through the same validator and lint
  the build uses, as a sortable table (post, errors, warnings by kind, words, last changed) with a link to
  open the post. The CMS server computes it in small pages (at most about 40 posts per request, inside the
  Workers free plan's subrequest limit), caching each result in D1 by the post's git blob id, so later runs
  only check changed posts. Not public (no file on the site).
- **AdSense readiness**: a checklist where every line is computed from real files, never assumed:
  `showEmptyTopics` false; `adsense.autoAds` false until approval; each policy page exists and is linked in
  the footer; no post with build errors; warning count; every post has its own cover, literal alt text and a
  credit; every author has a bio and a real photo or the silhouette; no placeholder text published;
  `ads.txt` present; indexable post count and thin label/tag pages. Lines that need Search Console show
  "Needs Search Console (Stats phase)" instead of a guess. Each line links to the fix.
- The editor's stats strip shows "N of M checks passed" from the same checks (no invented "writing score").

### 5.8 Speed tools
- **Ctrl+K palette**: go to any screen the role has, New post, find a post by title (post index + drafts),
  theme switch, Visit site, Sign out. Keyboard-first, `role=dialog` + combobox pattern.
- **Shortcuts**: Ctrl+S save now, Ctrl+Enter open Publish (or Send for review), Ctrl+Shift+P preview,
  Ctrl+\ hide panel, F11 focus mode (sidebar and panel hidden), `?` lists them. Shown in tooltips and in the
  toolbar's hint line (as the old editor did).
- **Bulk actions** (owner/admin): unpublish, delete, change category or label, add/remove a tag, set/clear
  featured. Each bulk action is ONE commit through the same server guards as a single publish (allow-list,
  head check, never generated files), via a new server route, refused as a whole if any item fails a check;
  the result lists each post. Bulk publish only for drafts whose checks all pass. Confirmation names the
  count and the action; delete needs the count typed.

### 5.9 Editor (old layout, Markdown underneath)
- **Top bar**: back arrow, "New post" / "Edit post", words and reading time under the title; buttons Hide
  panel, Preview, Save draft, Publish (or Update / Re-publish for a live post; publishers: Send for review,
  disabled with its reason until Phase 2).
- **Stats strip**: words, sentences, paragraphs, reading time, reading level (from the build's lint),
  "N of M checks passed" (click opens the Checks card), save status.
- **Canvas**: cover picture block on top (click or drop opens the picture picker; shows the 1200 x 630 crop
  on hover), the big title field (counter 0/70), the address line (slug, editable until first publish), then
  the formatting toolbar (two rows on wide windows, one scrolling row on narrow): undo, redo, block format
  (Paragraph, Heading 2, Heading 3), bold, italic, strikethrough, bulleted list, numbered list, quote, link,
  internal link helper (5.10), picture, video, YouTube, PDF, table, table carousel, code, divider, find and
  replace, focus mode; the shortcut hint line at its end. Each button writes the site's Markdown syntax; no
  button offers something the site cannot render (no font size, colour or alignment). Below: the Markdown
  text (CodeMirror, as now), generous line length, the site's body font size.
- **Preview**: a toggle between "Side by side" (the current split, preview on the right) and "Drawer" (the
  old preview drawer over the blurred editor), each with Desktop / Phone and Light / Dark. Same sandboxed
  `srcdoc` preview, same CSP, same scroll keeping.
- **Right panel** (collapsible, 320 px), cards in this order: Publishing (status chip, featured, date,
  updated, author), Organization (category, label, section, tags), Featured image (cover, alt, credit,
  source, focus), More pictures (hero, email), Excerpt and search (excerpt counter, meta title,
  meta description), Checks (errors and warnings, each jumping to its field or line), Share pack (5.10),
  Aliases. All current fields and behaviour (autosave, conflicts, restore notice) unchanged.

### 5.10 Search and sharing
- **Share pack** (editor card and posts row action): copy-ready WhatsApp and Facebook text (title, excerpt
  first 90 characters, link with `utm_source=whatsapp|facebook&utm_medium=social&utm_campaign=<slug>`, the
  growth plan's tags) and the link-preview picture the build drew. Copy only; nothing is posted.
- **Internal links helper**: published posts that share tags, label or category with the draft (post index),
  insert a link at the cursor; a warning for any internal link in the text that does not resolve.
- **Tell Bing and Yandex** (owner only): after a publish reaches Live, a button sends the changed addresses
  to IndexNow through the CMS server (the `scripts/indexnow.mjs` logic, key from the site), logged in the
  activity log. Never automatic.
- **Indexing monitor**: Search Console URL Inspection on demand and Sitemaps submitted/indexed counts,
  built with Phase 4 (it needs the same Google sign-in as Stats). Until then it is not in the menu.

### 5.11 Other screens in the new look
Sign-in, unlock, setup and code steps (brand theme, the old login's centred card), Team (the old Team
Management: role hierarchy cards in gold / blue / graphite above the people table), Activity (the old Live
Activity look: filter pills, a timeline with role-coloured icons; no "Live" claim, it refreshes on open and
with a button), Account & Security and Author profile as two screens (as the old panel), the confirm dialog,
toasts (top right, the old style, also announced in a live region).

## 6. Where each piece lands

| Piece | When | Data it needs |
| --- | --- | --- |
| Themes, shell, components, restyle of every built screen, editor layout, dashboard (cards with data that exists), Ctrl+K, shortcuts, share pack, internal links helper, calendar (published posts + exam markers), failed-publish alert, Tell Bing | **Now: Plan 1b**, after Task 18, before Task 19 (owner's first real run) | Existing routes, post index, activity log; new `GET /v1/alerts` |
| Quality report, AdSense readiness, dashboard quality card | **Now: Plan 1b** | New server routes over GitHub + D1 cache |
| Bulk actions | **Now: Plan 1b** (owner/admin) | New server route, one commit |
| Review and scheduled badges, scheduled posts in the calendar, drag to reschedule | Phase 2 | Review queue, scheduling |
| Held-comments badge | Phase 3 | Comments Worker connection |
| Readers / views cards, Indexing monitor | Phase 4 | Stats, Search Console |

## 7. Checks
- Unit: the contrast test (5.1), palette commands, shortcut map, share-pack text, internal-link matching,
  readiness rules (each with a fixture that passes and one that fails), bulk commit guard (all or nothing).
- e2e: every existing spec stays green; new screenshot pass of every screen for owner, admin and publisher,
  light and dark, at 1440 x 900, 1280 x 800 and 1000 x 700 (drawer mode), looked at by the builder and
  the reviewer; Ctrl+K and shortcuts by keyboard only; the sidebar rail and drawer.
- Review: `web-design-guidelines` checklist on the built screens; findings fixed.

## 7a. Calls made after the builder check (2026-12-09)
1. Team and Activity stay owner-only (main spec roles); admins and publishers never see them.
2. Insight: publishers see Quality (published posts + their own drafts only) and Calendar (published posts +
   their own drafts); AdSense readiness is owner and admin. No route returns another person's draft title to a
   publisher.
3. The quality report runs in the app, with the same `checkPost` / `lintPost` the editor already uses, over post
   texts fetched through the CMS server (paged raw Markdown of posts on `main`), cached in the app by blob id.
   No validator bundled into the Worker.
4. Exam-season markers ship inside the app as a small JSON file now; moving them to Settings is Phase 3's job.
5. "Tell Bing and Yandex" is the owner's own button press (that is the owner's word for each send); the IndexNow
   key is a Worker secret the owner sets (added to the main spec's owner steps). Hidden until the secret exists.
6. The work is split: **Plan 1b** = themes, shell, components, every screen restyled, editor layout, dashboard
   with data that exists, Ctrl+K, shortcuts, share pack, links helper, calendar, quality report and AdSense
   readiness (both computed in the app), failed-publish alert; before Task 19. **Plan 1c** = server extras (bulk
   actions, a `GET /v1/alerts` route, Tell Bing), after the owner's first real run. Section 6's table follows this.
7. Bulk delete removes the same pictures single delete removes (names starting with the post's slug), never a
   picture any post outside the selection uses; the guard refuses the whole action otherwise.

## 8. Left to the builder
Exact adjusted token values (within the contrast test), icon choices per item (from the old panel's map in
`feature-report.md` section 1), spacing scale (4 px base), component APIs, how the quality report pages its
work, the alerts route's shape, the calendar's exact exam dates text (from `docs/growth-plan.md`).
