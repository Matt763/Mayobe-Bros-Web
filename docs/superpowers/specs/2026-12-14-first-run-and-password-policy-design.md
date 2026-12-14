# First-run sign-in, usernames, temporary passwords and the password policy (design, 2026-12-14)

Owner's request (paraphrased, nothing secret in this file): the CEO's first sign-in uses the username `mclean.mbaga` and an initial password the CEO chose (a
phone number). Typing them makes the server email a temporary password; entering that opens "create your new password" (new + confirm), then the login
window returns and the CEO signs in with the new credentials. First time only, CEO only. Nobody else can reset a password except the CEO, who can reset a
member's password and generate a temporary one from the member's username. The password format is 2 uppercase, 2 lowercase, 3 digits, 1 symbol, at least
10 characters; while typing, each rule is checked off with smooth animation, and when the format is complete the button moves from a dimmed state to a clickable one.

This builds on `2026-12-08-admin-cms-app-design.md` (login and roles) and `2026-12-09-admin-app-redesign-design.md` (screens). Nothing here is deployed.

## Facts about the current system (checked in code 2026-12-14)

- The app (main process, `admin-app/src/main/kdf.ts`) derives a key from the password with Argon2id and the user's salt. The server stores only
  `HMAC-SHA-256(PEPPER, key)` as `users.pw_hash`. **The server never sees a password, so it cannot check the password format. The app enforces it.**
  A modified client could set a weak password; this is stated in the docs, not hidden.
- Sign-in identifies a person by **email** (`POST /v1/login`, `users.email`). There is no username yet.
- The invitation key is a one-time credential: 16 characters, sent raw to the server, stored as `HMAC(PEPPER, "inv:" + key)` in `invites`, 7 days.
  A temporary password is the same idea, with a different shape and delivery.
- The second factors stay: the authenticator OTP (every role must turn it on during setup) and the email OTP on a new device. This design replaces
  only how a person gets their FIRST password. It does not remove any second factor.

## Decisions

