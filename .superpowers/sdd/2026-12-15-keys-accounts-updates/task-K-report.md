# Task K report: the key vault (Settings > Connections)

Branch `worktree-admin-cms`. One commit: `Admin app and CMS server: key vault (Settings > Connections)`. Nothing was pushed, deployed, applied
or sent to a real service. No new dependency was added. `PEPPER` and `TOTP_KEY` handling was not edited (the vault only DERIVES a key from
`TOTP_KEY` with HKDF, a new function `hkdfKey` in `crypto.js`).

## What was built

### Server (`cms-worker/`)
- `migrations/0019_vault.sql` (NOT applied): `vault` (sealed secrets, one step of history `prev_*`, `version`, `hint` at most 4, `forced`),
  `app_settings` (the four plain settings), `step_up` (the owner's fresh authenticator OTP, bound to one session, plus the marker of the last
  failed test). Closed CHECK lists behind the Worker's lists. Every statement is `IF NOT EXISTS`.
- `src/crypto.js`: `seal`/`unseal` take optional additional data (the NAME); `hkdfKey(TOTP_KEY, 'vault-v1')`. Old sealed values still open.
- `src/vault.js`: closed lists (7 secrets, 4 plain, 5 `NEVER` names refused with `400 kept_on_server`, unknown names `400 unknown_name`), value
  rules, `getSecret`/`getSetting` (vault row else `env[name]`), `withVault(env)`, a 30 s per-isolate cache keyed by row version and iv, put,
  delete, restore (swap with the previous one), listing (metadata only: name, set, source `vault|cloudflare|none`, hint, who, when, canRestore,
  forced, unreadable). A missing table or a failed read behaves as an empty vault.
- `src/vault-check.js`: the test of each key before saving (Resend `GET /domains` plus one real message to the owner sent with the NEW key;
  Cloudflare token verify, then the statistics read when the account is set; the comments server's `stats-day` route read like the rollup reads it;
  a Google token request from the key file or from the three sign-in values). Fixed sentences, never a value.
- `src/settings.js`: eight owner-only routes (`requireSession` with `roles: ['owner']`, then the `vault` rate bucket, 30 per 10 minutes):
  GET `/v1/settings/connections`, POST `/step-up`, PUT/DELETE `/secrets/:name`, POST `/secrets/:name/test` and `/restore`, PUT/DELETE `/plain/:name`.
  Step-up: authenticator OTP through `checkCurrent` (shares the sign-in lockout), valid 5 minutes, session-bound. A failed test is
  `422 test_failed {part, message, canSaveAnyway}`; `Save anyway` (`test: 'skip_after_fail'`) only after a failed test of the same name and value
  within 10 minutes (HMAC marker), recorded as forced and said in the notice email. Every write: audit row (`vault.put|delete|restore|plain.put|
  plain.delete`, `vault.step_up`; never a value) and an owner email notice. Found and fixed during e2e: the stand-alone test route now accepts an
  empty body of any type (a Node request with an empty body is not `null`), a real body is still checked (type, size, an object).
- Wiring: `index.js` wraps every stats route so it sees the resolved keys (kept above the route table, which stays one plain name per line);
  `stats/cron.js` reads the vault in the SAME D1 batch that takes the lease (the existing exact subrequest-count tests are unchanged);
  `stats/cf.js` `countedDb` exposes `_root`; `mail.js` reads `RESEND_API_KEY` and `MAIL_FROM` through the vault and has `keyNoticeEmail` and
  `keyTestEmail` in the one designed email family; `limits.js` has the `vault` bucket; `test/helpers.mjs`.
- `dev.mjs`: `devKeyServices` (fake Cloudflare token check, statistics read, the comments server route and Google token address). Every key test
  answers yes unless the value contains the word `invalid`; nothing leaves the computer.

