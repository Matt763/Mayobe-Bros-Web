# Admin app: keys in the app, account and team management, updates for everyone (design, 2026-12-15)

Owner's request (2026-12-15): (1) manage my own account and my other users in the app's settings; (2) change the API keys
directly in the app, and the change reaches every app at once; (3) when the app is updated every user, anywhere in the world,
receives the update. Three parts, built and reviewed one after the other: **K** (keys), **A** (accounts), **U** (updates).
Nothing here is deployed by the agents: migrations, secrets, Worker deploys, tags and pushes are the owner's.

## Why "global" is free for keys
The apps never hold a key. They talk to ONE Worker (`mayobe-cms`) and the Worker holds every key. So a key changed on the
server reaches every user's app on the next request; no app update is needed. The work is only: let the owner change a key
at runtime without `wrangler secret put`, safely.

## Part K: the key vault (server + app screen "Settings > Connections")
**Status (2026-12-15): built and tested locally, NOT deployed.** Server: migration `0019_vault.sql`, `src/vault.js`, `vault-check.js`, `settings.js`, the notice
and test emails in `mail.js`. App: Settings > Connections (owner only). Not applied or deployed by the agents; nothing was run against real Resend,
Cloudflare or Google. See `cms-worker/README.md` "Keys in the app" and the go-live checklist step 21a.
**Fix round (2026-12-15, after the independent review):** a test that carries a value needs a fresh step-up and has its own budget (5 per 10 minutes, 30 a day); Save anyway only after could-not-reach, timeout or provider rate limit, decided by the server; AAD is name plus version; restore is compare-and-set and keeps the forced mark; no redirects on outbound tests; one warning a minute and a banner when the vault cannot be read; the Google token cache is reset on a key change; a hint only for tokens of 24+ characters; out-of-band recovery in the README.
Closed list of managed names (a name outside it is refused): `RESEND_API_KEY`, `CF_API_TOKEN`, `ENGAGE_ADMIN_TOKEN`,
`GOOGLE_SA_KEY`, and the three Search Console sign-in values `GOOGLE_GSC_CLIENT`, `GOOGLE_GSC_SECRET`, `GOOGLE_GSC_REFRESH`.
Plain settings (not secret; same screen, own section): `CF_ACCOUNT_ID`, `CWA_SITE_TAG`, `GSC_PROPERTY`, `MAIL_FROM`.
**Never managed in the app (they are the root of trust and stay `wrangler secret`s):** `PEPPER`, `TOTP_KEY`, `GH_APP_ID`,
`GH_APP_KEY`, `GH_INSTALLATION_ID`. Saying why on screen is part of the work ("kept on the server, not changeable here").

- **Storage:** D1 table `vault` (migration `0019`): `name` PK, `ciphertext`, `iv`, `version`, `prev_ciphertext`, `prev_iv`,
  `updated_by`, `updated_at`, `hint` (last 4 characters for single-line tokens, empty for JSON). Encryption: AES-256-GCM through the
  existing `seal()`/`unseal()` in `cms-worker/src/crypto.js` with a key derived by HKDF from `TOTP_KEY` with its own label
  (`vault-v1`), the NAME bound as additional data so a ciphertext cannot be moved to another name. A database copy alone shows
  nothing. `plain` settings live in `app_settings` (same migration), not encrypted.
- **Resolution:** `getSecret(env, name)` = vault row if present, else `env[name]` (the Cloudflare secret keeps working;
  deleting the row goes back to it). Cached in the isolate for 30 seconds (a change is live everywhere within that); the cache
  is keyed by `version`. Every existing reader (`mail.js` RESEND, `stats/cf.js`, `stats/rollup.js`, `stats/routes.js`,
  `stats/google.js`) goes through it. The stats cron's one-budget accounting must count the vault's D1 reads.
- **Who and how:** owner only (server-enforced). Write, delete and restore need a **fresh authenticator OTP** typed in the dialog
  (`step-up`, valid 5 minutes, bound to the session; no authenticator on, no write). Values are **write-only**: no route ever returns a
  value; the screen shows "Set", the hint, who and when. Rate-limited; body capped; control and bidi characters refused; the value
  never reaches a log, an error message, an audit row or a response.
- **Test before save:** each key has a harmless check the server runs with the NEW value before storing (Resend `GET /domains`; Cloudflare
  token verify; Google: a token request from the service account or the sign-in trio; engage admin token: the engage admin route).
  A failing check refuses the save and says which part failed in plain words; "Save anyway" exists only after a failed check and
  records that it was forced.