1. **Username.** New column `users.username` (lowercase letters, digits, dot, underscore, hyphen; 3 to 30 characters; unique; migration `0018`).
   The sign-in window has one field, labelled **"Username"** (round 1, 2026-12-14: an email never works for an account that has a username, and typing it
   burns one try of the network's budget, so the label must not invite it; a person with no username still types their email there). **An account that has a username is reached ONLY by that username** (changed 2026-12-14 after a
   security review; the first draft said "accepts either"): its email, typed in the same field, is an unknown name (the same made-up salt, the same
   `401 sign_in_failed`, the same counted try, the same statements and HMAC work). An account WITHOUT a username (rows made before 0018) is reached by its email as
   before, so nothing existing breaks. The owner's username is `mclean.mbaga`. Team invitations ask the CEO for the member's username.
   **Why:** if both forms reached the account, the real salt would answer both, and anyone who knew an email could ask the salt route for guessed usernames and learn
   which username belongs to that email (a linkage oracle), and the other way round. With one way in per account the two kinds of name never pair up.
   A username can never look like an email (no "@": `checkUsername()` and the migration's CHECK), so the two kinds of name cannot collide. Lockout keys follow
   the same rule (a name that reaches nobody is keyed as typed, `anon:<name>`; an account is keyed `acct:<its email>`), so alternating forms gives an attacker no
   extra tries at the account and reveals nothing. The salt route is also limited to 30 asks per 10 minutes per network (`429 locked`), so probing cannot be scripted cheaply.
2. **Temporary password.** Random, 12 characters, always satisfies the password policy and avoids look-alike characters (no `0 O 1 l I`); valid 15 minutes
   for the first run and 24 hours for a CEO reset; one use; 5 wrong tries end it; stored only as `HMAC(PEPPER, "tmp:" + text)`; emailed ONLY to the
   address on the account (never to an address a visitor typed); never in a subject, a log or the audit trail. It is not a login password: it only
   opens the "create your new password" step (like the invitation key does).
3. **First run (CEO only, once).** The owner-run script `owner-invite.mjs` gets a first-run option. The CEO's initial password is read from the
   environment variable `CMS_FIRST_PASSWORD` that the owner fills with a hidden prompt (`read -rs`), exactly as `CMS_PEPPER` is. **It is never an argument,
   never a file, never printed, never in the repository, the tests (they use a made-up value), the docs, the audit trail or a log.** The script derives
   the key the way the app does and prints only SQL holding `HMAC(PEPPER, "boot:" + key)` (`users.bootstrap_hash`) with an expiry of 24 hours (the owner
   runs the script again to renew). When the CEO types the username and that initial password, the server compares the key to `bootstrap_hash` through the
   same lockout and constant-time path as a normal sign-in; on a match it sends the temporary-password email and answers that the email is on its way.
   Wrong username, wrong password, expired or already-used first run: ONE generic answer and one counted try, so nothing says which part was wrong or
   whether a first run exists. At most 1 such email per 5 minutes and 5 a day per account. When the CEO creates the new password, `bootstrap_hash`
   is set to NULL for good: the first-run path then does not exist for that account.
4. **Create the new password.** Screen after the temporary password is accepted: new password + confirm, live checklist, button gated by the policy and by
   the two fields matching. Success stores the new key as `pw_hash`, clears the temporary password and `bootstrap_hash`, ends any other session, writes an
   audit line (`auth.password_created`, no secret) and returns to the **sign-in window** with the username filled in and a calm note. The CEO then signs
   in as normal (email OTP on that new device, then the authenticator setup, as today).
5. **CEO resets a member (CEO only, already server-enforced for the team routes).** Team > Reset password: the server clears the password, authenticator,
   backup OTPs, sessions and devices (as the reset does now), makes a temporary password (24 hours), **emails it to the member and shows it to the CEO
   once** (a copy button; "Give it to them yourself if the email does not arrive"). The member opens the sign-in window, chooses "I have a temporary
   password", enters username and temporary password, creates a new password, returns to the sign-in window. There is no self-service "forgot password":
   the sign-in window says "Forgot your password? Ask the Administrator to reset it." The owner (CEO) who loses access uses the owner break-glass script.
6. **Password policy** (in the app: `lib/passwordPolicy.ts`, shared by the checklist and by the main process, which refuses a weak password before
   deriving a key): at least 2 uppercase letters, 2 lowercase letters, 3 digits, 1 symbol (any printable character that is not a letter or digit,
   space allowed), at least 10 characters, at most 128. Letters are Unicode-aware for "uppercase / lowercase" only if it stays simple: the policy counts
   ASCII A-Z, a-z, 0-9 for the three letter and digit rules and treats everything else printable as a symbol. It applies wherever a password is
   CREATED: first run, member reset, the account "change password", and invitations. It does NOT gate the sign-in button: the CEO's initial password (a
   number) cannot satisfy it, and a sign-in must never tell anyone what a password looks like. The sign-in button turns on when both fields have text.
7. **The checklist and the button (design).** Five rule rows (2 uppercase, 2 lowercase, 3 numbers, 1 symbol, 10 characters). Each row's ring fills with a
   drawn check (stroke) the moment the rule is met and un-draws if it stops being met; a slim 5-segment strength track fills in step; the confirm field
   shows a match tick. The primary button is dimmed and non-clickable ("under-highlighted") until everything is met, then lifts into the full style (a
   spring, one sheen sweep, a focus ring). Only `transform` and `opacity` animate; every keyframe name is unique (`pw-*`); reduced motion shows the end state at
   once; the state is also readable without colour (icons and text), a polite live region says "Rule met" / "Rule not met" once per change, and the disabled
   button says why through `aria-describedby`. Show/hide password toggle, caps-lock hint, paste allowed.
8. **Wording** (enforced by `admin-app/test/wording.test.ts`): "temporary password", "new password", "one-time password (OTP)" for OTPs, never the word
   "code" (except "QR code"), no "Sorry", "Please" or a word followed by "!". Error texts are short: "Username or password is incorrect." for any failed
   first-run or sign-in step.

