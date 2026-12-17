# Task PK report: passkeys (server and app)

Two commits: `dc35153b8` (server half) and the app commit "Admin app: passkey screens (sign-in QR with number matching, Account and Team passkeys), dev authenticator and browser tests".

## Built
- Server (commit 1): own ES256 verifier (`passkey.js`), routes (`passkey-routes.js`), guard (`passkey-guard.js`), browser page (`passkey-page.js`), migration `0021_passkeys.sql`.
- App main: `passkey` IPC channel (ops available, begin, poll, deviceOtp, cancel), `passkey.*` and team routes; the poll secret stays in main. `begin` now also passes the device label and "who asked".
- App screens: `PasskeySignIn.svelte` (QR, copyable link, 6-digit number in large type, who is asking, 2-minute countdown, Cancel, Signed in / Timed out / Not approved, email OTP step for a new computer with "Send it again" for the one-a-minute throttle), `PasskeysCard.svelte` (Account: list, add with name, password and step-up, rename and remove with a fresh step-up, honest sentence, "Not available yet" when off), `TeamPasskeys.svelte` (Team > Manage: list and remove), `ui/PasskeyPair.svelte`, `lib/passkeys.ts`.
- Dev: `node cms-worker/dev.mjs --passkeys` (sets `PASSKEY_RP_ID`, `PASSKEY_ORIGIN`, `PASSKEY_ALLOW_LOCALHOST`).

## Server changes (commit 1, all of them)
- A: the team passkey route cannot touch the owner's own passkeys (no self-removal).
- B, C: coordinator findings fixed (recovery paths and notice-first behaviour; see README "Passkeys").
- I1 to I5, M1 to M8: review items (adding uses the same number matching as sign-in; recovery paths end passkeys in the same batch; own-password/authenticator change keeps passkeys and sends `passkeys_remain`; alerts sent before commit, `503 notice_unavailable`; rename needs its own single-use proof; passkey sign-in not held back by the password backoff; high-S signatures normalised; public-suffix RP IDs refused; begin limits; reload/Cancel behaviour; stranded credentials after an RP ID change marked "needs adding again").
- Not implemented: the "recovery is not atomic" mutation (the recovery already runs in one batch, so there is nothing to mutate).

## Deviation
No fake authenticator in `cms-worker/dev.mjs`. The ceremony is performed by a real Chromium page with a CDP virtual authenticator (resident key, user verification) in `admin-app/e2e/passkey.spec.ts`. It exercises the real page, real CSP and real verifier.

## Results read
- `node --test cms-*, stats-*, messages`: 907 tests, 907 pass, 0 fail.
- Server passkey mutations (`scripts/tools/passkey-mutations.mjs`): 80 of 80 turn a test red.
- App mutations (`scripts/tools/passkey-app-mutations.mjs`): 22 of 22 (after adding two tests and fixing one MISSING anchor and two survivors).
- `admin-app` vitest: 82 files, 1394 of 1394 pass. Typecheck clean. Build clean.
- Playwright `passkey.spec.ts`: 8 of 8 passed (4.9 min) with the earlier layout; the first run had one Team contrast failure (heading assumption) that was fixed. Wording test failure ("one-time password (OTP)" at first mention) was fixed in `PasskeySignIn.svelte`.
- Screenshots at 960 and 1280, light and dark (`~/.cache/mayobe-admin-shots/passkey/`) were looked at. The sign-in card was narrow and wrapped the number; fixed with a wider card and a container query. Account add-pairing and list views are fine.
- Wider Playwright set (accounts, settings, team, first-run, password-*, launch, shell, palette): 92 of 92 passed (13.6 min), no flake rerun needed.

## Unverified
Real phones, Windows Hello, Touch ID, Chrome's phone QR flow, the stable production host, migration 0021 on real D1, deploy. `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` are not in `wrangler.jsonc` (it holds the owner's uncommitted edits); README and checklist step 21c say to add them.