### App (`admin-app/`)
- `src/shared/vault.ts` (the lists, pinned equal to the server's by a test), `src/shared/caps.ts` (`secretValue` 8192, `plainValue` 200),
  `src/main/routes.ts` (eight routes in the closed table, zod `strictObject`, only listed names, no new `window.cms` key: the generic `call`
  is used, the pinned key lists are unchanged).
- `lib/connections.ts` (pure: reads the answer and keeps only known fields and names, status words, hint, the step-up clock, the sentence
  for every refusal, the key-file check), `screens/Settings.svelte` (owner only; groups Email, Cloudflare, Comments and reads server, Google
  Search Console; a status chip per key; Change/Set, Test, Restore previous, Remove with names for a screen reader; an inline test result; the plain
  settings show their value; a "Kept on the server" card that says why), `screens/ConnectionDialog.svelte` (native dialog: authenticator OTP
  step with the "one-time password (OTP)" wording, then the value; masked, `autocomplete="off"`, Show; the Google key as a masked box plus a
  `.json` file chooser; a failed test shows the part and `Save anyway`; **the value is wiped on cancel, lock, success and destroy**).
- Menu, palette, pages (`settings` in `OWNER_ONLY`), Shell, icons, Activity labels for the six `vault.*` actions.

### Docs
`cms-worker/README.md` ("Keys in the app", and migrations now `0001` to `0019`), `CLAUDE.md` (new bullet "Key vault" and the settings list),
the spec's Part K status line, the owner's go-live checklist (`0019` in step 10; new step 21a with "which keys are managed where").

## Test results I READ
| Command | Result |
| --- | --- |
| `node --no-warnings --test scripts/tests/cms-*.test.mjs scripts/tests/stats-*.test.mjs scripts/tests/messages.test.mjs` | 782 tests, 782 pass, 0 fail (of these `cms-vault.test.mjs` is 49) |
| `cd admin-app && npx vitest run` | 78 files, 1351 tests, all pass |
| `npm run typecheck` | clean (no output after `tsc --noEmit`) |
| `CMS_URL=http://127.0.0.1:8790 npm run build` | builds; the warnings printed are in files this task did not touch (Posts.svelte a11y) and a `state_referenced_locally` note I fixed in `ConnectionDialog.svelte` |
| Playwright (one run, 12 spec files, 88 tests) | 84 passed, 1 failed, 3 did not run (see below). settings 11, team 7, first-run 3, password-earned 9, password-gated 3, password-look 11, password-reveal 14, password-squeeze 15, launch 2, shell 6, palette 3 |
| Playwright `dashboard.spec.ts -g "admin: ADMIN DASHBOARD|publisher: DASHBOARD"` | 2 passed (these carry my added "no Settings entry" assertion) |

No sign-in or OTP-window flake happened in these runs, so nothing was rerun for that reason.

**The one failure is not from this task:** `dashboard.spec.ts` "owner: the Dashboard is the first page; a failed publish ..." (the other 3 in
that serial file were skipped because of it, and I ran the admin and publisher ones alone, above). Its publish dialog says "Author must be a team
member." That rule comes from the server commit `0d7da168c` (input hardening); the editor refuses to publish a post whose author is not a team member of
the dev server (my reading of the message; I did not investigate the fixture further). I did not touch `lib/checks.ts`, `rules.ts`, `publish`, or that spec's fixture. `e2e/publish.spec.ts`
already handles this by choosing the owner as author. The dashboard spec needs the same step (not done here: out of scope).

## What `e2e/settings.spec.ts` proves (11 tests, one dev server of its own, real Electron app)
Menu entry and groups; each key's origin (`Set on the server` for the dev server's own Resend key, `Not set`); the kept names with the reason; no
value on the page; a wrong authenticator OTP refused, the right one opens the value step; masked field, Show toggle, Escape wipes the value;
a value with a space or too short is told so; a key that fails its test is not saved, `Change the value` keeps what was typed, a good one is
saved ("Set in the app", `Ends in AB12`, who and when, focus on the row, one notice email); the step-up stays open for the next key; `Save anyway`
after a failed test is recorded as forced (row note and the notice email says so); Test of a stored key; Restore previous swaps twice; Remove goes back to the server's own; a plain setting
shows its value and Remove; the Google key file from a real RSA key through the file chooser (wrong extension refused); a step-up that ran out
(rewound in the database) asks again in the same dialog with the value kept; the Resend key's real test message is sent; no value is in the page, local or
session storage, or any email; Activity names the changes; contrast (light and dark, via the shared checker) for the screen and for two dialog
states, and every button at least 44 px tall. Also added to `shell`, `team` and `dashboard` specs: admin and publisher have no Settings entry
(the owner has).