## What is NOT changed

Authenticator OTP, backup OTPs, email OTP on new devices, device rules, lockouts, sessions, roles, the invitation key for members (kept as it is; the
CEO may later choose to use temporary passwords for invitations too), the Resend sender. No new dependency without the owner's word.

## Known limits (to state in the docs)

- The format is enforced in the app, not on the server (the server never sees a password).
- The CEO's initial password is a low-entropy shared secret: it is only valid for 24 hours, only triggers an email to the CEO's own address, goes
  through the lockout counters, and is destroyed at first use. Anyone who knows the username and that value can cause one email to the CEO (rate-limited)
  but cannot read it.
- A temporary password is emailed in plain text by the owner's own decision; it is short-lived, single-use and useless without the username.

## Test plan (summary)

Server: migration 0018; username login and email login; first run (match, no match, expired, used, rate-limited mails, generic answers, constant-time path);
temporary password (policy-shaped, one use, 5 tries, expiry, mail goes only to the account address, never in subject/log/audit); create-password route
(clears bootstrap, ends sessions); CEO reset (owner only; member and admin refused); the owner script (hidden-input rule, no secret printed, SQL shape,
expiry, refuses missing env value). App: policy unit tests (every boundary), checklist component states and animation hooks (reduced motion), screens flow
in Playwright (first run to sign-in window), wording test, main-process refusal of a weak password, Team reset dialog. Mutations on each rule.

## API contract (server, built 2026-12-14; every value below is made up)