- **Safety nets:** the previous value is kept one step ("Restore previous"); an email notice goes to the owner on every change
  ("A key was changed", never the value); every action is an audit row (name, action, who; no value); a change of
  `RESEND_API_KEY` is the riskiest (email OTP for new devices depends on it) so its test is a real send to the owner's own address.
- **Not in scope:** showing a key back, sharing a key, per-user keys, editing `PEPPER`/`TOTP_KEY`.

## Part A: accounts and team (server + the Account and Team screens)
**Status (2026-12-15): built, reviewed and fixed locally (fix round after `task-A-review.md`: own mail budget, delete checks live posts, owner email change confirmed by OTP, single-use proofs), NOT deployed.** Migration `0020_account_changes.sql`, `cms-worker/src/account.js`, the Account and Team screens, `StepUpDialog`. See `cms-worker/README.md` "Accounts and team" and checklist step 21b.
Already there: profile (name, slug, role line, bio, photo, social), password, backup OTPs, sessions, devices; the owner can invite,
change a role, deactivate, reset a password (temporary password), unlock, end sessions and remove devices.
To add:
- **Me:** change my **username** (same rules as at first run; unique; takes effect at once), change my **email** (needs password
  and authenticator OTP; the NEW address must confirm with an email OTP before it takes effect; a notice goes to the OLD address), reset my
  authenticator (step-up; new QR and new backup OTPs), "sign out everywhere".
- **Owner over a member:** edit name, username and email (same confirm rules; sessions end; notice to the old address), **reset the
  member's authenticator** (a member who lost the phone and the backup OTPs; forces new enrolment at next sign-in), permanently delete a
  member who is already deactivated and has published nothing (otherwise only deactivate; the screen says why), and a visible
  "last seen" and device count. Every action is confirmed in a dialog that names the person, and audited.
- **Rules:** a member never sees another member's data; publishers cannot touch the Team; the owner cannot demote or delete the
  last owner; an owner-only action by a non-owner is `403` on the server, not hidden in the menu only.

## Part U: updates for everyone (installers, update channel, forced minimum version)
Decided earlier in the main spec section 11, kept: electron-builder + electron-updater, installers from **GitHub Releases** (a public
release holds no secrets; GitHub's CDN is worldwide), our own **Ed25519 signature** on every update file (private key a GitHub secret,
public key built into the app; the app refuses an update whose signature does not match), Linux (`.deb` and AppImage) and Windows
(NSIS, per user, **unsigned** with the documented SmartScreen step; Windows code signing can be added later without changing the
design). Added now:
- **Update client** in `main` only (the renderer sees only a status): check at start and every 6 hours, download in the background,
  verify signature and size, install on quit or on "Restart to update"; the screen shows the version, "Up to date", "Update ready",
  and a plain failure; no update ever installs silently while a draft is unsaved.
- **Forced minimum version:** the app sends its version (`X-App-Version`) with every call; the Worker refuses a version below the
  owner's `MIN_APP_VERSION` setting with `426 upgrade_required` (a plain "Update needed" screen with the update button). The owner sets it
  in Settings (a normal setting, audited). Used after a security fix so an old app cannot stay in use.
- **CI** `admin-app.yml` on a tag `admin-v*` (`ubuntu-24.04` and `windows-2025` matrix). The agents write it and test what can be tested
  locally; running it (tag, push) is the owner's. First release and key generation are a checklist in the owner's go-live document.
- **Never:** auto-update from any other host, an update without a signature, downgrade, an update that skips the fuses and sandbox
  rules, a helper that stores credentials.

_Status 2026-12-15: Part P is built locally, server and app: the server, browser page, migration 0021 and tests; the SignIn QR screen, the Account passkeys card and the Team view; browser tests with Chromium's virtual authenticator (`admin-app/e2e/passkey.spec.ts`). Registration uses the same number matching as sign-in; recovery paths end passkeys; alerts go before the change. Real phones, Windows Hello, Touch ID and the live host are not verified. Not deployed._

