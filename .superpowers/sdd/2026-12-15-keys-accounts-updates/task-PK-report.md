# Task PK report: passkeys (partial)

## Built
- Server: `cms-worker/src/passkey.js` (own ES256 verifier, strict CBOR/DER, attestation none, UP+UV, counter rule), `passkey-routes.js` (pairing sign-in with number matching, registration, list/rename/remove, owner view/remove, new-device email OTP step, critical-notice fail-closed notices using `CRITICAL_CAP` from account.js, 503 `notice_unavailable`), `passkey-page.js` (browser page, strict CSP, no inline code), migration `0021_passkeys.sql`, four notice kinds in `mail.js`, 14 route rows and the 03:00 UTC purge in `index.js`, `finish` exported from `login.js`.
- App (main only): routes `passkey.*` and `team.passkeys|removePasskey` in `routes.ts`, `X-Poll` header handling in `api.ts`, `notice_unavailable` and passkey sentences in `serverErrors.ts`.
- Tests: `scripts/tests/cms-passkey.test.mjs` (44, all pass), `scripts/tools/passkey-mutations.mjs` (51 of 51 mutations turn it red), `admin-app/test/passkeyErrors.test.ts`, `routes.test.ts` updated.
- Docs: cms-worker README, CLAUDE.md bullet, go-live step 21c, spec status.

## Results read
- node: cms-*, stats-*, messages tests: 888 pass, 0 fail.
- admin-app vitest: 81 files, 1383 tests pass. Typecheck clean.

## NOT done
- SignIn QR screen, Account passkeys section, Team manage view (renderer, preload and IPC surface).
- Playwright page tests with the CDP virtual authenticator, app e2e, contrast checks, screenshots.
- Fake authenticator in `cms-worker/dev.mjs`; `PASSKEY_*` vars not added to `wrangler.jsonc` (the file holds the owner's uncommitted edits; README and checklist say to add them).
- Admin-app build not run.

## Unverified
Real phones, Windows Hello, Touch ID, Chrome hybrid QR, the stable host, live D1/deploy.