All bodies are JSON. Errors are `{ "error": "<id>" }` (plus the fields named). Statuses and ids are what `cms-worker/src` answers today
(`cms-worker/src/login.js`, `first-run.js`, `auth.js`, `team.js`; pinned by `scripts/tests/cms-first-run.test.mjs`). The server route is
`POST /v1/auth/login` (this design's first draft said `/v1/login`; the code is the truth). Nothing here is deployed.

**Naming.** `identifier` = a username, or the email of a person who has no username, any case, spaces around it ignored, at most 254 characters. **A person who has a
username is reached only by it: their email is an unknown name on every route below** (sections 1 to 3, `POST /v1/setup/accept`). The older field `email` is still
accepted wherever `identifier` is, and means the same thing (when both are sent they must be equal, else `400 bad_request`); it is only useful for a person with no username.

### 1. `POST /v1/auth/salt` (no session)

Request `{ "identifier": "mclean.mbaga" }`. Answer `200 { "salt": "<22-char base64url>", "kdf": { "alg": "argon2id", "m": 65536, "t": 3, "p": 4, "len": 32 } }`.
The real salt answers only the name that reaches the account (a username; the email of a person with no username). **Every other name, including the email of a person who has a
username, gets a stable made-up salt of the same shape (22 base64url characters, the same status and keys, the same statements and HMAC work), so neither the existence of a
name nor which email belongs to which username can be learned.** `400 bad_request` for a missing, non-string, empty, too long or two-different-names request.
`429 { "error": "locked", "retryAfter": <seconds> }` after 30 asks in 10 minutes from one network (an IPv6 visitor counts per /64; the same limit for every name; independent of the
sign-in lockout). The app asks once per step, so a normal person never meets it; show "Try again in a few minutes."
**The app must therefore ask for the salt with the name the person typed, as typed**, and must not try the email "just in case" for a person who has a username. **This is the lookup the app uses before
deriving ANY key**: the initial password's key for the first run, the new password's key in section 3, and every sign-in. The salt of an account
does not change when the password is created (only a reset or `--renew-first-run` makes a new one).

### 2. `POST /v1/auth/login` (the first run)

Request (the first call of a sign-in, no `challenge`, no OTP in it):
```json
{ "identifier": "mclean.mbaga", "key": "<43-char base64url Argon2id key of the INITIAL password>", "deviceId": "<43-char base64url>", "deviceName": "Ubuntu laptop" }
```
- If the account is an **owner with no password yet**, a first-run hash that has not expired, and the key matches it: `200` with NO `token`:
  ```json
  { "stage": "temp_password", "maskedEmail": "o•••@e•••.com", "expiresIn": 900, "resendIn": 300 }
  ```
  A temporary password was made and emailed to the account's own address (subject `Your Mayobe Bros Admin temporary password`). `expiresIn` is the
  temporary password's life in seconds; `resendIn` is when the app may ask again (send the same request). **The same 200 is answered when the email limits held
  the email back (1 every 5 minutes, 5 every 24 hours per person, the CMS's 200 a day) or when the send failed (audited `mail.fail`)**, so a screen must
  say "Check your email" and offer "Send it again" only after `resendIn`; it cannot know whether one was sent. A normal sign-in answer has a `token`; this one has `stage`.
- Everything else is as before: `400 bad_request` (also for `identifier`/`email` missing or different, a challenge or OTP without a challenge), `400 bad_key`,
  `401 sign_in_failed`, `429 locked { "retryAfter": 900 }`, and the second-step answers (`401 otp_needed ...`).
- **Wrong username, the owner's email instead of the username, wrong initial password, an expired first run, an already-used one, a request that carries a `challenge` or an OTP, and any account that
  is not a pending owner are ALL `401 { "error": "sign_in_failed" }`**: one counted try (the same account budget as a wrong password, the same statements,
  the same HMAC work, no difference in the body). The app cannot and must not distinguish them.

### 3. `POST /v1/temp-password/accept` (no session): "create your new password"

Request:
```json
{ "identifier": "mclean.mbaga", "tempPassword": "Ab3!Ab3&Ab3k", "key": "<43-char base64url Argon2id key of the NEW password, derived with the account's salt from section 1>" }
```
The policy (2 capitals, 2 lower-case, 3 digits, 1 symbol, 10 to 128 characters) is checked by the app BEFORE it derives; the server only sees `key`.
`tempPassword` is trimmed by the server (a pasted space or line break does no harm) and may be at most 64 characters.

- `200 { "ok": true, "username": "mclean.mbaga" }` (`username` is `null` for a person who has none). The new password is stored; the temporary password and the first run
  are gone for good; every session of the person is ended; the account's lockout count is cleared; audited `auth.password_created`
  (`{ "source": "first_run" }` or `{ "source": "reset" }`, nothing secret). The app then returns to the sign-in window with the username filled in. The person signs in with the
  new password: authenticator or email OTP on this new device, then setup, exactly as for an invited person.
- `400 bad_request` (a field missing, wrong type, or too long), `400 bad_key` (`key` is not 43 base64url characters),
  `400 password_not_new` (the new password's key equals the owner's INITIAL password's key; the try is not used up, ask for another password).
- `401 { "error": "temp_password_invalid" }` for a wrong, expired, already-used or unknown temporary password, an unknown person, a person who already has a password
  or an inactive one: **one answer, the same work**. Each wrong try counts: after **5 tries on one temporary password it is dead** (even the right text; sign in again
  with the initial password to get a new one, or ask the owner for a reset). A wrong try also counts against the NETWORK's lockout (5 per window).
- `429 { "error": "locked", "retryAfter": 900 }` when the network's lockout is running (shared with sign-in).

### 4. The CEO's reset: `POST /v1/team/:id/reset` (session, owner only)

No body. `200 { "temp": "Ab3!Ab3&Ab3k", "expiresIn": 86400, "emailed": true }`. `temp` is shown to the CEO **once** (there is no way to read it again; a second reset makes a
new one and kills the first). `emailed: false` means the send failed or was held back: the CEO gives it to the member. The member uses it with section 3 (`identifier` = their
username, or their email when they have none). It replaces any earlier invitation key or temporary password. Errors: `403 forbidden` (the caller is not the owner, or the target is the owner), `404 not_found`,
`409 inactive` (reactivate the person first), `401` without a session. The answer no longer has `code`. Audited `team.reset` (no secret).

### 5. Team and `me`

- `GET /v1/team` entries gain `"username": "ana.writer" | null`: `{ id, email, username, name, role, active, setupDone, lastSeen, locked }`.
- `POST /v1/team/invite` accepts an optional `"username"`:
  `{ "email": "ana@example.com", "name": "Ana Writer", "role": "publisher", "username": "ana.writer" }` -> `200 { "code": "<16-char invitation key>" }` (unchanged; the key flow is kept).
  Errors: `422 { "error": "invalid", "fields": { "username": "Username needs 3 to 30 letters, digits, dots, underscores or hyphens." } }` for a bad shape,
  `422 ... "That username is not available."` for a reserved word (`admin`, `owner`, `root`, `system`, `support`, `mayobe`, `ceo`, ... and spellings with `.`, `_`, `-` added),
  `409 { "error": "username_taken" }` (any case), `400 bad_request` when `username` is not a string. The username is stored lower case.
- Every `me` object (`GET /v1/me`, and the `me` of a sign-in or an accept answer) gains `"username": string | null` next to `email`.

### 6. Unchanged

`POST /v1/setup/accept` (invitation keys) works as before and takes only invitation-kind credentials (a temporary password is refused there with `400 invite_invalid`). It now names
the person with `identifier` (the older `email` field still works): **the username when the person has one** (the CEO tells the invitee their username with the invitation key), else
the email; the app asks `POST /v1/auth/salt` with that same name before deriving the key, so the stored password key always uses the account's real salt. Typing the email of a
person who has a username gives the ordinary `400 invite_invalid`. The
second factors, device rules, lockouts and session lengths are unchanged. `POST /v1/auth/unlock` and the password change use the same lockout as before.

### 7. What the app must handle

1. Sign-in screen: send `identifier` (the username, or the email of a person who has none); send it as typed, one name per attempt. The email of a person with a username is
   an ordinary failed sign-in. On `200` with `stage: "temp_password"` open the "temporary password" step; on `200` with a `token`
   continue as before.
2. "Create your new password": `POST /v1/auth/salt` with the same `identifier`, derive the new key, `POST /v1/temp-password/accept`; on `200` go back to the sign-in
   window with the username filled in.
   The invitation-accept screen also sends `identifier` (the username the CEO gave, or the email) and asks the salt with it.
3. Team: add the username field to the invite; show the reset's `temp` once with a copy button and the line "Give it to them yourself if the email does not arrive" when
   `emailed` is `false`.
4. Tests: `admin-app/test/routes.test.ts` fails until the app's `ROUTES` table has an entry for `POST /v1/temp-password/accept` (it checks that every server route has
   exactly one). `Team.svelte` reads `.code` from the reset answer and must read `.temp` instead.


## App side built (2026-12-14)

Where things are: policy `admin-app/src/renderer/lib/passwordPolicy.ts` (pure; main imports it), checklist rows and announcer `lib/passwordChecklist.ts`, components
`ui/PasswordChecklist.svelte`, `ui/GatedButton.svelte`, `ui/NewPasswordForm.svelte`, screens `screens/SignIn.svelte` (modes signin, check, temp, create, invite),
`Team.svelte`, `Account.svelte`, `Unlock.svelte`; main `src/main/api.ts` (`createPassword`, policy re-check `weak()` BEFORE any key is derived, answers `password_weak`).
Things learned: (1) the window cannot be narrower than 960 px (`minWidth` in `window.ts`), so the narrow screenshots are 960 x 700; (2) the sign-in button is gated
only on "both fields have text" (a format gate would tell a stranger what a password looks like, and the CEO's first password is a phone number); (3) the temporary
password box is a password-type field (hidden, with Show), not plain text; (4) `cms-worker/dev.mjs --first-run` (dev only) makes the owner with username `dev.owner` and
the made-up initial password `24681357`; (5) the invitation screen's field is also "Username" (an account with no username is accepted with its email); (6) a reset's
button and dialog are "Reset password" and the answer is read from `temp`, an answer with only `code` is refused. Tests: `test/passwordPolicy.test.ts`,
`passwordChecklist.test.ts`, `passwordComponents.test.ts`, `firstRun.test.ts`, `e2e/first-run.spec.ts`, `e2e/password-look.spec.ts`.

## Fix round 1 (2026-12-14): changes to the behaviour above (the request and answer shapes are UNCHANGED)

- **Temporary password: cooldown, not death (I1).** Five wrong tries no longer end a temporary password (a stranger knows the public username and could kill the owner's
  password in five requests). The 5th wrong try sets `locked_until` (5 minutes ahead); while it holds every try, right or wrong, is refused with the same
  `401 temp_password_invalid` and counts nothing more on the password (still one try of the network lockout); when it ends, 5 more wrong tries are allowed, then another
  cooldown. **Bound: 5 wrong tries per 5 minutes, at most 60 an hour, per password**, and the network lockout (5 tries, then 15 minutes and doubling) limits each network
  further. A cooldown never outlasts the password's expiry (15 minutes first run, 24 hours reset). The owner can always start over by signing in again with the initial
  password (a cooling password is replaced; see I2). New column `invites.locked_until` (migration 0018).
- **A pending temporary password is not churned (I2).** A sign-in that matches the first run while a temporary password is still valid and not cooling down answers
  the same generic `200 {stage: "temp_password"}` and sends nothing, replaces nothing and spends no slot of the 5 a day. An expired or cooling one is replaced.
  The owner's initial password may be all digits (a phone number); the script warns in plain words and goes on.
- **Owner script (I3).** `--first-run` and `--renew-first-run` print the address the temporary password goes to ("check this is YOUR address"), and a check `SELECT`
  to run after the commands (no row = the email did not match, nothing was changed). `--renew-first-run` also clears the day's first-run email count
  (`temp_mail_log`) and a cooldown, and takes `--new-email` to correct a mistyped address while the owner still has no password. Secrets are never `export`ed in any
  text (`IFS= read -rs VAR` in `bash`, then the variables are given to the one command and unset).
- **Sign-in field label (I3d):** "Username". The app agent uses this wording; the contract is unchanged.
- **Password policy (I3e):** a space counts as a symbol (the app's rule; the server never sees the password).
- **`anon:` lockout keys** are `anon:` + HMAC-SHA-256(PEPPER, name as typed): fixed size, and what a stranger typed is never stored or used as an audit target.
  The network key is reserved FIRST, so a network that is already locked is refused before a row for the name is made. `login_fails` rows older than 2 days (and not
  under a running lock) are deleted once a day by the scheduled handler (first run after 03:00 UTC, one D1 statement).
- **Known limits added.** (1) A distributed attacker who knows the username and tries the initial password from many networks can lock the owner's ACCOUNT
  (10 wrong tries in 15 minutes) for up to an hour at a time; the owner's own Unlock (`--unlock`) clears it. (2) Anyone who knows the username can burn the 5 tries of a
  pending temporary password for 5 minutes at a time (a delay, never a loss: sign in again with the initial password, or wait). (3) Resend keeps sent mail for its
  retention period; the temporary password in it is short-lived and single-use.
- **Rollback of migration 0018** (only before the app uses the new columns; SQLite 3.35+ `DROP COLUMN`, tested on a copy in `scripts/tests/cms-first-run.test.mjs`): see the README, "Rolling back migration 0018".

## Design section 7, revised: checks are earned (2026-12-14, owner's request)

"In check marks don't make them show up, it will show check mark only when the input has been used." Built: untouched or empty = neutral hollow rings (no tick, no cross, no red or green; the match row and the track are neutral too, and an empty confirm never matches an empty new field). While typing, a row's ring fills and draws its check only when the value meets the rule; unmet rows stay neutral. Red emphasis (text only, no cross) appears only after blur with rules still unmet and clears on the next input. The match row ticks only while confirm is non-empty and equal. Track segments fill only for met rules. The button is unchanged. The describedby summary gives hints ("Add ...") only after use. "Used" means at least one input event (paste and autofill count; focus alone does not); state is per screen visit and stored nowhere. Motion: tick 220 ms in, 140 ms out, 30 ms cascade (max 5), a small track settle the first time a row turns on, instant under reduced motion. The live region announces only changes after first use, never on mount, debounced 400 ms, one sentence.

Wording: text that tells a person who to contact says "Administrator" (the sign-in forgot line and the temporary-password lead), never "the CEO"; role labels keep "CEO".

## Design section 7, revised again: ring then check, rules one by one, squeeze down, no track (2026-12-14, owner's requests)

Supersedes the motion and layout parts of the section above. (1) A met rule draws its ring clockwise from 12 o'clock (260 ms) then its check (140 ms, scale settle 1 to 1.08 to 1); un-meeting undraws the check (90 ms) then the ring (120 ms); SVG `stroke-dashoffset` on `pathLength=1` strokes, one ring at a time. (2) The words of the five rules appear one by one in the fixed order upper, lower, digit, symbol, length: the first after the first input, each next only when the previous is completely drawn; once shown they stay; the match row needs confirm input AND all five rules met and drawn. The logic is a layer under the drawing: `met[]` is immediate, `drawn[]` and `revealed` catch up (paste: 400 ms first, 250 ms later ones, within 1.6 s); `settle()` jumps to the final state on blur or destroy; nothing waits for an animation end. (3) NN/g warns against hidden rules, so one visible muted outline line without counts stays above the list (`pw-outline`; delete that one element and its test to remove it) and a visually-hidden sentence with every count is the field's `aria-describedby` from the first render; unshown rows have no height and are `aria-hidden`; the live region (500 ms) says only shown rules and "Next: ..." when one appears. (4) NO reserved height: each row is a grid row `0fr -> 1fr` (spring, 420 ms) so the confirm field, button and Back link are pushed down in one smooth motion; layout animation on this small block is a deliberate exception to "transform and opacity only" (test allow-list: `grid-template-rows` and `stroke-dashoffset`). A CSS transition was chosen over a FLIP because the browser retargets it from the current value when a second reveal arrives, it needs no measurement and the real layout is true at every frame (caret, focus, scroll untouched). The create screens are top-anchored. (5) The 5-segment strength track and `passwordStrength` are removed. (6) Measured in the real app by frame sampling (`e2e/password-squeeze.spec.ts`): siblings only move down, never more than 40 px per frame, overshoot at most 2 px, total move equals the row's height, logo, title and field move 0 px, reduced motion moves in one frame. The window cannot be narrower than 960 px, so 640 x 600 is not reachable (960 x 700 is the smallest checked).

## Design section 7, the reverse (2026-12-14, owner: "when the user has deleted the password vice versa is true")

Reverses the earlier rule that a shown rule stays shown. Visibility is derived from the current input (`targetOf()` in `lib/passwordReveal.ts`): row 1 iff the new-password field is not empty; row k+1 iff row k is satisfied; the match row iff all five rules are satisfied and the confirm field is not empty. When a rule stops being satisfied its check un-draws at once (90 ms, then the ring 120 ms); only after the rows have stayed too many for 120 ms do the rows after it collapse, deepest first, one at a time (250 ms each; a chain is squeezed to about 140 ms each, 0.9 s cap): the words fade and drop first (80 ms), then the row's height shrinks while the sections below glide back up (same retargetable `grid-template-rows` transition, `--xd`). A row is `aria-hidden` when its collapse starts. A change that makes the rows valid again before 120 ms cancels the collapse; a reveal in flight is never cancelled by it. Reduced motion is instant in both directions. The live region announces "<rule>: not done" for a rule that broke, not the collapses. Tests: `test/passwordReveal.test.ts` (fake timers), `e2e/password-squeeze.spec.ts` "collapse (deleting)" (frame sampling: sections below move only upward by exactly the removed height, no jump over 40 px, overshoot at most 2 px, logo, title and first field fixed, focus kept, chain within 1.2 s, retype within 80 ms causes no collapse) and `e2e/password-reveal.spec.ts`. Frames: `~/.cache/mayobe-admin-shots/password/collapse-owner-{light,dark}-{0,30,60,100}.png`.

