# Admin CMS, Phase 1: CMS server core and desktop app shell. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner (and any invited admin or publisher) signs in to a desktop app, completes first-login setup (password, phone code, author profile), writes a post with a live preview and the site's quality checks, adds a cover picture, and an owner or admin presses Publish: one commit lands on `main` and the app shows the build until the post is live.

**Architecture:** `cms-worker/` is a Cloudflare Worker (plain ES modules, D1 `mayobe-cms`, R2 `cms-media`) that owns users, sessions, drafts and the audit log and is the only thing that can commit (GitHub App installation token, GraphQL `createCommitOnBranch`). `admin-app/` is Electron + Svelte 5 + TypeScript (electron-vite): the renderer is sandboxed and has no network; the main process holds the session token (Electron `safeStorage`), derives password keys (Argon2id via `hash-wasm`) and calls the server through a closed route table. Both import the site's own `scripts/lib/{markdown,frontmatter,frontmatter-write,validate,lint}.mjs`.

**Tech Stack:** Cloudflare Workers + D1 + R2 (free plan), WebCrypto; Electron (current stable), electron-vite, Svelte 5, TypeScript, CodeMirror 6, hash-wasm, zod, qrcode; tests with `node:test` (server, using `scripts/lib/d1-shim.mjs`) and Vitest + Playwright `_electron` (app).

**Spec:** `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` (sections 2, 3, 5, 6.1-6.5, 6.7, 7 screens 1-4, 8, 14-16, 10, 12 phase 1). **Requires Phase 0 done** (`scripts/lib/validate.mjs`, `frontmatter-write.mjs`, Actions deploy writing `/build.json`).

## Global Constraints

