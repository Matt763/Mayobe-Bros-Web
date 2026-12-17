# Task A report: account and team management (2026-12-15)

Built and tested locally. Nothing was pushed, deployed, applied (no migration run on any real database) or sent to a real service. Tests use example.com and dev.local only.

## What was built

Server (`cms-worker/`)
- Migration `0020_account_changes.sql`: table `email_changes` (one pending request per person, foreign key to users with cascade, `tries` 0 to 5). All statements IF NOT EXISTS.
- `src/account.js`: `POST /v1/me/step-up` (any role, writes the vault's `step_up` window), `PUT /v1/me/username`, `POST /v1/me/email` and `/confirm`, `POST /v1/me/authenticator/reset` and `/confirm`, `POST /v1/me/sessions/end-others`, `PATCH /v1/team/:id/identity`, `POST /v1/team/:id/authenticator/reset`, `DELETE /v1/team/:id`.
- `src/owner-guard.js` (`NOT_LAST_OWNER`, inside the SQL of every statement that could remove an owner; also added to the role and active updates in `team.js`).
- Team list adds `deviceCount` (devices not removed) next to `lastSeen`.
- Notice emails and the email-change OTP email in `mail.js` (fixed wording, no addresses or values), new budgets in `limits.js`, `profile.js` exports and `startPending()` reused for the authenticator reset.
- A taken address on a self-service email change answers exactly like a success, sends nothing, and shows only in the owner's audit.

App (`admin-app/`)
- `routes.ts`: ten new closed routes (`me.stepUp`, `me.username`, `me.email`, `me.emailConfirm`, `me.authenticatorReset`, `me.authenticatorConfirm`, `me.endOthers`, `team.identity`, `team.authenticatorReset`, `team.delete`); `window.cms` keys unchanged (all through `call`). `api.ts` renews the remembered sign-in name after a username or email change.
- `lib/account.ts` (wording, error mapping, rules), `StepUpDialog.svelte` ("Confirm it is you"), `Account.svelte` (Sign-in name, Email with OTP step, Set up a new authenticator now through the reset route with new QR and backup OTPs shown once, Sign out everywhere else), `Team.svelte` (Computers column, Edit details with consequences, Reset authenticator, Delete with typed name and a stated reason when not allowed), `PhoneStep.svelte` takes `confirmRoute`, Activity labels for the new audit actions, `serverErrors`-style mapping in `accountMessage`.
- Typed passwords, OTPs and the seed are dropped on cancel, lock and leaving the screen.
- `cms-worker/dev.mjs` needed no change: the existing fake mail outbox already shows the email OTP and the new flows ran end to end against it.

Docs: `cms-worker/README.md` ("Accounts and team"), `CLAUDE.md` bullet, go-live checklist step 21b (and migration 0020 in step 10), spec Part A status line.

## Counts read (output read, not assumed)

- Server: `node --no-warnings --test scripts/tests/cms-*.test.mjs scripts/tests/stats-*.test.mjs scripts/tests/messages.test.mjs`: tests 825, pass 825, fail 0, skipped 0 (`cms-accounts.test.mjs` is 25 tests).
- App: `npx vitest run`: 80 files, 1379 tests passed. `npm run typecheck`: clean. `npm run build`: built.
- Playwright `e2e/accounts.spec.ts`: 7 of 7 passed (also 7 of 7 on the final run).
- Playwright, one run of accounts, settings, team, dashboard, first-run, password-*, launch, shell and palette: 96 tests, 96 passed (14.2 minutes), no rerun needed in that run.

## Mutations (each must turn a test red)

32 mutations, all red in the end. First pass: 26 red of 30; 4 survivors were fixed by strengthening tests, then re-run red.
Server: step-up removed from each of the five routes; 5 tries become 50; 10 minutes become 100; taken address no longer silent; end-others ends only the current session; last-owner guard off; delete allowed without the deactivated check (route) and without it in the SQL (new race test with a switch-on between check and delete); device count counts removed computers (list and single member); pending email change not cascading; owner danger budget and email-change budget unlimited; owner can be a target of a member route; admin may use owner routes.
App: username route with the wrong method; delete route with the wrong method; identity edit accepts an empty body; delete-name match inverted; delete offered for an active member; step-up recognised on the wrong status; has_work sentence lost; Activity loses the delete label; Account keeps secrets on close; cancelled step-up keeps the password; step-up dialog keeps the OTP after a try; Team keeps the typed name on a lock; email OTP kept after confirm.

## Screenshots looked at

`~/.cache/mayobe-admin-shots/accounts/` (960 and 1280, light and dark): account, username-done, email-otp, email-done, step-up-wrong, others-dialog, authenticator-qr, authenticator-backup, team-edit, team-reset-authenticator, team-delete. I looked at account (1280 light), step-up-wrong (960 dark), team-edit (1280 dark), team-delete (960 dark) and email-otp (960 light). Fixes from looking: the blocked Delete button looked as active as an allowed one, so `aria-disabled` buttons in Team are dimmed with a not-allowed cursor; two shots were taken scrolled to the wrong card, so the spec now scrolls the card into view first (those two were not re-read after that change). Not every one of the 44 pictures was read.

## Unverified and risks

- Nothing ran against real Cloudflare D1, Resend or Workers: the migration was run on the node:sqlite shim with foreign keys on; the one-statement last-owner guard and the delete batch were tested with two simultaneous requests and a proxy that switches the member on between check and delete, not under real D1 concurrency.
- The new notice emails were rendered and linted, not sent. Contrast of the new sections and dialogs was looked at, not measured by the contrast checker (no new look spec).
- Checked on Linux only (Windows, macOS, real 200% display not tried).
- One flake seen: during repeated runs the first test of `accounts.spec.ts` once showed "Username or password is incorrect" at sign-in (twice in a row, then passed on the next runs without any change); cause not found. It did not fail in the final runs.
- Playwright needs `aria-disabled` buttons clicked with `force: true` (Delete and the dialog's Delete account use `aria-disabled`, not `disabled`, so they stay focusable and explain themselves).
- The authenticator reset in Account now calls `/v1/me/authenticator/reset` instead of `/v1/me/totp/start`; existing screens and tests that used `totp/start` for the same flow were switched, `totp/start` itself is unchanged for first setup.
- Delete clears actor ids from audit rows and `saved_by` of draft versions so the rows stay; the Activity list then shows "No one signed in" for them.