## Mutations (each must turn a test red; all restored, hashes of the changed files checked equal to before)
Server, 35 earlier (AAD removed, plaintext stored, value in an audit row, step-up skipped or never expiring, owner check removed, admin allowed,
closed list opened, cache never invalidated, delete leaves the row, restore picks the wrong version, test skipped silently, value echoed in an
error, NEVER list shortened, hint longer than 4, rate limit removed, forced save not recorded, and others): all 35 RED. Two more this segment:
- S36 stand-alone test route reads its body as before (empty bytes refused): RED (`cms-vault.test.mjs`).
- S37 a real body no longer checked for its type: RED (same test).

App, 15: M1 dialog no longer wipes on lock RED; M2 not wiped on destroy RED; M3 secret row keeps a stray `value` RED; M4 Settings not owner-only
RED (3 tests); M5 missing step-up shown as an error RED; M6 test choice accepts any text RED; M7 key cap raised RED (3 tests); M8 `PEPPER`
made editable RED (3 tests); M9 file chooser accepts any extension RED; **M10 `Save anyway` offered for every failure: first SURVIVED, so I added a
source-rule test ("offered only after a failed test, only when the server says so, asks for no new test"); now RED**; M11 audit label removed
RED; M12 value field shown in clear RED; M13 screen keeps its list on leaving RED; M14 browser autofill allowed RED; M15 step-up clock helper
missing RED. Total 52 mutations, 52 RED after M10's test was added.

## Screenshots I looked at (`~/.cache/mayobe-admin-shots/settings/`, 195 files: each state at 960 and 1280 wide, light and dark)
`settings-list` (1280 light, 960 dark), `settings-kept` (1280 light), dialogs `otp` (960 dark, wrong OTP shown), `value` (960 dark), `failed`
(960 light), `keyfile` (960 light), `remove` (1280 dark). I saw no clipping, no focus ring cut off and readable contrast; the shared contrast checker
also passed for the screen and two dialog states in both modes. The `again`, `restore`, `saved` and `start` pictures were made but not all opened.
Note: the "960" pictures come out about 1280 wide because Electron's window minimum is wider than 960 in this setup; narrower layouts of this screen
were therefore not seen.

## Not verified
- Real Resend, Cloudflare and Google answers for the tests (written from their documentation, run only against fakes); the exact shape of
  Cloudflare's token verify and GraphQL answers.
- Live D1: the vault statements, the cron's batched lease-and-vault read, and `rows_read`, ran only on Node's SQLite. Migration `0019` was not applied anywhere.
- CPU time of the vault on Workers (decrypt on a cache miss, HKDF).
- Windows and macOS; a real 200% display; a screen reader; windows narrower than the Electron minimum.
- The owner's go-live step 21a has not been followed by anyone.

## Risks and notes
- **Changing `TOTP_KEY` also makes every saved key unreadable** (the screen says so per key; set it again or Remove). Written in the README and
  the checklist. The brief required this derivation.
- The step-up lasts 5 minutes for the whole session and is not used up by a write, so a stolen unlocked session inside that window can change keys.
  The server locks a session after 1 hour of no use and the app after 15 minutes; the owner is emailed on every change.
- A forced `Save anyway` of a bad `RESEND_API_KEY` could stop the sign-in emails for new devices; its test is a real send to the owner, the
  dialog warns, and `Remove` goes back to the Cloudflare secret (one more reason to keep that secret set).
- Plain settings are validated by the same shapes the jobs use, but `MAIL_FROM` is only format-checked, not sent from.
- The dashboard spec failure above is pre-existing and will stay until its fixture picks the owner as author.
- Pre-existing uncommitted files I left alone and did not commit: `cms-worker/wrangler.jsonc` (the owner's real account id, site tag and property),
  `docs/superpowers/plans/2026-12-09-stats-phase.md`, `docs/ad-networks-*.md`, `docs/resend-key-extension-prompt.md`, `docs/stats-*.md`,
  and the rest of `.superpowers/`.