- Roles: `owner` (exactly one), `admin`, `publisher`. Publish/unpublish/delete: owner and admin. Team and audit: owner. Publishers: own drafts only.
- Every role (owner, admin, publisher) must have TOTP on (owner's decision 2026-12-09). TOTP RFC 6238, SHA-1, 6 digits, 30 s, window ±1 step.
- Emailed sign-in code on every sign-in and invite acceptance (owner's decision 2026-12-09): 5 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, input upper-cased with spaces and dashes removed; valid 10 minutes; single use; 5 wrong tries kill it; new code at most every 60 s and 5 per hour per person; every try goes through the lockout and a new code never resets it; a recovery code may replace the phone code at any time and the email code only after a real, temporary mail failure in the last 10 minutes, never both. Sent by Cloudflare Email Service (`send_email` binding `EMAIL`, structured `send({to, from, subject, text, html})`), only to Cloudflare-verified addresses on the free plan; failure answers 503 `mail_unavailable`. The email holds the code, device name and time, no link.
- Devices: the app sends a random 32-byte base64url `deviceId` (made on first run, kept in `userData/device.json` mode 0600); the server stores only its SHA-256 per user. A new or removed device at sign-in emails an alert to the person and (if not the owner) to the owner, and is audited. Removing a device ends its sessions.
- Password: minimum 12 characters (checked in the app). KDF in the app: Argon2id, memory 65536 KiB, iterations 3, parallelism 4, output 32 bytes, per-user 16-byte salt from the server. Server stores `HMAC-SHA-256(PEPPER, derivedKey)` only.
- Lockout: 5 failed tries per account and per network (IPv6 /64) per 15 minutes; then 429 with a wait that doubles from 15 minutes, capped at 24 hours. Unknown email and wrong password get the same answer and timing path.
- Sessions: 32 random bytes, stored as SHA-256; idle 12 hours, absolute 30 days; `seen_at` written at most every 5 minutes. App locks after 15 minutes idle or when the computer locks.
- First login: every route except `/v1/me*`, `/v1/auth/*` and `/v1/setup/*` answers 403 `{"error":"setup_required"}` until password, TOTP (if the role needs it) and profile are done.
- Profile: name 2-60 characters, unique among users and existing site authors (matched by name, as the build does); slug `^[a-z0-9]+(?:-[a-z0-9]+)*$`, unique; role line 3-80; bio 150-700 characters; photo optional (WebP, square, 400 px, ≤ 120 KB) and needs alt text when present; social links optional, only `https://` on facebook.com, x.com/twitter.com, instagram.com, linkedin.com.
- Worker: no password hashing, no other CPU-heavy work (free plan 10 ms CPU); at most 45 subrequests per request; plain ES modules, no npm dependencies.
- Commits: one per publish, on `main`, with `expectedHeadOid`; message `Publish: <title>` and body line `Published-by: <name> (<role>)`. Allowed paths: `content/posts/<slug>.md`, `assets/posts/<name>.webp`, `assets/img/authors/<slug>.webp`, `site.config.json` (only the `authors` array may differ). Never: generated files, `content/papers-manifest.json`, `content/results-manifest.json`, `content/categories.json` (Phase 3), `app:` posts.
- Pictures: WebP only (RIFF/WEBP magic), longest side ≤ 1400 px, ≤ 250 KB, file name `^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$`, never overwriting a different existing picture, never one picture on two posts. New posts need a cover and literal alt text.
- Visitor-style wording rules apply to every app and server message: short, no "Sorry", "Please", "!" or internals (as `scripts/tests/messages.test.mjs` checks for the site).
- Server address: production `https://mayobe-cms.mattmclean763.workers.dev`, development `http://127.0.0.1:8790` (set at app build time as `CMS_URL`).
- Electron windows: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`; navigation and new windows blocked; renderer CSP `default-src 'self'; img-src 'self' data: https://mayobebros.com; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'self'; object-src 'none'; base-uri 'none'`.
- Never deploy, create cloud resources, set secrets or push without the owner's word.

## Review Focus

1. The same draft open on two computers: the second save gets 409 and the app offers "Reload the newer version"; no silent overwrite. Test in Task 9.
2. The live post changed on GitHub (Claude edited it) after the draft started: publish answers 409 with both versions; the app shows them side by side. Tests in Tasks 10 and 18.
3. The session expires or is revoked while someone is typing: the text stays (local copy), the app asks for the password, then saves. Test in Task 16.
4. Titles and slugs with Swahili, emoji, 200 characters, or a slug already used by another post or by an alias: a field error, never a crash or a broken commit. Tests in Tasks 9 and 10.
5. An account deactivated by the owner while signed in elsewhere: its next request gets 401 and every session is gone. Test in Task 6.

---

### Task 1: CMS server skeleton, schema and test harness

**Files:**
- Create: `cms-worker/wrangler.jsonc` (name `mayobe-cms`, D1 binding `DB` database `mayobe-cms`, R2 binding `MEDIA` bucket `cms-media`, vars `SITE_ORIGIN=https://mayobebros.com`, `GH_OWNER=Matt763`, `GH_REPO=Mayobe-Bros-Web`, `GH_BRANCH=main`), `cms-worker/migrations/0001_init.sql`, `cms-worker/src/index.js`, `cms-worker/src/http.js`, `cms-worker/test/helpers.mjs`
- Test: `scripts/tests/cms-server.test.mjs`

**Interfaces:**
- Produces: tables `users(id, email UNIQUE, name, role CHECK IN ('owner','admin','publisher'), salt, pw_hash, totp_enc, totp_on, active, profile_json, photo_key, created_at)`, `invites(user_id, code_hash, expires_at)`, `sessions(id, user_id, token_hash UNIQUE, device, created_at, seen_at, expires_at)`, `recovery_codes(user_id, code_hash, used_at)`, `login_fails(key PRIMARY KEY, n, first_at, until)`, `audit(id, at, actor_id, action, target, detail_json)`, `drafts(id, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at, commit_oid)`, `draft_versions(draft_id, n, data_json, body, saved_at, saved_by)`, `draft_media(draft_id, name, bytes, sha256)`.
- Produces in `http.js`: `json(data, status=200)`, `error(status, code, message?)` -> `{"error": code, "message"?}`, `readJson(request, maxBytes)`, `route(table, request)`; `index.js` default export `{ fetch(request, env, ctx) }`.
- Produces in `test/helpers.mjs`: `makeEnv(overrides) -> env` (D1 from `makeD1(new URL('../migrations/', import.meta.url))`, in-memory R2 stub with `put/get/delete/list`, secrets `PEPPER`, `TOTP_KEY` as fixed test values, `GITHUB` = a `FakeGitHub` from Task 8 when given), `call(env, method, path, { body, token, ip, headers }) -> { status, json }`.

- [ ] **Step 1: Write failing tests:** `cms: unknown route is 404 {"error":"not_found"}`; `cms: body over the limit is 413` (64 KB for JSON routes); `cms: OPTIONS and any Origin header get no CORS headers` (the app is not a browser page).
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-server.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: skeleton, schema, test harness"`

### Task 2: Crypto and phone codes

**Files:** Create `cms-worker/src/crypto.js`; Test `scripts/tests/cms-crypto.test.mjs`

**Interfaces:** Produces `randomToken(bytes=32) -> string` (base64url), `sha256Hex(s)`, `hmacHex(keyString, msg)`, `safeEqual(a, b) -> boolean`, `totpCode(secretBase32, unixSeconds) -> string` (6 digits), `verifyTotp(secretBase32, code, unixSeconds) -> boolean` (±1 step), `newTotpSecret() -> string` (20 random bytes, base32), `seal(text, keyString) -> string` / `unseal(sealed, keyString) -> string` (AES-GCM, random 12-byte IV, for the TOTP secret at rest).

- [ ] **Step 1: Failing tests:** RFC 6238 SHA-1 vector, secret = base32 of ASCII `12345678901234567890`: `totpCode(s, 59) === '287082'`, `totpCode(s, 1111111109) === '081804'`, `totpCode(s, 2000000000) === '279037'`; `verifyTotp` accepts the previous step and rejects two steps back; `unseal(seal('x', k), k) === 'x'` and a changed byte throws; `safeEqual('a','b') === false`.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-crypto.test.mjs`. Expected: FAIL. **Step 3: Implement** with WebCrypto only. **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: tokens, HMAC, TOTP, sealed secrets"`

### Task 3: Invites, the owner's first invite, accepting an invite

**Files:** Create `cms-worker/src/auth.js`, `cms-worker/scripts/owner-invite.mjs`; Modify `cms-worker/src/index.js`; Test `scripts/tests/cms-auth.test.mjs`

**Interfaces:**
- `POST /v1/auth/salt {email}` -> `{salt, kdf: {alg:"argon2id", m:65536, t:3, p:4, len:32}}`; an unknown email gets `salt = base64url(first 16 bytes of HMAC(PEPPER, "salt:" + lowercased email))` so answers look alike.
- `POST /v1/setup/accept {email, code, key}` -> `{token, me}`: code valid, unused, not expired (7 days); sets `pw_hash`, deletes the invite, starts a session, audits `invite.accepted`.
- `createInvite(env, {email, name, role}) -> code` (helper used by Task 6), code = 10 random characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` shown once, stored as SHA-256.
- `node cms-worker/scripts/owner-invite.mjs --email <e> --name "<n>"` prints the invite code and the two SQL statements (insert owner user with a fresh salt, insert invite) for the owner to run with `wrangler d1 execute mayobe-cms --remote`; refuses if run with `--role` other than owner.
- `me` shape: `{id, email, name, role, setup: {password: bool, totp: bool, totpRequired: bool, profile: bool}, profile: object|null}`.

- [ ] **Step 1: Failing tests:** salt for known vs unknown email has the same shape and the unknown one is stable; accept with the right code returns a token and `setup.password === true`; a reused code, a wrong code and an expired code all get 400 `{"error":"invite_invalid"}`; the script's SQL, run on the shim, creates exactly one owner.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-auth.test.mjs`. Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: invites and the owner's first invite"`

### Task 4: Sign in, lockout, sessions, the setup gate

**Files:** Modify `cms-worker/src/auth.js`, `index.js`; Create `cms-worker/src/session.js`; Test `scripts/tests/cms-auth.test.mjs`

**Interfaces:**
- `POST /v1/auth/login {email, key, totp?, recovery?, device}` -> `{token, me}`; 401 `{"error":"sign_in_failed"}` for any wrong part; 401 `{"error":"code_needed"}` when password is right and TOTP is on but no code was sent (counts no failure); 429 `{"error":"locked","retryAfter":seconds}`.
- `POST /v1/auth/unlock {key}` (session) -> 204 or 401 (counts toward lockout).
- `POST /v1/auth/logout` -> 204, session deleted.
- `requireSession(env, request, { roles?: string[], allowSetup?: boolean }) -> { user, session }` or throws the right 401/403.
- `GET /v1/me` -> `me`; `GET /v1/me/sessions`, `DELETE /v1/me/sessions/:id`; `POST /v1/me/password {key, newKey}` (same salt, 401 on a wrong current key, all other sessions ended).
- Audit actions: `auth.login`, `auth.login_failed`, `auth.locked`, `auth.logout`.

- [ ] **Step 1: Failing tests:** good login; 5 wrong keys then the 6th (even correct) gets 429 with `retryAfter` 900, and the next lock 1800; lockout also by network across two emails; unknown email and wrong key give identical bodies; idle session (seen 12 h + 1 s ago) is 401 `session_expired`; absolute 30 days the same; a user with no profile calling `GET /v1/posts` gets 403 `setup_required` while `GET /v1/me` works; `seen_at` is not rewritten within 5 minutes (count D1 writes on the shim).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: sign in, lockout, sessions, first-login gate"`

### Task 5: Phone code setup, recovery codes, author profile

**Files:** Create `cms-worker/src/profile.js`; Modify `auth.js`, `index.js`; Test `scripts/tests/cms-profile.test.mjs`

**Order:** do Task 8 before this task: the uniqueness check consumes `catalog(env).authors`.

**Interfaces:**
- `POST /v1/me/totp/start` -> `{secret, uri}` (`otpauth://totp/Mayobe%20Bros%20Admin:<email>?secret=..&issuer=Mayobe%20Bros%20Admin`); `POST /v1/me/totp/confirm {code}` -> `{recoveryCodes: string[10]}` (format `XXXX-XXXX`, stored hashed); login with `recovery` uses one up.
- `PUT /v1/me/profile {name, slug, roleLine, bio, photoAlt?, social?: {facebook?, twitter?, instagram?, linkedin?}}` -> `me`, field errors as 422 `{"error":"invalid","fields":{name:"..."}}` per the Global Constraints; name/slug uniqueness also checked against `authors` in the site's `site.config.json` (from Task 8's catalog) except when the slug equals the existing author this user is linked to (owner linked to `mclean-mbaga` by matching email or name).
- `PUT /v1/me/photo` (body `image/webp`, ≤ 120 KB, square check from the header) -> 204; stored in R2 `photos/<userId>.webp`; `GET /v1/me/photo`.
- `authorEntry(user) -> { name, slug, role, bio, photo?, photoAlt?, social? }` exactly as `site.config.json` `authors` expects (`photo` = `assets/img/authors/<slug>.webp`).

- [ ] **Step 1: Failing tests:** confirm with a wrong code is 400 and TOTP stays off; after confirm, login without code gives `code_needed`; a recovery code works once; profile errors for a 100-character bio, a `http://` social link and a slug used by another user; owner can keep slug `mclean-mbaga`; after profile + TOTP the gate opens; `authorEntry` output passes the build's author check (`name` and `bio` present).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: phone codes, recovery codes, author profile"`

### Task 6: Team and activity log (owner)

**Files:** Create `cms-worker/src/team.js`; Modify `index.js`; Test `scripts/tests/cms-team.test.mjs`

**Interfaces:** `GET /v1/team` -> `[{id, email, name, role, active, setupDone, lastSeen}]`; `POST /v1/team/invite {email, name, role: "admin"|"publisher"}` -> `{code}`; `PATCH /v1/team/:id {role?, active?}` (cannot target the owner, cannot create a second owner); `POST /v1/team/:id/reset` -> `{code}` (clears password, TOTP, recovery codes; keeps profile and drafts; ends sessions); `GET /v1/team/:id/sessions`, `DELETE /v1/team/:id/sessions`; `GET /v1/audit?before=<id>&limit<=100` -> `{items, next}`. `audit(env, actorId, action, target, detail)` used by every task.

- [ ] **Step 1: Failing tests:** admin and publisher get 403 on every team route; deactivating a user deletes their sessions and their next request is 401 (Review Focus 5); reset forces setup again; audit lists newest first and pages with `before`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: team management and activity log"`

### Task 7: Body facts shared by build, server and app

**Files:** Modify `scripts/lib/validate.mjs`, `scripts/build.mjs:300-306`; Test `scripts/tests/validate.test.mjs`

**Interfaces:** Produces `bodyFacts(body: string, isHtml: boolean, localize: (html) => string = (h) => h) -> { html, toc, text, words }` (exactly today's lines 300-306) and `lintable(data, body) -> post-like object` that `lintPost` accepts (`text`, `words`, `html`, `imageAlt`, `image`, `excerpt`, `title`, `tags`).

- [ ] **Step 1: Failing test** `bodyFacts: matches the build for every post`: for each `content/posts/*.md` without `app`, `lintPost(lintable(data, body))` equals the warnings the build prints for it (parse `node scripts/build.mjs --check` output once in `before`).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement**, build calls `bodyFacts`. **Step 4: Run**, then `node scripts/build.mjs && git status --porcelain` (only task files). Expected: PASS, no generated change.
- [ ] **Step 5: Commit** `git commit -m "Shared body facts for lint (build, CMS server and app agree)"`

### Task 8: GitHub client and the site catalog

**Files:** Create `cms-worker/src/github.js`, `cms-worker/src/catalog.js`, `cms-worker/test/fake-github.mjs`; Test `scripts/tests/cms-github.test.mjs`

**Interfaces:**
- `appJwt(env, nowSeconds) -> string` (RS256 over `{iat: now-60, exp: now+540, iss: GH_APP_ID}`, key `GH_APP_KEY` PKCS#8 PEM); `installationToken(env) -> string` (cached until 5 minutes before expiry).
- `gh(env)` returns `{ headOid(), tree(path) -> [{name, oid, type}], file(path, ref?) -> {text, oid}|null, commit({headline, body, additions:[{path, contents /*base64*/}], deletions:[path], expectedHeadOid}) -> oid, runsFor(sha) -> {runs:[{id,status,conclusion,created_at,updated_at}]}, jobs(runId) -> [{name,status,conclusion,steps}], recentDurations(n=10) -> number[] }`. `commit` throws `HeadMoved` when GitHub reports the expected head is stale.
- `FakeGitHub` (tests and dev server): `new FakeGitHub({ files: Map<path, string|Uint8Array> })`, `.fetch(url, init)` answering the REST and GraphQL calls above, `.commits` (list of received commits), `.moveHead()` (simulate another push), `.addRun(sha, state)`.
- `catalog(env) -> { headOid, categories, config, authors, postFiles: Map<slug, oid>, assetNames: Set<string>, titles: Map<slug, {t,u,e}> }`: one GraphQL query for `content/categories.json`, `site.config.json`, and the names+oids of `content/posts/` and `assets/posts/`; titles from `${SITE_ORIGIN}/data/search.json`; cached per `headOid` in module memory.

- [ ] **Step 1: Failing tests:** `appJwt` verifies with the matching public key (generate an RSA key pair in the test with `crypto.subtle`); token cache reused until near expiry; `commit` sends one GraphQL mutation with `expectedHeadOid` and base64 additions; stale head -> `HeadMoved`; `catalog` makes ≤ 3 subrequests and is cached for the same head.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-github.test.mjs`. Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: GitHub App client and site catalog"`

### Task 9: Posts list, drafts, versions, draft pictures

**Files:** Create `cms-worker/src/drafts.js`, `cms-worker/src/webp.js`; Modify `index.js`; Test `scripts/tests/cms-drafts.test.mjs`

**Interfaces:**
- `GET /v1/site` -> `{headOid, categories, authors, tags: string[]}`.
- `GET /v1/posts` -> `[{slug, title, url, status: "live"|"draft"|"live+draft", category, label, date, author, draftId?, readOnly: boolean}]` (publishers see live posts plus only their own drafts; `readOnly` for `app:` posts).
- `GET /v1/posts/:slug` -> `{live: {data, body, oid}|null, draft: Draft|null}`.
- `POST /v1/drafts {fromLive?: slug}` -> `Draft = {id, slug, data, body, rev, baseBlob, liveSlug, authorId, updatedAt, media: [{name, bytes}]}`; `GET /v1/drafts/:id`; `PUT /v1/drafts/:id {data, body, rev}` -> `{rev}` or 409 `{"error":"newer_version","rev"}`; keeps the last 50 versions; `GET /v1/drafts/:id/versions`; `POST /v1/drafts/:id/restore/:n`.
- `PUT /v1/drafts/:id/media/:name` (body `image/webp`) -> `{path: "assets/posts/<name>"}`; `GET` and `DELETE` the same.
- `webpInfo(bytes) -> {width, height}|null` (VP8, VP8L, VP8X headers).

- [ ] **Step 1: Failing tests:** two saves with the same `rev` -> second is 409 (Review Focus 1); version 51 drops version 1; a publisher cannot read another publisher's draft (404); media: a PNG renamed `.webp` is 415, 1500 px wide is 422 `too_wide`, 260 KB is 413, `Bad Name.webp` is 422, a name that exists in `assets/posts/` with other bytes is 409 `picture_exists`; Swahili/emoji/200-character titles save fine (Review Focus 4).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: posts list, drafts with versions, draft pictures"`

### Task 10: Publish, unpublish, delete

**Files:** Create `cms-worker/src/publish.js`, `cms-worker/src/guards.js`; Modify `index.js`; Test `scripts/tests/cms-publish.test.mjs`

**Interfaces:**
- `guardChange(additions, deletions, before: {siteConfig}) -> void` throws `Error('blocked: <path>')` for anything outside the Global Constraints' allowed paths or a `site.config.json` that differs outside `authors`.
- `POST /v1/drafts/:id/publish {reason?}` (owner/admin) -> `{commit, url}`; 422 `{"error":"invalid","errors":[...]}` from `checkPost`; 422 `{"error":"reason_needed","warnings":[...]}` when `lintPost` warns and `reason` is under 10 characters; 409 `{"error":"live_changed","live":{data,body,oid},"draft":{data,body}}` when the live file's blob differs from `baseBlob`; on `HeadMoved` re-reads the catalog and retries once. The commit carries the post (`writeFrontMatter`), the draft's pictures, the author's photo if new, and `site.config.json` with the author entry added or updated when it differs from `authorEntry(author)`. Renaming a live post's slug moves the file and adds the old slug to `aliases`. Audit `post.published` with `{commit, reason?}`.
- `POST /v1/posts/:slug/unpublish` -> `{commit}` (sets `draft: true`); `DELETE /v1/posts/:slug` -> `{commit}` (removes the file and its pictures not used by any other post).

- [ ] **Step 1: Failing tests** with `FakeGitHub`: a valid draft publishes as one commit with the expected paths and message trailer; a publisher gets 403; a draft for `necta-csee-results-2025` is 422; an `additions` entry for `post/x/index.html` or `content/papers-manifest.json` is blocked; live changed after the draft started -> 409 (Review Focus 2); `moveHead()` once -> retried and succeeds, twice -> 409 `try_again`; a new author's first post adds exactly one `authors` entry and nothing else in `site.config.json`; a slug already used by another post or listed in any post's `aliases` -> 422 (Review Focus 4); warnings without a reason -> 422 `reason_needed`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: publish, unpublish and delete as single guarded commits"`

### Task 11: Publish status and the dev server

**Files:** Create `cms-worker/src/status.js`, `cms-worker/dev.mjs`, `cms-worker/README.md`; Test `scripts/tests/cms-status.test.mjs`

**Interfaces:**
- `GET /v1/status/:oid` -> `{stage: "queued"|"building"|"deploying"|"live"|"failed", steps: [{name, status}], etaSeconds: number|null, url?}`: `live` only when `${SITE_ORIGIN}/build.json` reports `commit === oid`; ETA = median of `recentDurations()` minus elapsed, never below 0.
- `node cms-worker/dev.mjs [--port 8790] [--repo <path>]`: serves the Worker on 127.0.0.1 with the D1 shim (file-backed under `~/.cache/mayobe-cms-dev/`), an in-memory R2, and a `FakeGitHub` loaded from the local repo's `content/posts`, `assets/posts` names, `content/categories.json`, `site.config.json`; prints a dev owner invite code; `--reset` wipes the dev data.
- README: what the server does, the owner's deploy checklist (create the GitHub App with Contents read/write, Actions read, Pages read, Metadata read on this repository only; `wrangler d1 create mayobe-cms`; `wrangler r2 bucket create cms-media`; `wrangler d1 migrations apply mayobe-cms --remote`; `wrangler secret put PEPPER|TOTP_KEY|GH_APP_ID|GH_APP_KEY|GH_INSTALLATION_ID`; `wrangler deploy`; `owner-invite.mjs`), with `NODE_OPTIONS=--dns-result-order=ipv4first`.

- [ ] **Step 1: Failing tests:** stage moves queued -> building -> deploying -> live with the fake runs and a fake `build.json`; a failed run is `failed` with the failing step's name; ETA from durations `[120,150,180]` after 60 s elapsed is 90.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS; then `node cms-worker/dev.mjs` starts and `curl -s localhost:8790/v1/nothing` prints `{"error":"not_found"}`.
- [ ] **Step 5: Commit** `git commit -m "CMS server: publish status, local dev server, deploy checklist"`

### Task 12: Desktop app skeleton with secure windows

**Files:** Create `admin-app/package.json`, `admin-app/electron.vite.config.ts`, `admin-app/tsconfig.json`, `admin-app/src/main/index.ts`, `admin-app/src/main/window.ts`, `admin-app/src/preload/index.ts`, `admin-app/src/renderer/index.html`, `admin-app/src/renderer/main.ts`, `admin-app/src/renderer/App.svelte`, `admin-app/src/renderer/theme.css`, `admin-app/test/window.test.ts`, `admin-app/e2e/launch.spec.ts`, `admin-app/.gitignore`

**Interfaces:**
- `windowOptions(): BrowserWindowConstructorOptions` (the Global Constraints' flags, `preload` path, 1280 x 820, minimum 960 x 640).
- `hardenApp(app)`: blocks `will-navigate`, `setWindowOpenHandler` -> deny (opens `https:` links in the system browser only after a user click), denies all permission requests.
- Renderer alias `@site` -> `../scripts/lib` (so `import { markdown } from '@site/markdown.mjs'` works); `theme.css` copies the site's `--bg --surface --text --link --btn-bg --soft --ok` values for light and `:root.dark` from `css/style.css`.
- npm scripts: `dev`, `build`, `test` (Vitest), `e2e` (Playwright).

- [ ] **Step 1: Failing tests:** `windowOptions` has `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`; the renderer `index.html` CSP equals the Global Constraints string; e2e `the app opens on the sign-in screen` (heading "Sign in").
- [ ] **Step 2: Install** `cd admin-app && npm install` (electron, electron-vite, vite, svelte, @sveltejs/vite-plugin-svelte, typescript, vitest, @playwright/test). Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** **Step 4: Run** `npm test && npm run build && npm run e2e`. Expected: PASS (on this machine Playwright needs `PLAYWRIGHT_BROWSERS_PATH` as in memory "Starting playwright-cli here"; Electron's own binary is used for `_electron`).
- [ ] **Step 5: Commit** `git commit -m "Admin app: Electron + Svelte skeleton with locked-down windows"`

### Task 13: Main process: key derivation, vault, server calls

**Files:** Create `admin-app/src/main/kdf.ts`, `vault.ts`, `api.ts`, `routes.ts`, `ipc.ts`, `idle.ts`; Modify `src/preload/index.ts`; Tests `admin-app/test/{kdf,vault,routes}.test.ts`

**Interfaces:**
- `deriveKey(password: string, saltB64url: string, kdf: Kdf) -> Promise<string>` (hash-wasm `argon2id`, base64url output).
- `vault = { save(token: string), load(): Promise<string|null>, clear(), canRemember(): boolean }`: encrypts with `safeStorage` into `userData/session.bin`; `canRemember()` is false when `safeStorage.getSelectedStorageBackend()` is `basic_text` (Linux) or encryption is unavailable; then the token lives in memory only. Use the async safeStorage methods if the installed Electron has them (check its docs).
- `ROUTES: Record<RouteName, { method, path: string /* with :params */, auth: boolean, body?: ZodSchema, params?: ZodSchema }>` covering every server route of Tasks 3-11; `call(name, params, body) -> Promise<{ ok: true, data } | { ok: false, status, error, fields?, ... }>`; the token is added in main, never sent to the renderer; a 401 clears it and emits `app:signed-out`.
- Preload exposes only `window.cms = { call(name, params?, body?), deriveAndLogin(email, password, totp?, recovery?), acceptInvite(email, code, password), unlock(password), changePassword(current, next), on(event, cb), pickImage(): Promise<{name, bytes}|null> }`. Passwords go from renderer to main once and are never stored.
- `idle.ts`: emits `app:locked` after 900 s of system idle (`powerMonitor.getSystemIdleTime`) or on `lock-screen`.

- [ ] **Step 1: Failing tests:** `deriveKey('correct horse battery', 'c2FsdHNhbHRzYWx0c2FsdA', params)` is stable and 43 characters, a different salt differs; `vault.canRemember()` false with a mocked `basic_text` backend and `save` then writes nothing; `call('nope')` rejects; `call('team.invite', {}, {role:'owner'})` fails zod validation before any request.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL. **Step 3: Implement** (`npm install hash-wasm zod`). **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: Argon2id keys, safe session storage, typed server calls"`

### Task 14: Sign in, unlock, first-login setup

**Files:** Create `admin-app/src/renderer/screens/{SignIn,Unlock,Setup}.svelte`, `admin-app/src/renderer/lib/stores.ts`; Test `admin-app/e2e/setup.spec.ts`

**Interfaces:** Consumes Task 13's `window.cms`. `stores.ts` exports `me` (writable `Me|null`), `locked`, `screen`. Setup steps in order, each only if `me.setup` says it is missing: (1) invite code + password (shown twice, 12+ characters, a short list of common passwords refused); (2) phone code: QR (`qrcode` package) of the `uri`, the secret as text, a 6-digit field; (3) recovery codes with "I saved them" checkbox and a Save-as-text-file button; (4) profile form per the Global Constraints with a live preview of the byline and author card drawn with the site's author box classes, photo picker (cropped square, 400 px WebP in the renderer canvas, ≤ 120 KB).

- [ ] **Step 1: Failing e2e** against `node cms-worker/dev.mjs --reset` (Playwright global setup starts it and reads the printed invite code): accept invite -> phone code (test computes the code from the secret text with an `otpauth` helper) -> recovery codes -> profile -> lands on Posts; trying to skip ahead is impossible (no menu until done); wrong password at sign-in shows "Email or password is wrong."; after `app:locked` the Unlock screen shows and the text in an open editor is still there after unlock.
- [ ] **Step 2: Run** `npm run e2e -- setup.spec.ts`. Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: sign in, lock and the first-login setup with author profile"`

### Task 14a: Server: emailed sign-in codes, phone codes for every role, devices (owner's decision 2026-12-09)

**Files:** Create `cms-worker/src/mail.js`, `cms-worker/src/devices.js`, `cms-worker/migrations/0009_email_codes_devices.sql`; Modify `login.js`, `auth.js` (accept), `session.js` (totpRequired for every role, sessions.device_id), `team.js`, `index.js`, `dev.mjs` (fake mail outbox), `wrangler.jsonc` (`send_email` binding `EMAIL`, var `MAIL_FROM`), `README.md` (owner steps: onboard the sending domain, check the existing DMARC record first because onboarding adds `p=reject` when none exists, verify each team address before inviting); Test `scripts/tests/cms-mailcode.test.mjs`, `scripts/tests/cms-devices.test.mjs`

**Interfaces:**
- Tables: `login_challenges(id, user_id, purpose CHECK IN ('login','accept'), code_hash, device_hash, sent_at, expires_at, tries, used_at)`, `devices(id, user_id, id_hash, name, first_at, last_at, removed_at, UNIQUE(user_id, id_hash))`, `sessions.device_id`.
- `sendMail(env, {to, subject, text, html}) -> {ok: true} | {ok: false, code}` (never throws; tests and dev use a fake binding that records messages; dev.mjs appends them to `<devdir>/outbox.jsonl`, mode 0600, and prints the code).
- `POST /v1/auth/login {email, key, deviceId, device?, totp?, recovery?, emailCode?, challenge?}`: right key and no `challenge` -> 401 `{error: "code_needed", challenge, need: {totp: true, email: true}, resendIn}` and one email (or the existing challenge with no new email inside 60 s); with `challenge` + `emailCode` + `totp|recovery` -> `{token, me}`. Wrong codes -> 401 `code_wrong` through the lockout. `POST /v1/auth/accept` gets the same email step (invite code + password key first, then `challenge` + `emailCode`).
- `GET /v1/me/devices` -> `{devices: [{id, name, firstAt, lastAt, current}]}`; `DELETE /v1/me/devices/:id` -> 204 (ends its sessions); owner only: `GET /v1/team/:id/devices`, `DELETE /v1/team/:id/devices/:deviceId`.

- [ ] **Step 1: Failing tests:** login without codes sends exactly one email to that user's address and returns a challenge; a second try within 60 s sends none; the 6th email in an hour is refused; the code works once, not after 10 min, not after 5 wrong tries, not for another user's or another device's challenge; lowercase and `k7p-3m` forms are accepted; a recovery code replaces the phone code OR the email code but a request with only a recovery code is refused; a publisher without TOTP is in setup (`setup_required`); `mail_unavailable` when the fake binding throws `E_RECIPIENT_PLAN_RESTRICTED`; a first sign-in on a new device sends an alert to the person and the owner and writes `device.new`; the same device again sends none; a removed device's session gets 401 and its next sign-in alerts again; email text has the code and no `http`.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/cms-*.test.mjs`. Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "CMS server: emailed sign-in codes, phone codes for every role, remembered devices with alerts"`

### Task 14b: App: email code step and device id

**Files:** Modify `admin-app/src/main/{api,routes,ipc}.ts`, `src/preload/index.ts`, `src/renderer/screens/{SignIn,Setup}.svelte`; Create `admin-app/src/main/device.ts`; Tests `admin-app/test/device.test.ts`, `admin-app/e2e/setup.spec.ts`

**Interfaces:** `device.ts`: `deviceId(): Promise<string>` (made once, `userData/device.json` mode 0600; a corrupt file is replaced); main adds `deviceId` and `device` (hostname) to login and accept, never exposed to the renderer. Sign-in and invite screens: after the password, one step with "Code from your phone app" (6 digits) and "Code sent to <email>" (5 characters, `autocomplete="one-time-code"`, upper-cased as typed), a "Send a new code" button with a countdown from `resendIn`, and "Use a recovery code instead" that replaces one of the two fields (a choice: phone or email). Messages: "Code is wrong.", "The code expired. Send a new one.", "The code email could not be sent. Use a recovery code, or ask the owner."

- [ ] **Step 1: Failing e2e:** reads the code from the dev outbox: accept invite -> email code -> phone setup -> codes -> profile; a later sign-in needs both codes; a wrong email code shows "Code is wrong."; a recovery code in place of the email code works once. Unit: the device id is stable across restarts and 43 characters.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: emailed sign-in code step and a remembered device id"`

### Task 15: Team and activity log screens (owner)

**Files:** Create `admin-app/src/renderer/screens/{Team,Activity,Account}.svelte`; Test `admin-app/e2e/team.spec.ts`

**Interfaces:** Team: list (name, email, role, setup done, last seen), Invite (shows the code once with a Copy button and the line "Send this code privately. It works for 7 days."), change role, deactivate (confirm), reset (confirm, shows a new code), sessions per person with "Sign out everywhere", devices per person (name, first and last use) with Remove, and after Invite the line "Verify this address in Cloudflare (Email Routing > Destination addresses) before they sign in." Activity: newest first, filter by person and action, "Load more". Account: password change, recovery codes regenerate (needs current password), my sessions, my devices with Remove (this computer marked). Menu items for Team and Activity exist only for the owner.

- [ ] **Step 1: Failing e2e:** owner invites a publisher, the second app instance (separate `userData`) accepts it, owner deactivates them, the publisher's next click shows the Sign in screen with "Your account is switched off. Ask the owner."
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: team, activity log and account screens"`

### Task 16: Posts list and the editor with live preview and checks

**Files:** Create `admin-app/src/renderer/screens/{Posts,Editor}.svelte`, `admin-app/src/renderer/lib/{preview.ts,checks.ts,autosave.ts,toolbar.ts}`, `admin-app/src/renderer/components/{FieldsForm,QualityPanel,Preview}.svelte`; Tests `admin-app/test/{preview,checks,autosave}.test.ts`, `admin-app/e2e/editor.spec.ts`

**Interfaces:**
- `renderPreview(data, body, { media: Map<name, dataUrl>, dark: boolean, width: 'desktop'|'phone' }) -> string` (full HTML for `<iframe sandbox srcdoc>`: site `css/style.css` inlined from `?raw`, `bodyFacts(body).html` inside the site's article markup, `assets/posts/<name>` of draft pictures replaced by data URLs, other `/assets/...` pointed at `https://mayobebros.com`).
- `runChecks(data, body, site) -> { errors: string[], warnings: string[] }` = `checkPost` (with `exists` from the catalog's `assetNames` plus draft media) + `lintPost(lintable(...))` + the writing guide's required sections ("Common questions", "What to do next", "Sources and further reading") + excerpt 120-160 characters + 3-5 tags.
- `autosave(draftId) -> { change(data, body), flush(), status: Readable<'saved'|'saving'|'offline'|'conflict'> }`: saves 3 s after the last change, keeps the latest text in `localStorage` key `mb-admin-draft-<id>` until the server confirms, retries when back online, on 409 shows "A newer version was saved on another computer." with Reload and Keep mine (Keep mine saves with the new `rev`).
- Toolbar inserts text for: H2, H3, link, picture (`![alt](assets/posts/<name>)`), table, `::video[...]()`, `::youtube[...]()`, `::pdf[...]()`, `:::carousel[...]` block.
- Fields form per spec section 7 item 4 (slug editable until first publish; category -> label -> section cascade from `/v1/site`; tag chips suggesting existing tags; counters on excerpt and meta fields; author is the signed-in user, owner/admin may pick another team author).

- [ ] **Step 1: Failing tests:** `renderPreview` output for `content/posts/<a known post>.md` contains the same article HTML the build writes for it (compare the inner `.article-content` of the built page); `runChecks` returns the build's warnings for that post; `autosave` keeps text in storage when the call rejects and clears it after success; e2e: type a title and body, preview updates within 1 s, quality panel lists "only N words", the text survives an app restart before the server answered (Review Focus 3).
- [ ] **Step 2: Run** `npm test && npm run e2e -- editor.spec.ts`. Expected: FAIL. **Step 3: Implement** (`npm install codemirror @codemirror/lang-markdown @codemirror/view @codemirror/state`). **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: posts list and editor with the site's own preview and checks"`

### Task 17: Cover and inline pictures

**Files:** Create `admin-app/src/renderer/lib/picture.ts`, `admin-app/src/renderer/components/PicturePicker.svelte`; Test `admin-app/test/picture.test.ts`

**Interfaces:** `toWebp(file: Blob, { maxSide: 1400, maxBytes: 250_000 }) -> Promise<{ blob, width, height, quality }>`: decode with `createImageBitmap` (`resizeQuality: 'high'`), draw on `OffscreenCanvas`, `convertToBlob({ type: 'image/webp', quality })` starting at 0.86 and stepping down by 0.06 to 0.5, then shrinking the side by 10% until under `maxBytes`; throws `Error('picture_too_small')` under 600 px wide. (Canvas instead of `sharp`: no native module to ship on two systems; a builder's call within spec 7.8.) The picker: choose file, shows the result size, alt text (required, literal), credit and source fields, focus slider 0-100 with a 1200 x 630 crop preview (`imageFocus`), uploads through `PUT /v1/drafts/:id/media/<slug>.webp` (inline pictures `<slug>-2.webp`, `-3`, ...).

- [ ] **Step 1: Failing tests** (Vitest in a browser-like environment, or e2e if canvas is missing): a 3000 x 2000 JPEG becomes 1400 x 933 WebP under 250 KB; a 400 px picture throws `picture_too_small`; a noisy 1400 px picture still ends under 250 KB.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: pictures made to the site's rules before upload"`

### Task 18: Publish with status, conflicts, unpublish and delete

**Files:** Create `admin-app/src/renderer/components/{PublishDialog,BuildStatus,ConflictView}.svelte`; Modify `Editor.svelte`, `Posts.svelte`; Test `admin-app/e2e/publish.spec.ts`

**Interfaces:** Publish button only for owner/admin (publishers see "Send for review" disabled with "Coming in the next update" until Phase 2). Dialog: errors block; warnings need a reason (10+ characters); then `POST /v1/drafts/:id/publish`; `BuildStatus` polls `GET /v1/status/:oid` every 5 s (stops on `live`/`failed`, never more than 15 minutes) showing "Saving to GitHub... Building... Putting it live... Live" with "about N minutes", then "View on the site" and the note "Readers who opened the page in the last 10 minutes may see the old version for a short while." `ConflictView`: the live version and the draft side by side (fields and text diff), buttons "Use my version" (republish with `baseBlob` updated) and "Start again from the live version". Unpublish and Delete in the Posts list with a confirmation naming the post.

- [ ] **Step 1: Failing e2e** against the dev server: write a full post (fixture text of 1,300 words with the three required sections), add a cover, publish with a reason -> the fake GitHub has one commit with `content/posts/<slug>.md` (its front matter parses to the typed values), `assets/posts/<slug>.webp`, and the status reaches Live with fake runs; edit the same post while the test calls `FakeGitHub.moveHead()` with a change to that file -> the conflict view appears (Review Focus 2); unpublish produces `draft: true`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Admin app: publish with live build status, conflicts, unpublish, delete"`

### Task 19: Phase 1 review and the owner's first real run

**Files:** Modify `CLAUDE.md` (new section "Admin app and CMS server"), `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` (note the canvas decision), memory task file

- [ ] **Step 1:** Run everything: `node --no-warnings --test scripts/tests/*.test.mjs` and `cd admin-app && npm test && npm run e2e`. Expected: all pass; record counts.
- [ ] **Step 2:** `security-review` skill on `cms-worker/` and `admin-app/src/main/`; fix findings; list the OWASP items checked.
- [ ] **Step 3:** Screens at 960 x 640, 1280 x 820, 1920 x 1080, light and dark (Playwright screenshots under `~/.cache/mayobe-admin-shots/`, looked at); fix layout problems.
- [ ] **Step 4: Owner steps (outward-facing, one at a time with the owner):** create the GitHub App and install it on the repository; create D1 and R2; apply migrations; set secrets; `wrangler deploy` in `cms-worker/`; run `owner-invite.mjs` and its SQL; build the app with `CMS_URL` set and run it on the owner's Ubuntu machine (`npm run build && npx electron-vite preview`, installers come in Phase 6); the owner completes setup and publishes one real post. Then `node scripts/check-live.mjs` with the owner's word.
- [ ] **Step 5: Commit** `git commit -m "Admin CMS phase 1: docs and notes"`; push only with the owner's word.
