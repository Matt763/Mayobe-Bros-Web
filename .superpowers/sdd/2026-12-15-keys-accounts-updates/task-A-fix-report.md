# Task A fix report (fix round after task-A-review.md)

One commit on top of `ab53f3415`. Nothing pushed, deployed, applied or sent.

## What changed

- **I1 mail budget.** Notices and email OTPs from the account routes have their own budget (`MAIL_BUDGET` in `cms-worker/src/account.js`): 3 notices an hour and 10 a day per person, 10 email OTPs a day per person, 100 account mails a day in all, counted before the shared 200/day pool is touched. Past a budget the action still works, the notice is skipped and audited `account.notice_skipped`; an OTP past its budget is `503 mail_unavailable`. A notice is sent from end-others only when something was ended.
- **I2 delete checks the live site.** `has_work` now also covers a draft the app published that names the member as author, any post file naming them (deployed `data/post-index.json` field `u`, or the files read in one blob query when the index is older; `postAuthors` in `catalog.js`), a `site.config.json` author entry (name, email, author_slug) and the default author. Unreadable site: `503 catalog_unavailable` or `503 index_stale`, nothing deleted, the proof is not used up. `scripts/lib/post-index.mjs` now writes `u`.
- **I3 owner email change for a member.** Same confirmed rule as self-service. The email goes alone; the OTP goes to the NEW address only (fixed text, no member name); the OWNER types the OTP the member reads out (`POST /v1/team/:id/email/confirm`); only then the email changes, all the member's sessions end and the OLD address is told. A typo address gets one OTP and nothing else (tested: a reset still goes to the old address).
- **M1** taken and free address give identical status, body and headers and identical DB statements up to the mail step (decoy row, same budget spend). Test compares the statement lists via `spyDb`. Timing of the mail call cannot be hidden (documented).
- **M2** owner name edit uses the invitation rules (team words, look-alikes, mixed script, site authors, other members). The review's three proofs are tests.
- **M3** `actor_label` ("Name (username)") is written into the member's audit rows before delete; Activity shows it.
- **M4** route-level test with two owners asking at once and an interleaved write inside the batch. See honest note below.
- **M5** wrong-OTP counter is one bounded `UPDATE ... WHERE tries < 5 RETURNING`; 10 parallel wrong guesses never pass 5.
- **M6** confirm is a single `DELETE ... RETURNING`; three parallel right OTPs give one 200, one audit row, one notice.
- **M7** `purgeAccount` (daily housekeeping, 03:00 UTC) removes expired `email_changes` and old proofs; cron test included.
- **M8** email start, authenticator reset and delete each need their own single-use proof (`POST /v1/me/step-up {otp, purpose}`, table `step_up_once`, 2 minutes, bound to the session). The sign-in name and the owner's name/username edit keep the shared 5-minute window. App dialogs, tests and docs updated.
- **M9** one honest sentence in the README (shared lockout counter, anyone holding a session can lock the account).
- **M10** tests for N17 (OTP bound to the user), I1, I2 and both races.
- **M11** usernames compare with separators and look-alikes folded (`usernameSkeleton`, `username-db.js`, invitations, first run, own change, owner edit) plus the unique index `users_username_fold` in 0020. Trusted devices stay after an email change and are marked untrusted after an owner authenticator reset. A failed OTP mail is `503 mail_unavailable` and leaves no pending row.
- Other: removed the unused `email_new` notice; the README 0018 rollback block drops `users_username_fold` first; the dev server (`cms-worker/dev.mjs`) writes a post index with `u` from the local posts; audit labels for `team.email` and `account.notice_skipped`.
- App: `StepUpDialog` takes a `purpose`; Account asks `email`; Team asks `authreset`, `delete`, `email`; Team has an "OTP from the new address" form; routes table adds `team.emailConfirm` and the optional `purpose`. A page "Delete" button that is only advised against no longer dims below 4.5:1 (dashed edge instead).

## Tests run and read

- Server: `node --no-warnings --test scripts/tests/cms-*.test.mjs scripts/tests/stats-*.test.mjs scripts/tests/messages.test.mjs`: 842 of 842 pass (`cms-accounts.test.mjs` is 42 tests).
- App: vitest `Test Files 80 passed (80)`, `Tests 1381 passed (1381)`; `npm run typecheck` clean; `npm run build` clean.
- Playwright (accounts, settings, team, dashboard, first-run, password-*, launch, shell, palette): 96 of 96 passed in one run (15.2 min). After that, contrast checks were added to `accounts.spec.ts` and the accounts file was re-run alone: 7 of 7 passed. A first run of the new contrast checks failed twice and was fixed (the dimmed page Delete button at 3.03:1, fixed in CSS; the dimmed "Delete account" button was measured with the name typed). No flake was seen.
- Mutations (each made one change, ran the suite, restored): 24 mutations, all caught (RED): notice hourly budget, account-wide share, skipped notice not audited, OTP daily budget, post authors not checked, catalog failure fails open, admin-published draft author, owner email applied at once, sessions not ended on email change, decoy skips the budget, actor_label not written, non-atomic OTP counter, confirm not single use, step_up_once not purged, proof never expires, proof not single use, OTP hash not bound to user, devices stay trusted after authenticator reset, username fold removed, app dialog ignores purpose, and others. Three first survived or did not match (decoy budget, draft author selector, fold regex) and were fixed by a new test or a corrected mutation.
- Contrast (`e2e/support/contrast.ts`, light and dark): Account page with the owner role, Team Edit details, the OTP-from-new-address form, the Delete dialog (name typed), and the Reset authenticator dialog all pass at their minimums.
- Screenshots looked at: Team Edit details (light) and the Delete dialog (dark), in `~/.cache/mayobe-admin-shots/accounts/`. The "OTP from the new address" picture was not found in that folder, so it was not looked at.

## Honest notes and unverified

- **M4:** `NOT_LAST_OWNER` is redundant with the `role != 'owner'` clause and `member()`'s 403 for owners, so no route can reach it and removing it alone cannot turn a route test red. The route test proves no owner is ever a target (also with two owners at once and a member promoted mid-request) and a statement-level assertion pins the guard text; this is stated, not hidden. Real D1 concurrency was not tested.
- **Deploy needs:** the site must be rebuilt and pushed once so the deployed `data/post-index.json` carries `u`; until then delete reads files one by one and answers `503 index_stale` if more than 40 changed. Owner applies 0019 and 0020 first (0020 changed; it is idempotent, so a copy that already ran it needs the new table/index added by running it again).
- The notice budget is per acting person, so an owner doing several member actions in one hour sees later notices skipped (audited); the e2e reflects that.
- Not verified live: real Resend sending, D1, the mail call timing difference between a free and a taken address, Windows/macOS, a real screen reader.
- The first-version spec edit was committed with this commit (one-line Part A status). `cms-worker/wrangler.jsonc` and `docs/superpowers/plans/2026-12-09-stats-phase.md` were left uncommitted.
