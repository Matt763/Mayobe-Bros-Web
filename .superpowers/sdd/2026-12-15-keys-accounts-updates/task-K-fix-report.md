# Task K fix round: report

Applies the independent review (`task-K-review.md`: 0 Critical, 2 Important, 11 Minor) as one commit on top of 45b5adae4.

## What changed, per finding
- **I1** A test that carries a value (stand-alone, and the pre-save test inside PUT) needs a fresh step-up. Tests have their own budget: `vaulttest` 5 per 10 minutes and `vaultday` 30 a day per owner, 429 with Retry-After. The Resend test no longer draws on the shared 200/day mail budget. The review's attack script is a test.
- **I2** Save anyway only after part `connection` or `limit` (could not reach, timeout, provider rate limit). The server decides (`canSaveAnyway`); a refusal clears an earlier marker; the app shows a plain sentence and no Save anyway for a refusal. README "Lost access" and checklist 21a carry the out-of-band `DELETE FROM vault` / app_settings commands.
- **M1** raw and escaped bidi/format/control characters refused in every key-file string; **M2** restore is compare-and-set (409 changed); **M3** restore keeps `forced`, delete drops the previous value (documented); **M4** `redirect: 'manual'` on test fetches and mail, a 3xx is a failure; **M5** AAD = name + version (rollback opens nothing); **M6** one warning per isolate per minute, truthful source display, banner when the vault cannot be read, README note that the old wrangler secret stays valid until deleted; **M7** clipboard line in the dialog; **M8** Google token cache reset on put/delete/restore; **M10** `safeEqual`; **M11** cache key independent of the D1 binding object; **M12** hint only for values of 24+ characters. M9 not requested, not changed.
- `admin-app/e2e/dashboard.spec.ts` fixture now selects the owner as Author before Update; the server rule is unchanged.
- Migration 0019 was edited in place (`prev_version`, `prev_forced`); it was never applied.

## Tests read
- `cms-*`, `stats-*`, `messages`: 800 tests, 800 pass. `cms-vault.test.mjs`: 67 of 67.
- Vitest: 79 files, 1364 tests pass. Typecheck clean. Build OK.
- Playwright: settings 12/12; dashboard, team, first-run, launch, shell, palette, password-earned/gated/look/reveal/squeeze: 77/77. No account spec file exists. `packaged` was NOT run (needs a packaged build).
- Mutations: 28 server (F1-F28) and 6 app (A1-A6); every one turned a test red. Four first survived (F14, F16, F22, F-M8 setup) and got tests.

## Screenshots
`~/.cache/mayobe-admin-shots/settings-fix/` (dialog failed, save-anyway, value, unreadable, others; 960 and 1280, light and dark). I opened failed, value (dark) and unreadable: no clipping, contrast fine. The "960" shots were about 1280 wide.

## Unverified and limits
Real Resend, Cloudflare and Google answers; live D1 and the edited migration 0019; Workers CPU and binding behaviour; Windows, macOS, screen reader; real clipboard behaviour. Other isolates may keep an old Google token up to an hour. The step-up stays valid 5 minutes per session; the owner is emailed on every change.