## Part P: passkeys (sign in with the phone or computer's own unlock: fingerprint, face, PIN or a security key)
Owner's request (2026-12-15): passkeys that a phone or device can scan and save, so a user signs in by confirming on the device. Research (2026-12-15):
RFC 10027 (BCP 247, cross-device flow security), web.dev "RP ID deep dive", W3C WebAuthn Level 3 (Recommendation, 2026-08-25), FIDO server requirements, Clerk's Electron
passkey notes. What it means for THIS app:
- **The Electron window cannot run the ceremony.** The renderer loads from `file://`, which has no valid origin for a relying party, and Electron's own WebAuthn is unreliable
  (macOS needs a native module; Linux has no platform authenticator; the phone QR (hybrid) transport is a Chrome feature). So **every WebAuthn ceremony runs in a browser on the CMS's own
  https address** (a small page the Worker serves at `/passkey/*`), either the computer's default browser or the phone's. The app only starts it and waits (the device-authorization pattern;
  main opens only the CMS host in the system browser, as the Electron rules already allow). This works on Ubuntu, Windows and macOS, uses the OS's own passkey store (Windows Hello, Touch ID, Google
  Password Manager, iCloud Keychain, a phone through Chrome's QR, a USB security key) and needs no native add-on.
- **Phone flow:** the app shows a QR code and a short link; the phone opens it (https, the CMS host only), the person unlocks the passkey (fingerprint/face/PIN) and **types the 6-digit
  number shown in the app** (number matching; it is never put in the link, so a QR sent to a stranger cannot be approved by someone who does not see the app's screen: the relay attack RFC 10027
  describes). The pairing lives 2 minutes, is single use, bound to the app that asked (a secret poll token held only by that app, stored hashed), rate limited per network and per user.
- **Registration:** Account > Passkeys > "Add a passkey" (password key + fresh authenticator step-up) opens the browser page; name it ("Pixel 8", "Office laptop"); up to 5 per person; rename; revoke
  (step-up); each shows created, last used, and whether it is on one device or synced. Owner can see a member's list and revoke any (Team > Manage). Registering does not sign anybody in.
- **Sign in:** "Sign in with a passkey" on the sign-in window. User verification is REQUIRED (a touch alone is refused). A passkey sign-in replaces the password AND the authenticator OTP (a passkey is
  possession plus biometric or PIN, phishing-resistant). **The email OTP for a brand-new device stays** (the existing rule: new or removed device, every 30 days, at invitation) because trusting a new
  computer is a separate decision; the owner can relax it later. A locked account, a deactivated account and the lockout counters apply exactly as for a password sign-in.
- **Server (own minimal verifier, no dependency):** `cms-worker/src/passkey.js`: ES256 (alg -7) only (every passkey provider supports it), attestation `none`, `userVerification: required`, discoverable credential
  preferred (so the username can be skipped), challenge 32 random bytes, single use, 2 minutes, bound to the pairing; verifies type, challenge, origin, rpIdHash, flags UP and UV, signature (WebCrypto ECDSA
  P-256, DER to raw), the signature counter only when it is non-zero (synced passkeys keep it at 0; a non-zero counter that does not rise ends the credential and alerts the owner), backup flags stored,
  credential id and public key stored (public data), user handle opaque and random (never the email). Migration `0021_passkeys.sql`: `passkeys`, `passkey_pairings`. The cron purges old pairings.
- **The stable address matters:** a passkey is bound to the relying-party id (the host name). Changing it later makes every passkey unusable. `workers.dev` hosts are a poor, changeable choice. **Recommendation:
  give the CMS Worker its own address on the owner's domain (for example `admin.mayobebros.com`, a Cloudflare route; the domain is already on Cloudflare) BEFORE anyone registers a passkey, and set the
  app's `CMS_URL` and the Worker variables `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` to it.** The code reads both from configuration; until the owner decides, passkeys stay OFF (the Account section says "Not
  available yet" and the server answers 404).
- **Never:** a passkey that skips user verification, a QR that carries the number, a pairing with no expiry, a passkey as the only way in with no recovery (the owner can remove a member's passkeys, reset the
  authenticator and password; the owner's own recovery is the break-glass script), WebAuthn in the renderer, a third-party script on the page, attestation chains.

## Order and gates
K, then A, then P, then U. Each: spec check, implementer (test first, mutations), independent review, fix round, my own check of the tests, owner's go
for every live step (migration `0019` and later, Worker deploy, app build). The owner can sign in with the current build in the meantime;
the new screens arrive in the next build.

## What the owner decides (defaults chosen)
Managed list and root-of-trust list above (default: as written); Windows unsigned for now (default: yes, documented); keep the repository
public for Releases (default: yes, installers contain no secrets); an owner-only forced minimum version (default: yes).
