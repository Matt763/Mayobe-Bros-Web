# Admin app redesign (Plan 1b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the desktop admin app the owner's old panel look (role themes, shell, dashboard, editor layout) and the
client-side extras (Ctrl+K, shortcuts, calendar, quality report, AdSense readiness, share pack, links helper,
failed-publish alert), keeping every existing behaviour and test.

**Architecture:** A token layer (one object per role x mode) is written to CSS custom properties on `<html>`; a small
set of Svelte components reads only those variables; every screen is moved onto them. New screens (Dashboard,
Calendar, Quality, Readiness, Author profile) compute from routes that exist, plus one read-only server route for
readiness facts. No new runtime dependency.

**Tech Stack:** Electron 45, Svelte 5 (runes), TypeScript, Vite / electron-vite, Vitest (node env), Playwright e2e,
CodeMirror 6 (the `codemirror` package's basic setup, which includes search), Cloudflare Worker (plain ES modules).

**Spec:** `docs/superpowers/specs/2026-12-09-admin-app-redesign-design.md` (approved by the owner 2026-12-09; its
section 7a overrides earlier sections where they differ). Main spec: `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md`.
Old panel research (read for look, never copy code): `.superpowers/research/2026-12-09-old-panel/look-report.md`
(tokens with values), `feature-report.md` (old menu and icons, section 1), `cms-patterns-report.md`; screenshots
`~/.cache/mayobe-admin-shots/old-panel/` (`02-dashboard-*`, `03-posts-*`, `05-posts-edit-*`, `15-publishers-*`,
`19-live-activity-*`, `43-sidebar-open-*`, `sheet-*.png`).

## Global Constraints

- Every Global Constraint of `docs/superpowers/plans/2026-12-08-admin-cms-phase1-server-and-app.md` still binds
  (roles, Electron window options and renderer CSP, wording rules, Worker limits, never deploy/push).
- Roles: Team and Activity owner only. AdSense readiness owner and admin. Publishers see only published posts and
  their own drafts anywhere in the app; no route or screen shows them another person's draft title.
- Role themes, starting values from the old panel (adjust only to pass contrast, note each change beside the value):
  owner accent `#d4af37`, gradient `#d4af37 > #f5e070 > #c9a000`, page dark `#000205` / light `#fdfbef`;
  admin accent `#3b82f6`, page `#000308` / `#edf0f8`; publisher accent `#94a3b8`, page `#030308` / `#eeeef4`.
  Brand theme before sign-in: navy `#070d2b`, gold `#f1d9a2`, green `#3f9b4d`.
- Contrast: text >= 4.5:1, large text (>= 24 px or >= 18.66 px bold), icons, input borders and focus rings >= 3:1, in
  all six role x mode variants and the brand theme; glass surfaces measured over the brightest mesh pool.
- Status colours (success, warning, danger, info) are the same in every role and never the role accent; every status
  chip has a word and an icon.
- One primary button per view, in the role accent (owner: gold with near-black text). Danger is always red.
- Motion: `transform` and `opacity` only, 200-450 ms, cards stagger 50 ms, all off under `prefers-reduced-motion`;
  nothing loops forever.
- Theme choice Light / Dark / System saved in `localStorage` key `mb-admin-theme` (default System); sidebar state key
  `mb-admin-sidebar` (`open` | `rail`); list density key `mb-admin-density`. Window bounds saved by main in
  `userData/window.json`.
- Sidebar persistent at window width >= 1100 px (256 px, rail 64 px); below 1100 px a slide-in drawer over a scrim.
- Icons: Lucide (ISC), inline SVG, only the icons used, held in `src/renderer/ui/icons.ts`. `lucide-static` may be
  added as a pinned devDependency to copy the paths from; nothing from it is imported at runtime.
- No number on screen without its source (tooltip names it); no "Coming soon" screens; no revenue, views or
  "writing score" cards.
- Wording: short, no "Sorry", "Please", "!" or internals (the site's `scripts/tests/messages.test.mjs` rules).
- e2e: every existing spec stays green after every task (selectors may change with markup; behaviour may not). Full
  run: `cd admin-app && npx playwright test` (about 14 minutes, workers 1).

## Review Focus

1. A long name, title or email (60-character name, 200-character title, Swahili, emoji) in the sidebar footer, top
   bar, tables, palette and dashboard: wraps or truncates with a tooltip, never overflows. Tests in Tasks 2 and 3.
2. The theme changing while a dialog or the palette is open, and System following the OS switch live: no stale
   colours, focus stays where it was. Test in Task 1.
3. A publisher using Ctrl+K, the calendar, the quality report and the dashboard: never a Team/Activity/Readiness
   entry and never another person's draft. Tests in Tasks 5, 6 and 7.
4. The quality report or readiness run while the CMS server is unreachable or a post fails to load: rows that
   failed say so with a retry, the rest still show; nothing claims "all passed". Test in Task 7.
5. A window narrower than 1100 px (drawer mode) with the keyboard only: the drawer traps focus, Esc closes it and
   returns focus to the menu button. Test in Task 2.

---

## File map

- `src/renderer/theme/tokens.ts`: token objects (`ROLE_THEMES`, `BRAND`), types.
- `src/renderer/theme/contrast.ts`: colour maths (parse, composite, ratio).
- `src/renderer/theme/apply.ts`: writes tokens to `<html>`, mode preference store.
- `src/renderer/theme.css`: base rules only, reading variables (replaces the hard-coded palette).
- `src/renderer/ui/`: `Icon.svelte`, `icons.ts`, `Button.svelte`, `Card.svelte`, `StatCard.svelte`, `Chip.svelte`,
  `PageHeader.svelte`, `Toast.svelte` + `toast.ts`, `Dialog.svelte`.
- `src/renderer/shell/`: `TopBar.svelte`, `Sidebar.svelte`, `nav.ts` (menu model).
- `src/renderer/screens/`: new `Dashboard.svelte`, `Calendar.svelte`, `Quality.svelte`, `Readiness.svelte`,
  `Profile.svelte` (Author profile split from Account); existing screens restyled.
- `src/renderer/lib/`: new `palette.ts`, `shortcuts.ts`, `calendar.ts`, `quality.ts`, `readiness.ts`, `share.ts`,
  `links.ts`, `lastPublish.ts`; `src/renderer/data/exam-dates.json`.
- `src/main/window.ts` (+ `windowState.ts`): remembered bounds.
- Server: `cms-worker/src/readiness.js`, route in `cms-worker/src/index.js`, test `scripts/tests/cms-readiness.test.mjs`.

---

### Task 1: Theme system and contrast test

**Files:**
- Create: `src/renderer/theme/tokens.ts`, `src/renderer/theme/contrast.ts`, `src/renderer/theme/apply.ts`
- Modify: `src/renderer/theme.css`, `src/renderer/main.ts`, `src/renderer/App.svelte`, `src/renderer/lib/stores.ts`
- Test: `test/theme.test.ts`

**Interfaces:**
- Produces:
  - `type Role = 'owner' | 'admin' | 'publisher'`, `type Mode = 'light' | 'dark'`, `type Pref = 'light' | 'dark' | 'system'`
  - `interface Theme { page; mesh: [string, string, string]; surface; surfaceStrong; border; text; textMuted; accent; accentText; accentSoft; navText; navHover; navActive; navActiveBg; badge; avatar; focus; ok; warn; danger; info; okBg; warnBg; dangerBg; infoBg }` (all CSS colour strings; `surface` may be rgba)
  - `ROLE_THEMES: Record<Role, Record<Mode, Theme>>`, `BRAND: Record<Mode, Theme>`
  - `USAGE: { fg: keyof Theme; bg: keyof Theme; min: 4.5 | 3 }[]` (every text/icon token on every surface it is used on)
  - `contrast.ts`: `parse(c: string): [r, g, b, a]`, `over(top: string, under: string): string` (alpha composite), `ratio(fg: string, bg: string): number`
  - `apply.ts`: `applyTheme(role: Role | null, mode: Mode): void` (sets `data-role`, `data-mode` and `--t-<token>` on `document.documentElement`; `null` = BRAND), `themePref` (writable `Pref`, persisted at `mb-admin-theme`), `effectiveMode(pref: Pref, systemDark: boolean): Mode`

- [ ] **Step 1: Write the failing tests** in `test/theme.test.ts`:
  - `ratio('#000000', '#ffffff')` is 21 (to 2 decimals); `over('rgba(255,255,255,0.5)', '#000000')` is `#808080` (±1 per channel).
  - For every role and mode, and BRAND, every `USAGE` pair passes its `min`, where `bg` is composited `over` the theme's brightest mesh pool `over` `page` (worst case). Failure message names role, mode, fg, bg and the ratio.
  - `ROLE_THEMES.owner.dark.accent === '#d4af37'` and `ROLE_THEMES.admin.light.accent` is `#3b82f6` or a documented adjustment comment exists beside it.
  - `effectiveMode('system', true) === 'dark'`, `effectiveMode('light', true) === 'light'`.
- [ ] **Step 2: Run** `cd admin-app && npx vitest run test/theme.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the three modules. Start from `look-report.md` "Role themes", "Shared surfaces" and
  "Dashboard tokens"; raise nav text and muted text until the test passes. `theme.css` keeps only rules that read
  `var(--t-*)` (map the old names `--bg`, `--surface`, `--text`, `--text-2`, `--text-3`, `--line`, `--line-soft`,
  `--link`, `--btn-bg`, `--btn-text`, `--soft`, `--ok`, `--err` to the new tokens so untouched screens keep working),
  plus the mesh background (three radial gradients at 12%/18%, 88%/16%, 48%/92% on `body`), and a
  `@media (prefers-reduced-transparency: reduce)` rule that swaps glass for `surfaceStrong` with no blur.
  `App.svelte` calls `applyTheme($me?.role ?? null, mode)` reactively and listens to `matchMedia('(prefers-color-scheme: dark)')` changes.
- [ ] **Step 4: Run** `npx vitest run` (all unit) and `npm run typecheck`. Expected: all pass.
- [ ] **Step 5: e2e** `npx playwright test e2e/launch.spec.ts e2e/setup.spec.ts`. Expected: pass. Add to `launch.spec.ts`: switching the OS scheme (`page.emulateMedia({ colorScheme: 'dark' })`) with System chosen flips `data-mode` to `dark` without reload.
- [ ] **Step 6: Commit** `git add` the files above by name; message `Admin app: role themes from the old panel, contrast tested`.

### Task 2: Components and the shell

**Files:**
- Create: `src/renderer/ui/{Icon.svelte,icons.ts,Button.svelte,Card.svelte,StatCard.svelte,Chip.svelte,PageHeader.svelte,Toast.svelte,toast.ts,Dialog.svelte}`, `src/renderer/shell/{TopBar.svelte,Sidebar.svelte,nav.ts}`, `src/main/windowState.ts`
- Modify: `src/renderer/screens/Shell.svelte`, `src/renderer/screens/ConfirmDialog.svelte` (now wraps `Dialog`), `src/renderer/lib/stores.ts`, `src/main/window.ts`, `src/main/index.ts`
- Test: `test/nav.test.ts`, `test/windowState.test.ts`, `e2e/shell.spec.ts`

**Interfaces:**
- Consumes: Task 1 `Theme`, `applyTheme`, `themePref`.
- Produces:
  - `stores.ts`: `type Page = 'dashboard' | 'posts' | 'calendar' | 'quality' | 'readiness' | 'team' | 'activity' | 'account' | 'profile'`; `mayOpen(m, p)` = owner: all; admin: all but `team`, `activity`; publisher: all but `team`, `activity`, `readiness`. Default page after sign-in: `dashboard`.
  - `nav.ts`: `interface NavItem { id: Page; label: string; icon: IconName }`, `interface NavSection { label: string; items: NavItem[] }`, `navFor(m: Me): NavSection[]` (sections Main: Dashboard; Content: Posts; Insight: Quality, AdSense readiness, Calendar; Configuration: Team, Activity; Account: Account & Security, Author profile; empty sections dropped).
  - `badges` store: `writable<Partial<Record<Page, number>>>({})` (Task 6 fills it).
  - `toast.ts`: `toast(text: string, kind?: 'ok' | 'err' | 'info'): void` (top right, 5 s, also announced in a polite live region).
  - `Button.svelte` props `variant: 'primary' | 'secondary' | 'ghost' | 'danger'`, `size?: 'sm' | 'md'`, `icon?: IconName`; `Chip.svelte` props `kind: 'draft' | 'review' | 'scheduled' | 'live' | 'changed' | 'failed' | 'info'`, `text?: string` (word + icon + colour); `StatCard.svelte` props `label`, `value: string | number`, `icon: IconName`, `tone: 'blue' | 'green' | 'amber' | 'sky' | 'pink' | 'emerald'`, `source: string` (tooltip), `onclick?`; `PageHeader.svelte` props `title`, `subtitle?`, `eyebrow?`, snippet `actions`.
  - `windowState.ts`: `readBounds(file: string): Bounds | null`, `clampToDisplays(b: Bounds, displays: Rect[]): Bounds`, `writeBounds(file, b)`.

- [ ] **Step 1: Failing unit tests.** `test/nav.test.ts`: `navFor(publisher)` has no `team`, `activity`, `readiness` and no empty section; `navFor(owner)` order is exactly Dashboard, Posts, Quality, AdSense readiness, Calendar, Team, Activity, Account & Security, Author profile; `mayOpen(admin, 'team') === false`. `test/windowState.test.ts`: a saved window entirely off every display is moved onto the primary display; a missing or broken file gives `null`; width and height never below 960 x 640.
- [ ] **Step 2: Run** `npx vitest run test/nav.test.ts test/windowState.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** components and shell to the spec's 5.2: top bar 56 px (menu button, logo `assets/img/logo` from the site if bundled else the text "Mayobe Bros", "CMS" in accent, role badge: owner gold "CEO" pill, admin "ADMIN", publisher "PUBLISHER", never clipped; Search button opening Ctrl+K (Task 5 wires it; until then it is hidden); connection dot; bell slot), sidebar (sections with 11 px uppercase labels and hairline, 3 px active bar, red count badges from `badges`, owner "FULL ACCESS" strip that animates once on sign-in, footer card with avatar from photo or initial on the role gradient, name truncated with a `title`, role chip, Light/Dark/System segmented control, Visit site (existing `open-external` path), Sign out), rail mode (64 px, each item a tooltip + `aria-label`), drawer mode below 1100 px (scrim, focus trapped, Esc and scrim close, focus back to the menu button). `Account.svelte` content is split: profile part moves to `Profile.svelte` unchanged in behaviour. Main: save bounds on `close` and restore on create through `windowState.ts`.
- [ ] **Step 4: Run** unit, typecheck, build. Expected: pass.
- [ ] **Step 5: e2e** new `e2e/shell.spec.ts`: owner sees FULL ACCESS and the CEO badge; collapse to rail and reopen (state survives reload); at 1000 x 700 the drawer opens from the menu button, Tab stays inside, Esc closes and focus returns to the menu button; a 60-character name in the footer card does not widen the sidebar (bounding box width stays 256). Then the full suite. Expected: all pass (update selectors in existing specs that clicked old menu buttons; Posts is no longer the first screen: specs open it from the menu).
- [ ] **Step 6: Screenshots** of the shell for owner, admin, publisher in light and dark at 1440 x 900 into `~/.cache/mayobe-admin-shots/1b-2/`; look at each next to `old-panel/43-sidebar-open-*`.
- [ ] **Step 7: Commit** by name: `Admin app: old panel shell (top bar, role sidebar, rail, drawer, toasts)`.

### Task 3: Every existing screen in the new look

**Files:**
- Modify: `src/renderer/screens/{SignIn,Unlock,Setup,CodeStep,Posts,Team,Activity,Account,Profile}.svelte`, `src/renderer/screens/setup/*.svelte`, `src/renderer/components/{PublishDialog,BuildStatus,ConflictView,PicturePicker}.svelte`, `src/renderer/forms.css`, `src/renderer/lib/posts.ts`
- Test: `test/posts.test.ts`, `e2e/team.spec.ts`, `e2e/look.spec.ts` (new)

**Interfaces:**
- Consumes: Task 2 components.
- Produces: `posts.ts` `Show` gains nothing new; `ListFilter` adds `density: 'comfortable' | 'compact'` (persisted at `mb-admin-density`); `statusChip(row: PostRow): Chip['kind']` (`draft` -> draft, `live` -> live, `live+draft` -> changed).

- [ ] **Step 1: Failing tests.** `test/posts.test.ts`: `statusChip` maps the three statuses as above. `e2e/look.spec.ts`: on every screen of this task the computed `color` of `h1` and of body text against its card background passes 4.5:1 (read `getComputedStyle`, composite in the test with `contrast.ts` logic copied into the spec), for owner light and dark.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Restyle.** Sign-in, unlock, setup, code step: brand theme, the old login's centred glass card (`old-panel/01-login-*`). Posts: `PageHeader` (eyebrow "CONTENT", "Posts", New post primary), filter pills All / Published / Drafts / Mine, search, category and label selects, table: title + slug (no thumbnail: rows carry no picture), status `Chip`, category / label, author, date, actions (Edit, View live on live rows, More menu: Unpublish, Delete), density toggle; read-only rows keep the lock icon and reason. Team: role hierarchy cards (owner gold, admin blue, publisher graphite, from `old-panel/15-publishers-*`) above the people table. Activity: filter pills by kind, a timeline with role-coloured icon dots, Refresh button, no "Live" claim. PublishDialog, BuildStatus, ConflictView, PicturePicker, ConfirmDialog: `Dialog` + `Button`. In ConflictView show the Fields table only when at least one field differs (Task 18 minor M2).
- [ ] **Step 4: Run** unit, typecheck, the full e2e suite. Expected: all pass.
- [ ] **Step 5: Screenshots** of every screen in this task, owner/admin/publisher x light/dark at 1440 x 900 and 1000 x 700, into `~/.cache/mayobe-admin-shots/1b-3/`; look at each; fix anything clipped or unreadable before committing.
- [ ] **Step 6: Commit** by name: `Admin app: sign-in, posts, team, activity, account and dialogs in the new look`.

### Task 4: Editor in the old layout

**Files:**
- Modify: `src/renderer/screens/Editor.svelte`, `src/renderer/components/{FieldsForm,QualityPanel,Preview}.svelte`, `src/renderer/lib/toolbar.ts`
- Create: `src/renderer/components/editor/{EditorTop.svelte,StatsStrip.svelte,CoverBlock.svelte,Toolbar.svelte,SidePanel.svelte}`, `src/renderer/lib/textstats.ts`
- Test: `test/toolbar.test.ts`, `test/textstats.test.ts`, `e2e/editor.spec.ts`

**Interfaces:**
- Consumes: `runChecks` (`lib/checks.ts`), `toolEdit` / `TOOLS` (`lib/toolbar.ts`), Task 2 components.
- Produces:
  - `toolbar.ts` `ToolKind` adds `'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'code' | 'hr' | 'p'`; `toolEdit` for each: `bold` wraps the selection in `**`, `italic` in `*`, `strike` in `~~`, `code` in backticks (a multi-line selection gets a fenced block), `ul` / `ol` / `quote` prefix every selected line (`- `, `1. ` counting up, `> `) and toggle off when all lines already have it, `hr` inserts `\n\n---\n\n`, `p` removes a leading `#`s heading marker. No tool for font size, colour or alignment.
  - `textstats.ts`: `textStats(body: string): { words: number; sentences: number; paragraphs: number; minutes: number }` (words counted like the build's lint; minutes = ceil(words / 200), minimum 1).
  - `checksPassed(r: CheckResult): { passed: number; total: number }`.

- [ ] **Step 1: Failing tests.** `toolbar.test.ts`: `toolEdit('bold','a b',0,3)` gives `**a b**` with the selection inside; `ul` on two lines prefixes both, run again removes both; `ol` numbers `1.`, `2.`; `hr` on an empty doc gives `---` with blank lines; `p` turns `## Title` into `Title`. `textstats.test.ts`: `textStats('')` is all zero with minutes 1; a 400-word body is 2 minutes; `checksPassed` counts errors and warnings as failed checks against the build's total.
- [ ] **Step 2: Run** `npx vitest run test/toolbar.test.ts test/textstats.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the layout of spec 5.9: top bar (back, "New post" / "Edit post", words and reading time, Hide panel, Preview, Save draft, Publish / Update / Re-publish by status; publishers see Send for review disabled with the reason "Review comes in a later update."), stats strip, canvas (CoverBlock opening the existing PicturePicker, big title field with 0/70 counter, slug line editable until first publish), Toolbar (two rows from 1180 px, one scrolling row below; each button `aria-label` + tooltip with its shortcut; find and replace opens CodeMirror's search panel), CodeMirror text, SidePanel 320 px collapsible (Ctrl+\) with cards in this order: Publishing, Organization, Featured image, More pictures, Excerpt and search, Checks, Share pack (placeholder slot, filled in Task 8), Aliases. Preview: toggle "Side by side" / "Drawer", each with Desktop / Phone and Light / Dark; same sandbox (`allow-same-origin`, never `allow-scripts`), same CSP and scroll keeping. Every field, autosave, conflict and restore behaviour stays.
- [ ] **Step 4: Run** unit, typecheck, full e2e. Expected: all pass. Extend `e2e/editor.spec.ts`: keyboard only, bold a word with Ctrl+B and the toolbar; Hide panel then reopen keeps field values; the preview drawer opens and closes with Esc; the preview iframe `sandbox` attribute has no `allow-scripts`.
- [ ] **Step 5: Screenshots** editor new / edit, panel open and hidden, both preview modes, owner and publisher, light and dark, 1440 and 1000 wide, into `~/.cache/mayobe-admin-shots/1b-4/`; compare with `old-panel/04-posts-new-*`, `05-posts-edit-*`.
- [ ] **Step 6: Commit** by name: `Admin app: editor in the old panel layout on Markdown`.

### Task 5: Ctrl+K palette and keyboard shortcuts

**Files:**
- Create: `src/renderer/lib/palette.ts`, `src/renderer/lib/shortcuts.ts`, `src/renderer/ui/Palette.svelte`, `src/renderer/ui/ShortcutsHelp.svelte`
- Modify: `src/renderer/shell/TopBar.svelte`, `src/renderer/screens/Shell.svelte`, `src/renderer/screens/Editor.svelte`
- Test: `test/palette.test.ts`, `test/shortcuts.test.ts`, `e2e/palette.spec.ts`

**Interfaces:**
- Consumes: `navFor`, `mayOpen`, `PostRow` list (`posts.list`), drafts in the list.
- Produces:
  - `interface Command { id: string; label: string; group: 'Go to' | 'Posts' | 'Actions'; keywords?: string; run: () => void }`
  - `commandsFor(m: Me, rows: PostRow[], act: { open(p: Page): void; edit(row: PostRow): void; newPost(): void; setTheme(p: Pref): void; visitSite(): void; signOut(): void }): Command[]`
  - `rank(commands: Command[], query: string, limit = 8): Command[]` (prefix of a word beats inside a word; case and accents ignored)
  - `SHORTCUTS: readonly { keys: string; action: string; where: 'everywhere' | 'editor' }[]` with exactly: Ctrl+K open palette; Ctrl+S save now; Ctrl+Enter open Publish (or Send for review); Ctrl+Shift+P preview on/off; Ctrl+\ hide panel; F11 focus mode; ? list shortcuts.
  - `matchShortcut(e: KeyboardEvent-like, where): string | null` (ignores `?` while typing in a field).

- [ ] **Step 1: Failing tests.** `palette.test.ts`: for a publisher, no command opens `team`, `activity` or `readiness`; rows whose draft is not the publisher's own are not listed (filter on `author === me name` for drafts); `rank(cmds, 'pos')` puts "Posts" before "New post"; `rank` of `'élève'` finds a title "Eleve". `shortcuts.test.ts`: `?` inside an input gives `null`; Ctrl+K anywhere gives the palette action.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** `Palette.svelte` as a modal `role="dialog"` with a combobox (`aria-activedescendant`, Up/Down wrap, Enter runs, Esc closes and returns focus), groups as headings, empty state "No match.". Top bar Search button shows "Ctrl K". `?` opens `ShortcutsHelp` (a `Dialog` listing `SHORTCUTS`). Editor wires the editor shortcuts; F11 hides sidebar and side panel (Esc leaves).
- [ ] **Step 4: Run** unit, typecheck; e2e `e2e/palette.spec.ts`: owner Ctrl+K, type "team", Enter opens Team; a publisher's palette shows no Team; Ctrl+K, type a post title, Enter opens it in the editor. Then the full suite. Expected: pass.
- [ ] **Step 5: Commit** by name: `Admin app: Ctrl+K palette and keyboard shortcuts`.

### Task 6: Dashboard, failed-publish alert and calendar

**Files:**
- Create: `src/renderer/screens/Dashboard.svelte`, `src/renderer/screens/Calendar.svelte`, `src/renderer/lib/calendar.ts`, `src/renderer/lib/lastPublish.ts`, `src/renderer/data/exam-dates.json`, `src/renderer/ui/Bell.svelte`
- Modify: `src/renderer/components/BuildStatus.svelte`, `src/renderer/shell/TopBar.svelte`, `src/renderer/screens/Shell.svelte`
- Test: `test/calendar.test.ts`, `test/lastPublish.test.ts`, `e2e/dashboard.spec.ts`

**Interfaces:**
- Consumes: `posts.list` rows, `audit` (owner only), `status` route, `asStatus`, `badges` store.
- Produces:
  - `lastPublish.ts`: key `mb-admin-last-publish` per user id: `{ oid: string; title: string; slug: string; at: number }`; `rememberPublish(userId, v)`, `readLastPublish(userId)`, `clearLastPublish(userId)`. BuildStatus calls `rememberPublish` after a commit; a `live` status clears it.
  - `failedAlert(status: Status | null): { text: string; slug: string } | null` (only `failed`).
  - `calendar.ts`: `monthGrid(year: number, month0: number, weekStart: 1): { date: string; inMonth: boolean }[]` (6 x 7), `eventsFor(rows: PostRow[], me: Me, exam: ExamMarker[]): Map<string, CalEvent[]>` where `CalEvent = { kind: 'published' | 'draft' | 'exam'; title: string; slug?: string }`; drafts use `updatedAt` only for the person's own drafts (publishers) or all (owner/admin); `type ExamMarker = { name: string; from: string; to: string; note: string }` (MM-DD ranges, applied to any year).
  - `exam-dates.json`: CSEE results (late January), HESLB loan window (June to August), TCU applications (July to October), PSLE (November); each `note` is "Approximate. Check the official date." Take the ranges from `docs/growth-plan.md`.

- [ ] **Step 1: Failing tests.** `calendar.test.ts`: `monthGrid(2026, 1, 1)` (February 2026) has 42 cells starting Monday 26 January; an exam range `12-20` to `01-10` covers 31 December and 5 January; a publisher's `eventsFor` contains no draft of another author. `lastPublish.test.ts`: a `failed` status gives the alert with the title; `live` gives `null`; data of one user is not read for another.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the Dashboard of spec 5.3 (eyebrow "CEO DASHBOARD" / "ADMIN DASHBOARD" / "DASHBOARD", "Welcome back, <first name>", Needs you section only when non-empty (failed publish now), stat cards Published posts (rows `live`/`live+draft`, source "Posts on the site"), Drafts (source "CMS drafts"), Quality warnings (filled by Task 7; until then not shown), Last publish (status + time); quick actions New post, Posts, Calendar, Quality report; Recent posts (newest 6) and Recent activity (owner: audit route; others: own rows); a mini month calendar). Calendar screen: month grid with Previous / Today / Next, events as chips (published blue, draft amber, exam grey with the note in a tooltip), keyboard grid navigation (arrows move the day, Enter opens a post). Bell in the top bar shows the failed-publish alert; `badges.posts = 1` while it stands. Failed publish polls `status` once on dashboard open (not on a timer).
- [ ] **Step 4: Run** unit, typecheck; `e2e/dashboard.spec.ts`: after a publish whose fake run fails (use the dev-only FakeGitHub control in `cms-worker/dev.mjs`), the dashboard shows Needs you with the post title and the bell count is 1; after the next live publish both are gone; the publisher's dashboard has no Recent activity of others. Full suite. Expected: pass.
- [ ] **Step 5: Screenshots** dashboard and calendar, three roles, light and dark, into `~/.cache/mayobe-admin-shots/1b-6/`; compare with `old-panel/02-dashboard-*`.
- [ ] **Step 6: Commit** by name: `Admin app: dashboard, failed-publish alert and editorial calendar`.

### Task 7: Quality report and AdSense readiness

**Files:**
- Create: `src/renderer/lib/quality.ts`, `src/renderer/lib/readiness.ts`, `src/renderer/screens/Quality.svelte`, `src/renderer/screens/Readiness.svelte`, `cms-worker/src/readiness.js`
- Modify: `cms-worker/src/index.js` (route), `src/main/routes.ts` (`readiness.get`), `src/renderer/screens/Dashboard.svelte` (quality card), `src/renderer/components/editor/StatsStrip.svelte`
- Test: `test/quality.test.ts`, `test/readiness.test.ts`, `scripts/tests/cms-readiness.test.mjs`, `e2e/insight.spec.ts`

**Interfaces:**
- Consumes: `runChecks`, `checksPassed` (Task 4), `posts.list`, `posts.get` (returns `{ live: { data, body, blob }, draft, readOnly }`), `drafts.get`.
- Produces:
  - Server `GET /v1/readiness` (owner and admin; others 403 `forbidden`): `{ config: { showEmptyTopics: boolean; autoAds: boolean; adsApproved: boolean | null }, policyPages: { slug: string; exists: boolean; inFooter: boolean }[], adsTxt: boolean, authors: { name: string; bio: boolean; photo: boolean }[] }`, read from the catalog (`site.config.json`, `content/pages/` names, `ads.txt` presence) with no more than 6 subrequests. `policyPages` slugs: `privacy-policy`, `terms-of-service`, `cookie-policy`, `editorial-policy`, `comment-policy`, `fact-checking-policy`, `ai-use-terms`, `about`, `contact` (all exist in `content/pages/` today). Main route `readiness.get`: `r('GET', '/v1/readiness', P.none)`.
  - `quality.ts`: `interface QualityRow { slug: string; title: string; kind: 'live' | 'draft'; errors: number; warnings: number; byKind: Record<string, number>; words: number; updated: string | null; failed?: string }`; `runQuality(rows: PostRow[], me: Me, fetchOne: (row) => Promise<{ data; body; blob: string | null }>, cache: QualityCache, site: CheckSite, onRow: (r: QualityRow) => void): Promise<void>` (4 at a time; skips `readOnly` rows; publishers: live posts and own drafts only); `QualityCache` in `sessionStorage` key `mb-admin-quality` keyed by `slug + blob` (drafts by `id + rev`).
  - `readiness.ts`: `interface ReadyLine { id: string; text: string; state: 'pass' | 'fail' | 'unknown'; detail: string; fix?: Page | 'site' }`; `readinessLines(facts, quality: QualityRow[] | null): ReadyLine[]` with exactly these ids in order: `empty-topics` (pass when `showEmptyTopics` false), `ads-off` (pass when `autoAds` false), `policies` (every policy page exists and is in the footer), `no-errors` (no live post with errors; `unknown` until the quality report ran), `warnings` (pass at 0 warnings, else fail with the count), `covers` (every live post has its own cover, alt text and credit; from the quality run), `authors` (every author has a bio and a photo or the silhouette rule), `ads-txt`, `search-console` (always `unknown`, detail "Needs Search Console (Stats phase)").

- [ ] **Step 1: Failing tests.** `cms-readiness.test.mjs` (FakeGitHub): owner and admin get 200 with the shape above, a publisher gets 403, a config with `"showEmptyTopics": true` returns `true`. `quality.test.ts`: a fetch that throws for one post yields that row with `failed` and the other rows complete; a publisher's run never calls `fetchOne` for another author's draft; a second run with the same blob does not call `fetchOne` again. `readiness.test.ts`: `quality` null makes `no-errors` and `covers` `unknown`, never `pass`; `search-console` is always `unknown`; the ids come in the order listed.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-readiness.test.mjs` and `npx vitest run test/quality.test.ts test/readiness.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the route, the libs and the two screens. Quality: header with "Run report" (shows progress "12 of 64 posts"), sortable table (post, errors, warnings, top warning kinds, words, last changed), a failed row says "Could not load." with Retry, a row opens the post in the editor. Readiness: the checklist with pass / fail / unknown icons + words, detail line and a Fix link (screen or site page through `open-external`), a summary that never says "Ready" while any line is `fail` or `unknown`. Dashboard quality card shows the warning total with source "Quality report, <time>", only after a run. StatsStrip shows "N of M checks passed".
- [ ] **Step 4: Run** cms suite `node --no-warnings --test scripts/tests/cms-*.test.mjs`, unit, typecheck; `e2e/insight.spec.ts`: owner runs the report and sees rows; admin opens Readiness; publisher has no Readiness in the menu or palette and the report lists none of the owner's drafts; with the dev server's GitHub fake failing one file, that row shows Retry. Full e2e. Expected: pass.
- [ ] **Step 5: Commit** by name: `Admin app: site quality report and AdSense readiness from real facts`.

### Task 8: Share pack and internal links helper

**Files:**
- Create: `src/renderer/lib/share.ts`, `src/renderer/lib/links.ts`, `src/renderer/components/editor/{SharePack.svelte,LinksHelper.svelte}`
- Modify: `src/renderer/components/editor/SidePanel.svelte`, `src/renderer/components/editor/Toolbar.svelte`, `src/renderer/screens/Posts.svelte` (row action "Share pack" on live rows)
- Test: `test/share.test.ts`, `test/links.test.ts`, `e2e/editor.spec.ts`

**Interfaces:**
- Consumes: `postUrl` (`lib/publish.ts`), `SITE_ORIGIN`, `posts.list` rows, CodeMirror view for insertion.
- Produces:
  - `shareText(p: { title: string; excerpt: string; url: string; slug: string }, where: 'whatsapp' | 'facebook'): string` = title, a blank line, the excerpt cut at a word boundary to at most 90 characters (with "..." when cut), a blank line, the url with `?utm_source=<where>&utm_medium=social&utm_campaign=<slug>`.
  - `shareImage(slug: string): string` = `${SITE_ORIGIN}/assets/share/post-${slug}.jpg`.
  - `related(draft: { slug: string; category: string | null; label: string | null; title: string }, rows: PostRow[], limit = 8): PostRow[]` (live rows only, not itself; same label first, then same category, then shared title words of 4+ letters; ties newest first).
  - `brokenLinks(body: string, rows: PostRow[]): { line: number; href: string }[]` (internal links `/post/...` or `https://mayobebros.com/post/...` whose path is not a live row's url; external links ignored).

- [ ] **Step 1: Failing tests.** `share.test.ts`: a 200-character excerpt is cut to <= 93 characters ending in "..."; the url carries exactly `utm_source=whatsapp&utm_medium=social&utm_campaign=<slug>`; Swahili and emoji titles pass through unchanged. `links.test.ts`: same label ranks above same category; the draft itself never appears; `brokenLinks` finds a `/post/x/y/missing/` on line 3 and ignores `https://example.com`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** SharePack (only for posts with a live url; Copy buttons for WhatsApp and Facebook text, each confirming with a toast "Copied."; the preview picture from the site; nothing is posted) and LinksHelper (toolbar button "Link to a post": a list from `related` with search over all live rows, Enter inserts `[title](url)` at the cursor; the Checks card lists `brokenLinks` as warnings that jump to the line).
- [ ] **Step 4: Run** unit, typecheck; extend `e2e/editor.spec.ts`: insert a related-post link with the keyboard and see it in the preview; copy the WhatsApp text (read the clipboard through the app's test hook if one exists, else assert the toast). Full e2e. Expected: pass.
- [ ] **Step 5: Commit** by name: `Admin app: share pack and links to related posts`.

### Task 9: Whole-app look pass

**Files:**
- Create: `e2e/screens.spec.ts` (screenshot matrix, skipped unless `SHOTS=1`)
- Modify: any screen file for fixes found
- Test: `e2e/screens.spec.ts`, `e2e/look.spec.ts`

- [ ] **Step 1: Write** `e2e/screens.spec.ts`: with `SHOTS=1`, for owner, admin and publisher, light and dark, at 1440 x 900, 1280 x 800 and 1000 x 700, capture Sign-in, Dashboard, Posts, Editor (panel open), Calendar, Quality (after a run), Readiness (owner/admin), Team and Activity (owner), Account, Author profile, Ctrl+K open, the publish dialog, into `~/.cache/mayobe-admin-shots/1b-final/<role>-<mode>-<width>-<screen>.png`, and extend `look.spec.ts` contrast checks to every screen for all three roles.
- [ ] **Step 2: Run** `SHOTS=1 npx playwright test e2e/screens.spec.ts e2e/look.spec.ts`. Look at every picture (contact sheets are fine). List clipped text, misaligned cards, unreadable colours, colour drift between screens, and anything that looks unlike the old panel's role look; fix each.
- [ ] **Step 3: Review** the built screens against the `web-design-guidelines` checklist (focus order, labels, hit targets 24 px+, reduced motion, no layout motion) and fix the findings.
- [ ] **Step 4: Run** unit, typecheck, build, the cms suite and the full e2e. Expected: all pass.
- [ ] **Step 5: Commit** by name: `Admin app: look pass across roles, themes and window sizes`.

---

## Rulings made while planning

- Posts list has no cover thumbnail and no Featured filter in 1b: `GET /v1/posts` rows carry neither (adding them
  is a server change for Plan 1c). Bulk bar, alerts route and Tell Bing are Plan 1c (spec 7a item 6).
- The readiness facts come from one small read-only server route (`GET /v1/readiness`); every other piece of 1b is
  in the app.
- The quality report fetches each live post through the existing `posts.get` route, four at a time, cached for the
  session by blob id; no new server work.
