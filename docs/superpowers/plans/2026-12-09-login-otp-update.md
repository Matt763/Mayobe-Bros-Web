# Login and OTP update (Plan 1b Tasks 2b and 2c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the admin app's sign-in in line with international practice (NIST SP 800-63B-4, OWASP ASVS 5, NCSC, WCAG 2.2) and the owner's 2026-12-09 decisions, and rename every on-screen "code" to OTP wording.

**Architecture:** Server first (Task 2b: `cms-worker/`), then the app screens (Task 2c: `admin-app/`). The step order becomes password -> authenticator OTP -> email OTP (only when needed), the session gets server-side idle and daily limits, the account lock stops being a weapon, secrets at rest get keyed hashes, and the app tells each OTP apart.

**Tech Stack:** Cloudflare Worker (plain ES modules, D1, no npm dependencies, 10 ms CPU), Electron 45 + Svelte 5 + TypeScript, node:test, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` §6.2 (as changed below) and §10. Evidence: `.superpowers/research/2026-12-09-login-otp/audit-report.md` (finding ids H-1, M-1..M-4, L-1..L-12, I-1..I-5) and `standards-report.md`.

## Owner's decisions (2026-12-09, after the audit; these override the Phase 1 plan's Global Constraints where they differ)

1. **Full sign-in once a day; email OTP only on a new computer.** Full sign-in = password + authenticator OTP. Session absolute limit **24 hours** (was 30 days). Server idle limit **1 hour**: after it, the session answers `401 {"error":"locked"}` on every route except `/v1/auth/unlock` and `/v1/auth/logout` until the password is given again (NIST §2.2.3 allows password-only reauthentication within the overall timeout). The app still locks itself after 15 minutes idle or when the computer locks. The **email OTP** is asked at a full sign-in only when the device is new, was removed, or its last email OTP is older than **30 days**; always at invite acceptance.
2. **Passkeys later** (separate plan, optional for owner and admins). Not in this plan.
3. **Names on screen** (no word "code" anywhere a person reads it: app, server messages shown in the app, emails): **email OTP** (the emailed 5 characters), **authenticator OTP** (the 6-digit number from the phone app), **backup OTPs** (the 10 one-time spares), **invitation key** (what the owner sends a new member). First mention on each screen and in each email: "one-time password (OTP)". Internal identifiers, routes, columns and error ids may keep their names, except where this plan renames an error id.

## Global Constraints

- Everything in the Phase 1 plan's Global Constraints still binds unless decision 1 to 3 or a line below changes it (Worker: no CPU-heavy work, at most 45 subrequests, no npm dependencies; wording short, no "Sorry", "Please", "!" or internals; Electron security flags and CSP unchanged; never deploy, set secrets or push without the owner).
- No live D1 database exists yet: change schemas with a new migration (`0013_login_update.sql`), no data conversion needed.
- Step order: an email OTP is generated and sent **only after** the password AND the authenticator OTP (or a backup OTP standing in for it) were accepted in this challenge. Step 1 (password alone) sends nothing.
- Account lock (H-1): per network unchanged (5 failures per 15 minutes, doubling, cap 24 h). Per account: **10** failures per 15 minutes, then waits of 15, 30, 60 minutes, **capped at 1 hour**; the account counter is cleared by a successful full sign-in; when an account lock starts, one email to the person ("Several sign-in attempts failed") within the existing alert daily cap. A refused unlock **never ends** the session; unlock has its own count: 5 wrong passwords on one session end that session. The account lock does not apply to unlock.
- Owner unlock: `POST /v1/team/:id/unlock` (owner only) clears a member's account lock, audited `lock_cleared`. Break-glass for the owner's own lost access: `node cms-worker/scripts/owner-invite.mjs --reset` prints the `wrangler d1 execute` commands that issue an owner reset invitation and clear the owner's lock (run by the owner on their machine), documented in `cms-worker/README.md`.
- Backup OTPs (M-2): 10, each **13 characters** from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (about 64 bits, NIST §4.2.1.1), shown grouped `XXXX-XXXX-XXXXX`, input upper-cased with spaces and dashes removed; stored as `HMAC-SHA-256(PEPPER, "rk:" + userId + ":" + normalized)`; single use.
- Invitation keys: **16 characters** from the same alphabet (about 79 bits), stored as `HMAC-SHA-256(PEPPER, "inv:" + normalized)`; invite step 1 goes through the per-network lockout (L-10).
- Authenticator OTP: RFC 6238 as before (SHA-1, 6 digits, 30 s, ±1 step), accepted once. Errors are told apart: `totp_wrong`, `totp_used` (already used in this window), `email_otp_wrong`, `email_otp_expired`, `backup_wrong` (renames of `code_wrong` / `code_expired`; `code_needed` becomes `otp_needed` with `need: {totp, email}` and `stage`).
- Email OTP rules unchanged otherwise: 5 characters, 10 minutes, single use, 5 wrong tries kill it, a new one at most every 60 s and 5 an hour per person; a backup OTP may stand in for the email OTP only after a real, temporary mail failure in the last 10 minutes (and `E_UNKNOWN` no longer opens that door: only the transient Cloudflare send errors listed in `mail.js`) (L-4).
- Email OTP message: subject **"Your Mayobe Bros Admin one-time password (OTP)"** (the OTP is never in the subject); body: the OTP, "It expires in 10 minutes.", device name and time, "Never share this OTP. Mayobe Bros never asks for it.", "If this was not you, change your password." No link. Invite acceptance uses the same mail with "to accept your invitation" (L-2).
- Security notices (L-11), each an email to the person (and to the owner when the person is not the owner), within the existing alert cap: password changed, authenticator changed, backup OTPs renewed, a backup OTP used (with how many are left), account lock started. Each says "If this was not you, ..." with the next step.
- App OTP fields (M-4, L-7, WCAG 2.2 SC 3.3.8): one field per OTP (no split boxes), paste allowed, `autocomplete="one-time-code"`, authenticator `inputmode="numeric"`, email OTP `autocapitalize="characters"` `spellcheck="false"`, spaces and dashes stripped, case ignored. Each step shows its own heading, icon and error. The email step names the masked address (`m•••@g•••.com`), the expiry and the resend wait as `m:ss`; the hourly cap reads "Next email OTP in N min". A wrong authenticator OTP adds "Check that the time on your phone is set automatically."
- Password fields (L-6): show/hide button (`aria-pressed`, label "Show password"), a Caps Lock note, `autocomplete` `current-password` / `new-password`; an invite-form error keeps what was typed.
- No user-visible "code" / "codes" left (test-enforced, see Task 2c Step 1).

## Review Focus

1. Two computers signing in within the same 30 s: the second gets `totp_used` and the app says to wait for the next authenticator OTP, without costing more than one lockout try.
2. A stolen password alone (step 1 repeated): no email is sent, no email slot or CMS daily cap is used, and the person can still sign in.
3. An attacker hammering the owner's public address from many networks: the owner, on a known device with the right password and authenticator OTP, is refused at most 1 hour, gets one email about it, and an open app never signs out because of it.
4. A session idle 61 minutes: every route but unlock/logout answers `locked`; unlock with the password restores it; at 24 h after the full sign-in nothing but a full sign-in works.
5. Someone who lost their phone: signs in with password + backup OTP (+ email OTP when the device is new), then sets up a new authenticator in Account & Security, and receives the "authenticator changed" notice.

---

### Task 2b: Server (cms-worker)

**Files:**
- Create: `cms-worker/migrations/0013_login_update.sql` (device `email_ok_at`, session `full_at` / unlock fail count, recovery and invite hash columns as needed)
- Modify: `cms-worker/src/{login.js, challenge.js, lockout.js, session.js, mail.js, devices.js, profile.js, auth.js, team.js, index.js}`, `cms-worker/scripts/owner-invite.mjs`, `cms-worker/README.md`, `cms-worker/dev.mjs` (only if outputs change)
- Test: `scripts/tests/cms-{auth,mailcode,devices,account,team,profile,crypto}.test.mjs` (update to the new ids), new `scripts/tests/cms-login-update.test.mjs`

**Interfaces (Produces, for Task 2c):**
- `POST /v1/auth/login` stages. Body `{email, key, deviceId, deviceName, challenge?, totp?, backup?, emailOtp?}`.
  - Wrong key or unknown email: `401 sign_in_failed` (unchanged, same timing path).
  - Right key, no second step yet: `401 {error:"otp_needed", challenge, stage:"totp", need:{totp:true, email:<bool, known now>}}`; nothing is emailed.
  - Right authenticator OTP (or backup) and the device needs an email OTP: the email is sent now; `401 {error:"otp_needed", challenge, stage:"email", maskedEmail, expiresIn:600, resendIn}`; `429 otp_wait {retryAfter, hourly:<bool>}` when no new email OTP may go out; `503 mail_unavailable {backupAllowed:true}` when it cannot be sent.
  - Wrong second step: `401 totp_wrong | totp_used | backup_wrong | email_otp_wrong | email_otp_expired` (each counted once; `totp_used` and `email_otp_expired` are not counted).
  - Done: `200` as today (token, me), plus `fullUntil` (ms epoch, full sign-in + 24 h).
- `POST /v1/auth/login/resend {challenge}` -> new email OTP under the existing send rules (or keep the current resend mechanism; Task 2c only needs `resendIn`, `hourly`).
- `POST /v1/auth/unlock {key}`: `200`, or `401 {error:"unlock_failed", left}`; at 0 left the session ends (`401 session_ended`). Never answers `locked`/`429` because of the account lock.
- Any route on an idle (> 1 h) session: `401 {error:"locked"}`; past 24 h after full sign-in: `401 {error:"session_ended", reason:"daily"}`.
- `POST /v1/team/:id/unlock` (owner): `200 {ok:true}`.
- `POST /v1/me/totp/start` accepts `{key, backup}` or `{key, totp}` (lost phone path; already accepted by `profile.js:62`), finish sends the "authenticator changed" notice.
- `GET /v1/me` adds `backupLeft` (number of unused backup OTPs).

- [ ] **Step 1: Write failing tests** in `cms-login-update.test.mjs`: `step 1 sends no email` (outbox empty, email slots untouched after 3 right-password step-1 calls); `email OTP only after authenticator OTP on a new device`; `known device within 30 days needs no email OTP`; `device older than 30 days needs email OTP`; `totp_used on a reused authenticator OTP, not counted`; `account lock caps at 3600 s and clears on success`; `account lock emails the person once`; `unlock ignores the account lock and ends the session after 5 wrong passwords`; `idle 61 min answers locked, unlock restores`; `24 h after full sign-in answers session_ended daily`; `owner clears a member lock, audited`; `backup OTP is 13 characters and stored keyed (row holds no plain SHA-256 of it)`; `invitation key 16 characters, keyed, step 1 throttled per network`; `E_UNKNOWN does not open the backup door for the email OTP`; `OTP email subject and body lines` (exact subject, has "expires in 10 minutes", "Never share", no `http`, no OTP in the subject); `security notices` (password changed, authenticator changed, backup OTPs renewed, backup OTP used with count, lock started). Update existing tests to the renamed ids.
- [ ] **Step 2: Run** `export PATH=$HOME/tools/node/bin:$PATH; node --no-warnings --test scripts/tests/cms-*.test.mjs` -> new tests FAIL.
- [ ] **Step 3: Implement** the migration, stage order in `login.js`/`challenge.js`, lock changes in `lockout.js` (account cap 3600 s, 10 tries, clear on success, unlock exempt), session limits in `session.js` (`seen_at` idle 3600 s, `full_at` + 86400 s), keyed hashes in `profile.js`/`auth.js`/`team.js`, mail wording and notices in `mail.js`/`devices.js`, owner unlock route in `team.js`/`index.js`, `owner-invite.mjs --reset`, README "Lost access (owner)" section with the commands.
- [ ] **Step 4: Run** the same command -> all PASS (report the count).
- [ ] **Step 5: Commit** the files by name: `CMS server: sign-in order password, authenticator OTP, email OTP on new devices; daily and idle limits; account lock capped at 1 hour; keyed backup OTPs and invitation keys; security notices`.

### Task 2c: App (admin-app)

**Files:**
- Modify: `admin-app/src/main/{api.ts, routes.ts, idle.ts}` (new stages, `locked` / `session_ended` handling, resend, team unlock, totp start with backup), `admin-app/src/renderer/screens/{SignIn.svelte, CodeStep.svelte (may be renamed OtpStep.svelte), Unlock.svelte, Setup.svelte, Account.svelte, Team.svelte}`, `screens/setup/{PhoneStep,RecoveryStep,ProfileStep}.svelte`, `lib/forms.ts`, new `lib/otp.ts` (normalise, mask, format wait)
- Test: `admin-app/test/{forms,otp,wording}.test.ts`, `admin-app/e2e/{signin,setup,team,account}.spec.ts` (whichever hold the flows; add `login-otp.spec.ts` for the new stages)

**Interfaces:** Consumes Task 2b's routes and error ids above. Produces nothing for later tasks except the wording rule.

- [ ] **Step 1: Write failing tests.** `wording.test.ts`: scan every `.svelte` file's text nodes and attribute values (`aria-label`, `placeholder`, `title`, `label`) under `src/renderer`, every user message in `lib/forms.ts`, and `cms-worker/src/mail.js` strings, for `/\bcodes?\b/i` -> none (allow-list only identifiers inside `{...}` expressions and CSS). `otp.test.ts`: `normalise(" ab-c 23 ")` -> `"ABC23"`; `maskEmail("mclean@gmail.com")` -> `"m•••@g•••.com"`; `formatWait(42)` -> `"0:42"`, `formatWait(2220)` -> `"37 min"`; ambiguous characters message for an email OTP holding 0, O, 1, I or L -> "An email OTP never contains 0, O, 1, I or L." (L-8). e2e `login-otp.spec.ts`: password -> authenticator step (heading "Authenticator OTP", field `autocomplete="one-time-code"`, `inputmode="numeric"`) -> email step only for a new device (masked address, "Resend in m:ss"); known device skips the email step; `totp_used` message; paste of `"123 456"` works; show-password toggle; lost phone: backup OTP path then "Set up a new authenticator" in Account & Security; owner unlocks a member from Team.
- [ ] **Step 2: Run** `cd admin-app && npx vitest run` and the new spec -> FAIL.
- [ ] **Step 3: Implement** the stages and screens to the Global Constraints' wording and field rules; "Backup OTPs left: N" in Account & Security (warning at 3 or fewer); invite form keeps its values on error; fix L-9 (wait text) and L-12 (wording) items; idle lock and `session_ended` reasons ("Signed out after 24 hours. Sign in again.").
- [ ] **Step 4: Run** `npx vitest run`, `npm run typecheck`, `npm run build`, the touched e2e specs, then the full e2e once -> PASS. Look at screenshots of each sign-in stage in owner light and dark (`~/.cache/mayobe-admin-shots/2c/`).
- [ ] **Step 5: Commit** by name: `Admin app: sign-in stages with authenticator OTP then email OTP, OTP wording, lost-phone setup, owner unlock, password field help`.
