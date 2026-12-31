# Mayobe Bros CMS server (`cms-worker/`)

A Cloudflare Worker that the desktop admin app talks to. It signs the team in, keeps drafts, and publishes a post as
**one commit on `main`** of the site repository through a GitHub App. GitHub Actions then builds and deploys the site
(`.github/workflows/deploy.yml`); the app follows that with `GET /v1/status/<commit>`.

- **Storage:** D1 database `mayobe-cms` (users, invites, sessions, drafts, audit), R2 bucket `cms-media` (draft pictures).
- **No dependencies:** plain ES modules. No password hashing on the server (the app derives the key with Argon2id;
  the server stores `HMAC-SHA-256(PEPPER, key)` only).
- **Only the app calls it:** no CORS, every answer is JSON with `cache-control: no-store`.
- **What a publish may change:** `content/posts/<slug>.md`, `assets/posts/<name>.webp`, `assets/img/authors/<slug>.webp`
  and the `authors` list of `site.config.json`. Nothing else (see `src/guards.js`).

### Signing in (owner's decisions 2026-12-09)

A sign-in goes in this order: the password, then the authenticator one-time password (OTP) (or a backup OTP, for a
lost phone), then an email OTP **only** on a device that is new, was removed, or last passed an email OTP more than
30 days ago. Step 1 never sends an email. Every invite acceptance needs the email OTP. Every role must turn the
authenticator on during first-login setup; until then every device, known or new, needs the email OTP after the
password (`401 otp_needed {stage: "email"}`, nothing sent yet; the app then sends the challenge alone to get it), and
the session only reaches setup. The 30-day device rule applies only once the authenticator is on. The email OTP is an
extra check (NIST SP 800-63B-4 does not count email as an authenticator): 5 characters from
`23456789ABCDEFGHJKMNPQRSTUVWXYZ`, valid 10 minutes, used once, 5 tries, at most one email a minute and 5 an hour per
person and 200 a day for the whole CMS (`429 otp_wait {retryAfter, hourly}`). Backup OTPs are 13 characters
(`XXXX-XXXX-XXXXX`) and invitation keys 16; both are stored only as HMAC with `PEPPER`.

If the email cannot be sent the answer is `503 mail_unavailable {backupAllowed}`. Only a **passing** failure
(Resend's rate limit or daily quota, HTTP 429: `E_RATE_LIMIT_EXCEEDED`, `E_DAILY_LIMIT_EXCEEDED`) lets the other second factor (a
backup OTP after the authenticator OTP) stand in for the email OTP, for the next 10 minutes or until an email goes
through again. Every other failure never does (an allow-list): a timeout, a network error or a Resend 5xx (`E_UNKNOWN`), a
refused sender or restricted key (403, `E_SENDER_NOT_VERIFIED`), a missing or revoked `RESEND_API_KEY` or a missing
`MAIL_FROM` (`E_NOT_CONFIGURED`), a malformed message (`E_VALIDATION_ERROR`), or the CMS's own 200-a-day cap. Those
stay `mail_unavailable` until the owner fixes the setup; the activity log shows the error code (`mail.fail`). An invite
cannot be accepted without mail.

Lockout: 10 wrong tries on one account in 15 minutes pause its sign-in for 15 minutes, doubling up to **1 hour**; a
full sign-in clears the count. 5 wrong tries from one network pause that network (doubling up to 24 hours). The person
(and the owner, for a member) is emailed when their account is paused, at most once a day for each kind: "Wrong
passwords were tried" or "Your password was used with a wrong one-time password (OTP)" (then the password is known to
someone: change it). **After 100 wrong OTPs in a row** (authenticator, backup or email OTP, each after the right
password; NIST SP 800-63B-4 3.2.2) the account is locked until the owner clears it: the right password answers
`403 account_locked`, the person and the owner are emailed, and the activity log shows `auth.otp_locked`. Only a full
sign-in sets the count back to 0. The owner clears a member with `POST /v1/team/:id/unlock` (or a reset); a locked
owner uses `--unlock` or `--reset` below. Sessions end 24 hours after the full sign-in
(`401 session_ended {reason: "daily"}`); after 1 hour without use a session is locked (`401 locked`) until the password
is typed again (`POST /v1/auth/unlock`, its own count of 5 per session, not the account lockout). The person (and the
owner, when it is someone else) is emailed when the password or authenticator changes, new backup OTPs are made, or a
backup OTP is used (with how many are left).

The app sends a device id with every sign-in; the server keeps its SHA-256 per person. A sign-in from a device not seen
before (or removed) emails an alert to the person and, when the person is not the owner, to the owner.
`GET /v1/me/devices`, `DELETE /v1/me/devices/:id`; the owner also `GET /v1/team/:id/devices`,
`DELETE /v1/team/:id/devices/:deviceId`. Removing a device signs that computer out.

Note for the app: the authenticator confirm route (`POST /v1/me/totp/confirm`) still answers the internal ids
`code_invalid` and `code_expired`; the app shows them as "OTP is incorrect." and "OTP has expired." (it never shows the
word "code").

### Usernames, first run and temporary passwords (owner's decisions 2026-12-14)

Design: `docs/superpowers/specs/2026-12-14-first-run-and-password-policy-design.md` (its "API contract" section lists every
route, body and error id the app builds against). Migration `0018_username_first_run.sql`.

**Usernames.** A person signs in with their username; a person who has none (rows made before 0018) signs in with their email.
**A person who has a username is reached ONLY by it**: their email is an unknown name on every route (salt, sign-in, temporary
password, invitation accept), with the same answer, the same counted try and the same statements, so nobody can pair a username
with an email by asking (the first design accepted both, and the real salt then answered both: a linkage oracle, found in review
and closed). A username is 3 to 30 of `a-z 0-9 . _ -`
(typed in any case, stored lower case), unique without regard to case, and never one of the reserved words
(`admin`, `owner`, `root`, `system`, `support`, `mayobe`, `ceo` ... and any spelling of them with dots, underscores
or hyphens added, see `src/username.js`). The owner chooses it for the team when inviting (`POST /v1/team/invite
{username}`; optional on the server today, the app should require it; it can never hold an "@", also enforced by the table's CHECK).
`POST /v1/auth/login`, `POST /v1/auth/salt`, `POST /v1/temp-password/accept` and `POST /v1/setup/accept` take `identifier` (the older
`email` field still works; both given must be equal). Lockout keys: an account found by its name is `acct:<its email>`; a name that
reaches nobody (unknown, or the email of a username account) is `anon:<name as typed>`. The two forms never share a budget, so
alternating them gives an attacker no extra tries at the account and reveals no link; an unknown name is counted exactly like a known one,
and every refusal answers the same `401 sign_in_failed` after the same statements and HMAC work. The salt route is limited to 30 asks per
10 minutes per network (`429 locked`, `login_fails` key `salt:<network>`), and a made-up salt has the same length and alphabet as a
real one. The owner's Unlock (and a reset) clear `acct:<email>`.

**Notices of a locked Android app** (`src/notices.js`, migration `0031_notice_key.sql`: one nullable column and an index on `sessions`). Apply the migration BEFORE the Worker is deployed. To undo, deploy the Worker before it; the column may stay. Tests: `scripts/tests/cms-notices.test.mjs`.

**The owner's first run (no invitation key).** The first owner gets in with an initial password they choose, **typed
only into the environment, never as an argument** (an argument stays in the shell history and the process list). The real
value is never written in the repository, a test, a document or a log.

1. Apply the migration (once, after the earlier ones): `npx wrangler d1 migrations apply mayobe-cms --remote`.
2. Deploy the Worker (`npx wrangler deploy`) and have `PEPPER` set (steps 6 and 7 of the deploy checklist).
3. From `cms-worker/`, with the same `PEPPER` as the Worker's secret:
   ```
   bash
   IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD
   CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node scripts/owner-invite.mjs --first-run --email <your email> --name "<your name as on the site>" --username <your username>
   unset CMS_PEPPER CMS_FIRST_PASSWORD
   ```
   Use `bash` (`read -rs` is a bash feature; the login shell may be `sh`). The two variables are set WITHOUT `export`, so only that one
   command sees them, and they are unset at once, before the wrangler commands (which need neither). `read -rs` shows nothing as you
   type; paste or type the initial password (8 characters or more) at the second prompt. **The initial password may be your phone
   number or another short value: the script then prints a plain warning and goes on.** Anyone who knows your username and that value
   can make the server email YOU a temporary password; they cannot read it, and it is valid 24 hours. A longer password with letters is safer.
   The script also prints **the email address the temporary password will be sent to**: check it is YOUR address before you run the commands.
   The script derives the Argon2id key the app derives from that password (Node 24.7 or newer, nothing to install; on an older
   Node it uses the app's own `hash-wasm` from `admin-app/node_modules`, so run `npm ci` in `admin-app/` first), stores only
   `HMAC-SHA-256(PEPPER, "boot:" + key)` with a 24-hour expiry, and prints two `wrangler d1 execute` commands. It never
   prints the password, the key, the hash input or the PEPPER, and it refuses any argument that looks like a secret or
   contains the value of either variable.
4. Run the two printed `npx wrangler d1 execute mayobe-cms --remote --command "..."` commands, in order, then the printed check
   (a `SELECT`): it must show your email, your username and an end time about 24 hours away. **No row means the email did not
   match and nothing was changed.** A wrong email on the row is corrected with `--renew-first-run --email <that email> --new-email <yours>` (step 7).
5. `unset CMS_PEPPER CMS_FIRST_PASSWORD` (already done in step 3 if you used the command above).
6. In the app, within 24 hours: type your **username** (the field is labelled "Username"; an email never works for an account that has a
   username, and typing it counts as a wrong try for your network) and the initial password. The Worker emails a **temporary password**
   (12 characters, valid 15 minutes, to your own address only) and the app asks for it with the **new password** you want.
   `POST /v1/temp-password/accept` stores it, deletes the first run (`bootstrap_hash` becomes NULL for good) and every session; then you
   sign in as usual (password, email OTP on this new device, then setup: authenticator, backup OTPs, profile).
7. If the 24 hours pass, the first-run emails are used up (5 a day) or the email address was wrong: run `--renew-first-run` (same two
   variables, same steps 3 to 5): `node scripts/owner-invite.mjs --renew-first-run --email <the email on the row> [--new-email <your real email>]`.
   It gives a **new salt and a new 24 hours** to an owner who still has no password, clears the owner's lockout, any temporary password,
   a running cooldown and the day's first-run email count, and does nothing to an owner who has a password (then `--reset`, below).
   `--new-email` corrects a mistyped address (only while there is no password; an address someone else holds is refused). Read the
   printed check: **if the result shows 0 changes the email did not match.** The initial password may be the same or a new one.

The old way (`--email <email> --name "<name>"`, an invitation key valid 7 days) still works and is unchanged, and so is
`--reset` (break-glass; it also closes a first run that was never finished). The app's own accept screen for invitation keys
still serves everyone invited by the owner.

**Rolling back migration 0018** (only while nothing uses it; wrangler applies migrations once and has no down step, so run this by hand with
`npx wrangler d1 execute mayobe-cms --remote --file <file>`; needs SQLite 3.35 for `DROP COLUMN`, which D1 has; tested on a copy of the schema):
```
DROP TABLE temp_mail_log;
DROP INDEX IF EXISTS users_username_fold; -- made by migration 0020; it uses the column that goes below
DROP INDEX users_username;
ALTER TABLE users DROP COLUMN username;
ALTER TABLE users DROP COLUMN bootstrap_hash;
ALTER TABLE users DROP COLUMN bootstrap_expires_at;
ALTER TABLE invites DROP COLUMN kind;
ALTER TABLE invites DROP COLUMN tries;
ALTER TABLE invites DROP COLUMN created_at;
ALTER TABLE invites DROP COLUMN locked_until;
DELETE FROM d1_migrations WHERE name = '0018_username_first_run.sql';
```
Roll back the Worker first (the old code does not read these columns); a username set on an account is lost.

**Temporary passwords** (12 characters from an alphabet without `0 O 1 l I`, at least 2 capitals, 2 lower-case letters, 3 digits and
1 symbol, drawn by rejection sampling so no value is more likely than another; `src/temp-password.js`). Only
`HMAC-SHA-256(PEPPER, "tmp:" + text)` is stored, in the `invites` table with `kind = 'temp'` (one credential per person: a temporary
password replaces an invitation key and the reverse). It is a way to **create a password**, never a way to sign in. It is used once,
is never killed by wrong tries (a stranger who knows the public username could do that): the 5th wrong try starts a **5-minute
cooldown** in which every try is refused with the same generic answer, then 5 more are allowed, so at most 60 wrong tries an hour per
password, each one also counted by the network lockout. It dies at its expiry (15 minutes for the first run, 24 hours for a reset), is never in a subject, a log,
the audit trail or an error, and is emailed to the account's own address only (never an address the request named). The first-run email is limited to
**1 every 5 minutes and 5 every 24 hours per person**, and counts against the CMS's 200 a day; when a limit holds an email back or the send
fails, the answer is the same `200 {stage: "temp_password"}` and nothing is sent (a failed send is audited `mail.fail` with the error
code only, and does not use up the slot, so a retry can go at once). **A still-valid temporary password is never replaced** by a new
sign-in and costs no email slot (the same generic answer), so a stranger who knows the initial password cannot churn it or spend your 5 a day;
it is replaced only once it has expired or is cooling down. Resend keeps the body of sent mail for its retention period; the temporary
password is short-lived and single-use. The **password policy** (at least 10 characters, 2 capitals,
2 lower-case letters, 3 digits, 1 symbol; a space counts as a symbol) lives in the app, which refuses a weaker new password before it derives a key;
the server only ever sees the 43-character Argon2id key and cannot check it. The server refuses one thing it can: the new password cannot be the
initial password (`400 password_not_new`, found by comparing keys, and it does not use a try).

**The CEO's reset** (`POST /v1/team/:id/reset`, owner only; admin and publisher get `403 forbidden`, and the owner is never a target).
It clears the member's password, authenticator, backup OTPs, lockout and devices, ends their sessions, and makes a temporary
password valid **24 hours**: returned **once** to the owner as `{temp, expiresIn, emailed}` and emailed to the member
(`emailed: false` when the send failed or was held back; the owner still has it and can pass it on). The member then
uses `POST /v1/temp-password/accept` and goes through setup again.

**What this does not do.** A username is not secret and not checked against the people already on a mailing list or
elsewhere. The 24-hour first-run window is a risk window: whoever has the initial password in that time and knows the username can ask for a temporary
password, but it goes only to the owner's email, and they still need the temporary password itself and 5 tries at it;
use a long initial password and run the steps promptly. Nothing here was run against the live Cloudflare account, the live Resend, or the live D1.

### Input hardening (2026-12-14, after an attack review)

**Contract change: `POST /v1/drafts/:id/publish` needs `rev`.** Body `{rev, reason?, baseBlob?, asNew?}`; `rev` is the
draft's `rev` the reviewer was looking at (`GET /v1/drafts/:id` -> `rev`). Missing, not an integer, or below 1 is
`400 bad_data` for every role. The claiming `UPDATE` itself carries `AND rev = ?`, so a save that lands between the
reviewer's read and the claim cannot be published by accident: the answer is `409 {error: "draft_changed", rev}` (the
draft's current rev; the draft stays open and nothing is committed). The app must send the rev of the draft it shows,
and on `draft_changed` reload it and ask for the review again.

Other changes (all plain error ids, nothing else in an answer's shape changed):
- **Picture and link fields.** `image`, `heroImage`, `emailImage` must be `assets/posts/<name>.webp` or `assets/img/<folders>/<name>.webp`
  (no leading slash, no dots in folders), else 422 `fields.<key>`. At publish each must be (a) one of the draft's own uploads, (b) an
  `assets/posts` picture on the site that no other post uses (the existing "belongs to another post" check runs first), or (c) the value
  the live post already had. A new post therefore cannot point at an `assets/img` file. `imageSource` must be `https://`, with a host, no
  user name or password, without any space, at most 300 characters.
- **Caps.** At most 200 open drafts a person (`429 too_many_drafts`, counted in the same statement that inserts); at most 10 pictures and 2 MB a draft
  (`422 too_many_pictures`, `422 pictures_too_large`) and 10 MB over all of a person's open drafts (the same statement that stores the row checks
  all three, then R2 is written; a failed R2 write removes the row).
- **Pictures** (`webpStrict()` in `src/webp.js`, also the profile photo): the RIFF size must equal the file length minus 8, every chunk must
  end inside the file and the last must end at the end (else `415 unsupported_type`); animation, `EXIF`, `XMP ` chunks or an `ICCP` colour profile over 2,048 bytes (Chromium's 456-byte sRGB one is fine) or the matching VP8X
  flags are `422 picture_not_allowed`.
- **Front matter.** A publisher cannot save or publish `featured: true` (`fields.featured`; the draft's author decides, not who presses Publish;
  `draft: true` is fine); `date` and `updated` at most 366 days ahead; `aliases` at most 10, each a slug, not the draft's own slug, not a route,
  page, category, label or section word, not an app slug, not an existing post or alias (a bad one is `Alias is not valid.`; one that exists
  is `That address is already used.`); no control, format (zero-width, bidi, BOM) or line-separator character in any value (`Has hidden characters.`).
  The commit's first line is one clean line of at most 100 characters.
- **Author.** A named `author` must be an active team member (`fields.author`), and a draft made by a publisher goes out only under that publisher's
  own name. A typed name that is not a member can never reach `site.config.json`: its "authors" entry is written only from a team member's own profile.
- **Invite email** is plain ASCII `local@domain.tld` (checked before any case folding, so the Kelvin sign and Cyrillic look-alikes fail); **usernames and
  the sign-in name** fold only ASCII letters to lower case.
- **Profile**: `photoAlt` takes no hidden characters. For admin and publisher (the owner is exempt) a name or a slug that CONTAINS admin, mayobe,
  moderator, team, staff, support or official is refused, and so are the reserved slugs (admin, team, author, root...). The comparison is made on a
  skeleton of the text: NFKC (fullwidth forms, ligatures), lower case, Cyrillic and Greek look-alikes of Latin letters mapped to those letters,
  numerals and signs used as letters mapped too (0 o, 1 i or l, 3 e, 4 a, 5 s, 7 t, @ a, $ s, ! i), then letters and numerals only (spaces, dots,
  hyphens dropped). A name that mixes Latin letters with Cyrillic or Greek letters is refused outright.
  A member's own account name (given by the owner at invite) and their own existing slug are exempt. Known limits: it is a substring test, so a name
  like "Steamer" is refused (accepted); look-alikes outside the table (other alphabets, rare symbols) are not matched; a name in one other
  alphabet alone (Cyrillic only, Greek only, Arabic...) is allowed.
- **Content type.** Every JSON route (all of this Worker's) needs `Content-Type: application/json` (a charset is fine): `415 unsupported_media_type`.
- **Budgets per person** (`src/limits.js`, one counter in `login_fails`, `429 rate_limited` with `Retry-After`): publish, unpublish and delete together
  30 in 10 minutes; new drafts 120 an hour; pictures 60 in 10 minutes; invitations 20 an hour; site, post list and one post 2,000 in 10 minutes (the Quality report reads every published post one by one).
  The AI tools: text 15 in 10 minutes and 60 a day, pictures 6 in 10 minutes and 20 a day (`aitext`, `aitextday`, `aiimage`, `aiimageday`).

**GitHub requests in one publish.** A normal publish makes 2 to 3 (one GraphQL catalog read when the head changed, the post-index read when it is
stale, and the one commit); the build's picture checks add one read for each of `image`, `heroImage`, `emailImage` that is a site file outside
`assets/posts`, one for the live post when a picture field is kept from it, one for a rename and one for the author's photo; a head that moves
once repeats the whole check (never more than twice). The worst case is about 20 requests, under the Free plan's 50 a request, and one person can
start at most 30 such calls in 10 minutes (owner and admin only), so a publish cannot be used to amplify into thousands of GitHub calls.

### Publish status

`GET /v1/status/<40-hex commit>[?slug=<post slug>]` (any signed-in user) answers
`{ stage, steps: [{name, status}], etaSeconds, failedStep?, url? }`:

| stage | when |
| --- | --- |
| `queued` | no Actions run for the commit yet, or the run is waiting |
| `building` | the `build` job is running |
| `deploying` | `build` finished and `deploy` is running, or the run succeeded but the site does not serve the commit yet, or the run was cancelled (a newer run will carry the commit) |
| `live` | `https://mayobebros.com/build.json` reports this commit (checked first), or a later commit that holds it (compare answers `ahead` or `identical`; asked when the commit's run was cancelled, or when it has no run and the live build is newer than the commit) |
| `failed` | a job or the run failed; `failedStep` names the first failing step |

`etaSeconds` is the median of the last 10 successful deploys minus the time already spent (never below 0; `null` when
there is no history). `url` is the post's address, only when `live` and the post is in the live `data/search.json`.
At most 4 outbound requests per call, the token included (`url` is left out when there is no room for `search.json`).
A cancelled run is not a failure: `deploy.yml` runs in the concurrency group `pages` without cancel-in-progress, so a
pending run is cancelled when a newer one queues, and the newer deploy carries the older commit.

### Pictures and video (Phase D; built and tested locally, NOT deployed)
The app converts pictures and video before upload (`docs/media-conversion.md`); the Worker never trusts that and checks the bytes again (`src/media-spec.js`: a file is judged by its own bytes, never by name or the type the sender claims).
- **Draft media** (`PUT /v1/drafts/:id/media/:name`, the existing route): `.webp` pictures as before (250,000 bytes), plus `.webm` and `.mp4` (8,000,000 bytes each, EBML / `ftyp` checked) and `.vtt` (100,000 bytes, UTF-8, starts WEBVTT). Room per draft: 18 MiB of video and captions, 40 MiB per person (`too_many_files`, `files_too_large`); videos do not use up the pictures' room. A draft may not hold a name already on the site with other bytes (`picture_exists`).
- **Publish** takes the videos a post names (`::video[..](assets/video/<name>)`, `poster=`, `captions=`) from the draft's media or the live site; one that is neither is `422`, one whose live file differs is `409 picture_exists`. They go into the same ONE commit as the post.
- **Categories and labels** (owner and admin; `src/site-categories.js`, rules in `src/categories-schema.js`): the settings group `categories`. `GET /v1/site/settings` shows it as `groups.categories` (`values.categories`: every category, label and section with `slug`, `name`, `description` and `short` where the file has one; `limits`; `counts` of live articles by address). `PUT /v1/site/settings/categories {values, rev}` changes descriptions and short names and adds labels (an entry without `slug`: `{name, description}`, added last, slug made from the name by the site's `slugify`), in ONE commit of `content/categories.json` written in the file's own text. Slugs, names, pictures, the order, categories and sections never change here and nothing is removed. Answers like every group (`live_changed`, `invalid {fields}` keyed `categories.<i>[.labels.<j>[.sections.<k>]][.description|.short|.name]`), plus `added` on a save. The guard takes this kind of change only with `categoriesEdit` (set by this route alone), alone in its commit. Audit action `site.settings`, target `settings:categories` (counts and addresses, no text).
- **Pictures library** (`src/library.js`): `GET /v1/library[?folder=posts|heroes|topics|authors]` (every role) lists the WebP files of `assets/posts`, `assets/img/heroes`, `assets/img/topics` and `assets/img/authors` at the head (`{items, folders, more, max}`, at most 2000 items). `DELETE /v1/library/assets/posts/<name>.webp` (owner and admin) removes one article picture in ONE commit, only when no post (`data/post-index.json` "p", changed posts read again), no page, neither `site.config.json` nor `content/categories.json` and no open draft uses it: else `409 in_use {count, posts, pages, settings, drafts}`; `409 not_deletable` for the other folders; `503 index_stale` when the site cannot say. No upload: a picture arrives with its article. Audit action `library.deleted`.
- **Hero, page and category pictures** (owner and admin): `GET /v1/site/pictures` lists the slots (`site.config.json` `pageHeroes` keys as `hero:<key>`, `content/categories.json` entries as `cat:<category>/<label>/<section>`) with a revision; `PUT /v1/site/pictures {slot, rev, bytes (base64 WebP)}` makes ONE commit: `assets/img/heroes/<stem>-<8 hex of the bytes>.webp` and the one changed path written into the file's own text (every other byte as it was). Errors: `422 picture_invalid {reason, size, max}` (too_large, bad_file, too_wide, too_small, bad_shape), `409 live_changed` (with the live list), `409 picture_in_use` (the same bytes already on another slot), `403`, `503 catalog_unavailable`. Audit action `site.picture`. The old picture file stays on the site.
- **Last line of defence** (`guards.js`): added paths are limited to `assets/img/heroes|pages/<slug>.webp`, `assets/video/<slug>.mp4|webm|vtt` and the existing ones, each with its own ceiling and bytes check; `pageHeroes` and `content/categories.json` may change only their picture strings, to a hero or page WebP added in the same commit, and never gain or lose a key.

### Page texts (Phase E of the site-sync design; built and tested locally, NOT deployed)

`GET /v1/pages`, `GET /v1/pages/:slug` and `PUT /v1/pages/:slug` change the BODY of a file in `content/pages/` in one guarded commit. Nothing to set up: no migration, no new secret or variable; it needs the GitHub App that publishing already uses. What each page is lives in one registry, `src/pages-schema.js` (`PAGES`): legal pages are the owner's and need a reason of 10+ characters, company pages are the owner's and admins', the two status pages (`manage`, `newsletter`) are never editable. A new file in `content/pages/` is not editable until it has an entry (a test fails until then).

The commit guard (`guards.js`) checks the same rules again: the front matter block unchanged byte for byte, the same `{{tokens}}` and balanced blocks, an allow-list of tags and attributes, no `<` or `>` inside an attribute value, safe addresses, no hidden characters, at most 200 KB, every explicit `id` kept. `<noscript>` is refused, except the one plain note the Privacy Policy already holds. Audit action `page.updated` keeps the slug, the role, the reason's length and the commit, never any text. A page picture is a WebP under `assets/img/pages/` (banner shape, 1280 px or wider, 250 KB) sent in the same request and committed together with the text.

Limits: the page's `updated:` date is not changed by a save (the front matter must stay as it is); heading ids that are made from the heading text are not protected; the rules were run against the real pages and a fake GitHub, never against the live GitHub.

## Running it on your computer (development only)

```
node cms-worker/dev.mjs [--port 8790] [--repo <path>] [--reset]
```

- Needs Node 22.5 or newer (it uses `node:sqlite`).
- Listens on `127.0.0.1:8790` only. It is a dev server: never expose it.
- Uses the Worker's real code with a file-backed SQLite in place of D1 (`~/.cache/mayobe-cms-dev/cms.sqlite`, every
  migration applied once), an in-memory R2 (draft pictures are lost when it stops), and a **fake GitHub** loaded from
  the local repository (`content/posts`, `assets/posts`, `content/categories.json`, `site.config.json`, `data/*.json`).
- Publishing in dev commits only into that fake. The real repository and the live site are never touched. The fake
  has no Actions runs, so the status of a dev publish stays `queued`.
- Its own PEPPER and TOTP_KEY are made once and kept in `~/.cache/mayobe-cms-dev/secrets.json` (readable by you only).
- Email is fake too: every message is appended to `~/.cache/mayobe-cms-dev/outbox.jsonl` (readable by you only) and
  each email OTP is printed as `[mail] to=<address> code=<code>`. Nothing is sent. `MAYOBE_CMS_DEV_MAIL_FAIL=1`
  makes every send fail (the app then shows "mail unavailable").
- It prints an invitation key for the dev owner (`owner@dev.local`, the first author's name in `site.config.json`); the
  console line still says "invite code" because the app's e2e setup reads it.
  Accept it in the app built with `CMS_URL=http://127.0.0.1:8790`.
- `--reset` deletes the dev files in `~/.cache/mayobe-cms-dev/` (all dev users, drafts and secrets) before starting.
  It refuses, deleting nothing, when the folder holds any other file. The folder is set to mode 700 on every start.
  `MAYOBE_CMS_DEV_DIR` points it at another folder.
- The AI tools are fake too (`dev-ai.mjs`, behind `env.AI_FETCH`): save any made-up key in Settings > Connections and Claude, OpenAI and
  Gemini answer with small made-up streams and an 8-pixel JPEG. Nothing is sent and nothing costs anything. A word in what the editor sends
  changes the answer: `refuse`, `claude-down`, `fail`, `cut-off` (see "AI tools" below). A writer's stream leaves the dev server part by part.

Tests: `node --no-warnings --test scripts/tests/cms-*.test.mjs`.

## Deploy checklist (the owner only)

**Nothing in this section is to be run by anyone but the owner.** Each step creates a cloud resource, sets a secret or
changes the live service. Run the `wrangler` commands inside `cms-worker/` with
`NODE_OPTIONS=--dns-result-order=ipv4first` (wrangler has stalled on IPv6 on this network before), for example:

```
cd cms-worker
export NODE_OPTIONS=--dns-result-order=ipv4first
```

### Go-live order (do not skip)

1. **The site's generated files must be untracked first** (Plan 0, Task 7). While `post/` and the other built files are
   committed, the workflow's "Parity with the committed files" step fails on every CMS commit, because a CMS commit
   changes a post without the built pages.
2. **A site build that contains `data/post-index.json` must be live** before the CMS is used. Without it publish answers
   `503 index_stale`.
3. **Apply the migrations to a fresh D1** (step 5 below) before the first deploy.

### Steps

1. **Create the GitHub App with the helper** (run from `cms-worker/`; no dependencies, owner only):
   ```
   node scripts/github-app-setup.mjs
   ```
   It uses GitHub's App manifest flow: a local page (127.0.0.1) sends the manifest to GitHub, you press **Create GitHub App** once, and
   GitHub returns a one-time code that the script exchanges (`POST /app-manifests/{code}/conversions`). The App is private, has no webhook and
   only these permissions: Contents read and write, Actions read, Pages read, Metadata read. The files go to
   `~/mayobe-cms-secrets/` (`--dir` changes it; the script refuses a folder inside a git work tree; mode 0700 / 0600; `--force` overwrites):
   `app-id.txt`, `key.pem` (as GitHub made it), `key-pkcs8.pem` and `slug.txt`. The client secret and webhook secret are thrown away unseen.
   Nothing secret is printed. Then open the Install link it prints, choose **Only select repositories** and the site repository only, and run
   `node scripts/github-app-setup.mjs --installation`: it signs in as the App, refuses an installation on all repositories, on several, or on any
   repository other than `GH_OWNER/GH_REPO` from `wrangler.jsonc`, saves `installation-id.txt` and prints the three secret commands (step 6).
   `--check` (offline) and `--check --online` (asks GitHub for the App's permissions and fails on anything beyond the four) can be run any time.
2. **The key is already PKCS#8** (`BEGIN PRIVATE KEY`: the helper converts GitHub's PKCS#1 key and proves it signs). By hand instead:
   `openssl pkcs8 -topk8 -nocrypt -in key.pem -out key-pkcs8.pem`. Keep the files out of every repository; delete them once the secrets are set.
3. `npx wrangler d1 create mayobe-cms`, then put the printed `database_id` into `wrangler.jsonc`.
4. `npx wrangler r2 bucket create cms-media`
5. `npx wrangler d1 migrations apply mayobe-cms --remote` (applies every file not applied yet, each once; `0019_vault.sql` adds the key vault, see "Keys in the app" below, and can be repeated by hand; `0025_vault_ai.sql` lets the vault hold the AI keys, the Red List key and the AI settings; `0018_username_first_run.sql` adds
   usernames, the first-run columns and the temporary-password bookkeeping. It is **not idempotent**: wrangler records it as applied, so it is
   never run twice, and a second run by hand fails with "duplicate column name")
5a. **Email for the sign-in one-time passwords (OTPs)** (Resend, the same account and verified domain the newsletter uses; secret `RESEND_API_KEY`, variable `MAIL_FROM`):
   1. **First look at the domain's DMARC record** (Cloudflare dashboard > mayobebros.com > DNS > Records, a `TXT` record
      named `_dmarc`) and write down what it says. The newsletter is sent by Resend from the same domain, so nothing new
      is onboarded; this only confirms that mail from `admin@mayobebros.com` will pass DMARC.
   2. mayobebros.com is **already verified in Resend** (the newsletter needs it). Check it still shows Verified: Resend > Domains.
   3. Resend > API Keys > Create API key: permission **Sending access**, domain **mayobebros.com**. Put the key in your
      password manager first, then `npx wrangler secret put RESEND_API_KEY` (step 6). It is a different key from the
      one the comments and newsletter Worker uses, so either can be revoked alone.
   4. `MAIL_FROM` in `wrangler.jsonc` (`vars`) is `Mayobe Bros Admin <admin@mayobebros.com>`; change it only to another
      address on mayobebros.com.
   5. Send yourself one sample: `RESEND_API_KEY=re_... node scripts/cms-mail-test.mjs you@example.com --yes` (add `--dry`
      to read it first; `--kind alert` or `--kind notice` for the other two designs). Resend has no "verified recipients
      only" rule, so team addresses need no extra step before an invite.
   No real address belongs in this repository: they live only in Resend and in the CMS database.
6. Set the secrets (each command asks for the value; never put one in a file in the repository). **Save `PEPPER` in
   your password manager before you paste it**: Cloudflare never shows a secret again, and the owner-invite script
   needs the same value (see "If PEPPER is lost" below).
   ```
   npx wrangler secret put PEPPER
   npx wrangler secret put TOTP_KEY
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put GH_APP_ID
   npx wrangler secret put GH_APP_KEY < ~/mayobe-cms-secrets/key-pkcs8.pem
   npx wrangler secret put GH_INSTALLATION_ID
   ```
7. `npx wrangler deploy`
8. Check it answers: `curl -s https://mayobe-cms.mattmclean763.workers.dev/v1/nothing` prints `{"error":"not_found"}`.
9. Make the owner's first run (still in `cms-worker/`). Nothing secret goes in an argument or in your shell history:
   ```
   bash
   IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD
   CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node scripts/owner-invite.mjs --first-run --email <your email> --name "<your name as on the site>" --username <your username>
   unset CMS_PEPPER CMS_FIRST_PASSWORD
   ```
   (`CMS_FIRST_PASSWORD` is the initial password you choose; nothing is exported, and `unset` comes before the wrangler commands.)
   It prints the address the temporary password will go to (check it is yours), two `wrangler d1 execute` commands and a check:
   run them in order, then sign in to the app with your username and the initial password
   within 24 hours; see "Usernames, first run and temporary passwords" above for the rest. The older invitation key
   (`--email <your email> --name "<name>"`, valid 7 days, accepted in the app with the email OTP) still works.

### Lost access (owner)

Nobody is above the owner, so these are run by hand from `cms-worker/` (they print `wrangler d1 execute` commands; you
run them, nothing is sent by the script):

- **The account is paused** after wrong tries (it lifts by itself within an hour), **or locked after 100 wrong OTPs in
  a row** (it does not lift by itself): `node scripts/owner-invite.mjs --email <your email> --unlock` and run the two
  commands it prints (no `CMS_PEPPER` needed). If the OTPs were wrong but the password was right, someone may know your
  password: use `--reset` instead and choose a new one. A member's pause or lock is cleared by the owner in the app
  (`POST /v1/team/:id/unlock`, audited as `team.lock_cleared`).
- **Password, authenticator and backup OTPs all lost:** a fresh start for the owner account (the profile stays):
  ```
  IFS= read -rs CMS_PEPPER
  CMS_PEPPER="$CMS_PEPPER" node scripts/owner-invite.mjs --email <your email> --reset
  unset CMS_PEPPER
  ```
  It prints a new 16-character invitation key (valid 7 days) and the commands; they clear the password and
  authenticator, delete the backup OTPs and every session, forget every device, clear the pause and add the invite.
  Run them in order, then accept the invite in the app (with the email OTP) and set everything up again.
  `CMS_PEPPER` must be the same value as the Worker's `PEPPER` secret, or the key will not be accepted.

- **A key or sender saved in the app cut your email off** (a new key Resend turned out to refuse, or a sender that is not verified): the app
  needs email to sign you in on a new device, so undo it from the command line, outside the app. The app offers "Save anyway" only when the
  service could not be reached, never for a key the service refused, so this is rare. Run from `cms-worker/`; the Worker then uses the
  `wrangler secret` and `vars` again, and every change takes up to 30 seconds to be seen everywhere:
  ```
  npx wrangler d1 execute mayobe-cms --remote --command "DELETE FROM vault WHERE name='RESEND_API_KEY'"
  npx wrangler d1 execute mayobe-cms --remote --command "DELETE FROM app_settings WHERE name='MAIL_FROM'"
  ```
  The first removes the Resend key saved in the app, the second the sender saved in the app. Use only the one that is wrong. The same two
  commands with another name from the lists in "Keys in the app" remove any other key or setting saved in the app. Sign in again with the
  OTP; if the `wrangler secret` itself is wrong, change it with `npx wrangler secret put RESEND_API_KEY`.

#### If PEPPER is lost

Cloudflare cannot show a secret again, so the only readable copy of `PEPPER` is the one in your password manager. If
that copy is lost, sign-ins keep working, but the owner-invite script can no longer make a working `--reset` key, so a
lost owner account could not be recovered. If the secret itself is replaced, every stored password hash, backup OTP
and invitation key stops matching: nobody can sign in, accept an invite or use a backup OTP. Either way, recover now:
Authenticators (`TOTP_KEY`), drafts, profiles and the activity log are not affected.

1. Make and save a new value: `openssl rand -base64 48`, store it in the password manager, then (in `cms-worker/`)
   `npx wrangler secret put PEPPER` and paste it.
2. Reset the owner with the NEW value: `IFS= read -rs CMS_PEPPER`, then
   `CMS_PEPPER="$CMS_PEPPER" node scripts/owner-invite.mjs --email <your email> --reset`, `unset CMS_PEPPER`, run the commands it prints in order, and accept the invite in the app (password, email OTP, authenticator, backup OTPs again).
3. Reset each member from the app's team page (`POST /v1/team/:id/reset`) and give each one their new invitation
   key; pending invites made before step 1 no longer work and must be made again.

### What each secret is

| Secret | What it is | How to make it |
| --- | --- | --- |
| `PEPPER` | A long random string mixed into every stored password hash, backup OTP and invitation key. Keep a copy in your password manager (Cloudflare cannot show it again; `owner-invite.mjs` needs it as `CMS_PEPPER`). If it changes or is lost, nothing stored matches any more: follow "If PEPPER is lost". | `openssl rand -base64 48` |
| `TOTP_KEY` | 32 random bytes that encrypt the two-step sign-in secrets. Changing it breaks every two-step setup. | `openssl rand -base64 32` |
| `GH_APP_ID` | The GitHub App's numeric App ID. | From the app's settings page |
| `GH_APP_KEY` | The GitHub App's private key, PKCS#8 PEM (`BEGIN PRIVATE KEY`). | Step 2 above |
| `GH_INSTALLATION_ID` | The id of the app's installation on the site repository. | From the installation's settings address |
| `SITE_WILDLIFE_ENGAGE_TOKEN`, `SITE_WILDLIFE_NEWS_TOKEN` | Optional, per extra website (`SITE_<ID>_...`): the admin tokens of that website's own readers' Workers (comments and reactions; newsletter). Without one, that website's screens say they are not connected. | The `ADMIN_TOKEN` of each of that website's Workers |
| `IUCN_API_TOKEN` | Optional: the key of the IUCN Red List API v4, for the editor's Red List check of the Wildlife website (`POST /v1/sites/<site>/iucn/verify`). Sent to `api.iucnredlist.org` only, never shown or logged. Without it the check answers 503 `not_set_up` and everything else works. It is one of the keys managed in the app (see "Keys in the app"): a value saved there wins, and this secret is used when there is none. | Ask for a token at `https://api.iucnredlist.org`, then paste it in the app (Settings > Connections), or `npx wrangler secret put IUCN_API_TOKEN` (the owner only) |

The plain settings (`SITE_ORIGIN`, `GH_OWNER`, `GH_REPO`, `GH_BRANCH`) are the `vars` in `wrangler.jsonc`.

### Keys in the app (Settings > Connections; design 2026-12-15, Part K; built and tested locally, NOT deployed)

The owner can change an API key inside the app instead of `wrangler secret put`, and the change reaches every app and every job at once,
because the apps never hold a key: they talk to this one Worker. Only the **owner** sees the screen and the server refuses everyone else
(`403 forbidden`: the menu entry is hidden for admins and publishers, but that is only a courtesy).

**Which keys are managed where**

| Name | Where it lives | Test before it is saved |
| --- | --- | --- |
| `RESEND_API_KEY` | the app (vault), else the Cloudflare secret | `GET /domains`, then ONE real message to the owner's own address sent with the NEW key |
| `CF_API_TOKEN` | the app, else the Cloudflare secret | Cloudflare token verify; with `CF_ACCOUNT_ID` set also the statistics read |
| `ENGAGE_ADMIN_TOKEN` | the app, else the Cloudflare secret | the comments server's `GET /v1/admin/stats-day` for yesterday, read like the rollup reads it |
| `GOOGLE_SA_KEY` | the app, else the Cloudflare secret | a real token request from the service account |
| `GOOGLE_GSC_CLIENT`, `GOOGLE_GSC_SECRET`, `GOOGLE_GSC_REFRESH` | the app, else the Cloudflare secrets | a token request once all three are set (until then it is saved and says it is checked later) |
| `ANTHROPIC_API_KEY` (Claude key) | the app, else the Cloudflare secret | `GET https://api.anthropic.com/v1/models?limit=1`, the key in `x-api-key`, `anthropic-version: 2026-10-21` |
| `OPENAI_API_KEY` | the app, else the Cloudflare secret | `GET https://api.openai.com/v1/models`, the key in `Authorization: Bearer` |
| `GEMINI_API_KEY` (Google) | the app, else the Cloudflare secret | `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=1`, the key in `x-goog-api-key` (never in the address) |
| `IUCN_API_TOKEN` (Red List key) | the app, else the Cloudflare secret | one lookup of the lion (`Panthera leo`) at the Red List, the editor's own question (`askRedList` in `src/iucn.js`) |
| `CF_ACCOUNT_ID`, `CWA_SITE_TAG`, `GSC_PROPERTY`, `MAIL_FROM` (plain settings, not secret) | the app (`app_settings`), else the `vars` of `wrangler.jsonc` | only a format check, the same one the jobs use |
| `AI_CLAUDE_MODEL`, `AI_OPENAI_MODEL`, `AI_IMAGE_MODEL`, `AI_ACCESS` (plain settings, not secret) | the app (`app_settings`), else a `var` of the same name when it is a valid value, else the default below | only a format check (see "The AI tools" below) |
| `PEPPER`, `TOTP_KEY`, `GH_APP_ID`, `GH_APP_KEY`, `GH_INSTALLATION_ID` | **only** `wrangler secret put`; never changeable from the app (`400 kept_on_server`) | not applicable: they are the root of trust, so a stolen session must not be able to take the server over with them |

**How it works.** `getSecret(env, name)` is the vault row when there is one, else `env[name]`: the Cloudflare secrets keep working and
nothing has to be moved first. "Remove" in the app deletes the vault row and the Worker's own value is used again. A value is sealed with
AES-256-GCM (`src/crypto.js`) under a key derived by HKDF from `TOTP_KEY` with its own label (`vault-v1`), and the NAME is bound as
additional data together with the row's version (`NAME:VERSION`), so a database copy alone shows nothing, a ciphertext copied to another name
opens nothing and a row put back to an older version opens nothing (a restore seals the value again under its new version). **Consequence: changing
`TOTP_KEY` also makes every saved key unreadable** (the screen says "unreadable"; set the key again or Remove it). Each isolate keeps the
decrypted values for 30 seconds, keyed by each row's version, so a change in another isolate is live within 30 seconds and one in this
isolate at once. The cache is one per isolate (not per binding object, so a fresh binding wrapper cannot make it miss; `VAULT_CACHE_KEY` exists
only so that tests with several databases do not share it). The stats cron reads the vault in the same D1 batch that takes its lease, so its
subrequest count is unchanged. When the vault cannot be read (D1 down, a missing table, a changed `TOTP_KEY`), the Worker runs on the values set on
the server, writes ONE console warning a minute (never a value) and the Connections screen shows a banner saying the saved keys could not be read.

**The AI tools (added 2026-12-24; the names, their rules, their tests and their readers only: the AI routes are a later step).** Claude
(Anthropic) writes, OpenAI is the second writer, Gemini (Google) makes pictures. Their three keys and the Red List key are secrets like the
others (one line, 16 to 512 characters, no space; the last 4 shown for 24 or more). Four plain settings go with them:

| Setting | What it may be | Default |
| --- | --- | --- |
| `AI_CLAUDE_MODEL` (Claude model) | exactly one of `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-fable-5-2` (`AI_CLAUDE_MODELS` in `src/vault.js`) | `claude-opus-5-6` |
| `AI_OPENAI_MODEL` (OpenAI model) | lower-case letters, digits, dots and hyphens, 2 to 61 characters (`/^[a-z0-9][a-z0-9.-]{1,60}$/`) | `gpt-6.2-sol` |
| `AI_IMAGE_MODEL` (Gemini picture model) | the same characters, 2 to 81 (`/^[a-z0-9][a-z0-9.-]{1,80}$/`) | `gemini-nano-banana-3` |
| `AI_ACCESS` (who can use the AI tools) | `owner`, `admins` or `team` (`AI_ACCESS_VALUES`) | `team` |

- **Reading them.** `aiSetting(env, name)` answers the value saved in the app, else the Worker's own variable of that name when it passes the
  check above (a placeholder or a mistyped value does not), else the default (`AI_DEFAULTS`); it is never empty. A key is read with
  `getSecret(env, name)` like every other key. `src/iucn.js` reads the Red List key this way now, so a key saved in the app wins and the
  `wrangler secret` still works.
- **What the screen is told** (`GET /v1/settings/connections`). Every name that was there is told exactly as before. Each of the four AI
  settings has one more field, `default`, in every state: `{ name, kind: 'plain', set, source, value, updatedBy, updatedAt, default }`. When
  nothing is saved and the Worker has no valid value it is a not-set row like any other (`set: false, source: 'none', value: ''`) with the
  default beside it, so the value in use is `value` when `set` is true and `default` otherwise. No new `source` exists.
- **What each test proves.** One free read with the NEW key: 200 means the key is real and active (`checked: ["The key is active",
  "Credit is not checked here: the first use shows it"]`). It does **not** prove that the account has credit: no free call says that. 401 or
  403 (for Google also 400, which is how it answers a key it does not know) is a refusal (`part: "key"`, final); 429 is `part: "limit"`; any
  other answer, a redirect, no answer and no answer in 10 seconds are `part: "connection"`. `limit` and `connection` may be saved anyway, as
  for every key; `key` never. The Red List test passes only on the Red List's own answer for the lion; 401 or 403 is "The Red List refused this key."
- **One way out.** The three AI services are called through `env.AI_FETCH` when it is a function, else `fetch` (the AI routes use the
  same one, so one stand-in covers the tests of both); the Red List through `env.IUCN`, as the editor's check always did. Only the status of
  an answer is read: its body is never copied into an answer, an error or a log, and a key is only ever in a header.
- **The database.** `0025_vault_ai.sql` adds the eight names to the two closed `CHECK` lists of `0019` (SQLite cannot change a `CHECK`, so
  the two small tables are made again and their rows copied; the sealed values are untouched and still open). **Apply it before, or with, this
  Worker's deploy.** Without it everything that worked keeps working and the new names are read from the Worker's own values and the
  defaults, but SAVING one of the eight is refused by the database (`500 server_error`: the app says something went wrong on the server).
  A test (`scripts/tests/cms-vault-ai.test.mjs`) keeps the database's lists and `SECRET_NAMES` / `PLAIN_NAMES` equal.

**After a key moves into the app, the old `wrangler secret` stays valid until you delete it.** It is the fallback when the vault cannot be read, and
it is still a working key: once the app holds the new one, delete the old secret (`npx wrangler secret delete NAME`) or revoke it at the provider, so
one key is left. Removing a key from the app also removes its previous value (the one-step history goes with the row); "Restore previous" works
only while the key is in the app. A restored value keeps the "saved although its test had failed" mark it had.

**Rules** (all enforced by the server, tested in `scripts/tests/cms-vault.test.mjs`; the AI names also in `scripts/tests/cms-vault-ai.test.mjs`):
- A value is write-only: no route returns it, no audit row, error, log or email holds it. The screen shows "Set in the app" or "Set on the
  server", the last 4 characters of a single-line token (never more; none for a key file), who changed it and when.
- Every write needs a fresh authenticator OTP in the same session (`POST /v1/settings/step-up`, valid 5 minutes, shares the sign-in
  lockout counters). No authenticator on: no write.
- The value is tested before it is saved. A failed test refuses the save and says which part failed in plain words. "Save anyway" exists
  only right after a test that could not reach the service (a lost connection, a timeout, an answer it does not know, or the service's own rate
  limit) for that exact value (within 10 minutes), is recorded as forced and says so in the notice email. A definite refusal (a refused key, token
  or sender, a missing permission) is final: the server answers `canSaveAnyway: false`, refuses `skip_after_fail` and the app shows no button.
- Tests have their own budget, apart from the email OTP budget: 5 tests in 10 minutes and 30 a day for the owner (`vaulttest`, `vaultday` in
  `src/limits.js`), 429 with `Retry-After`. A test that carries a value needs the same fresh authenticator OTP as a save, so a stolen session alone
  cannot use the Worker to check stolen keys or to send mail. The Resend test message is not counted in the shared 200-a-day mail budget.
- No test follows a redirect (`redirect: 'manual'`; a redirect answer is a failed test) so a key is never sent to another host.
- The previous value is kept one step: "Restore previous" swaps current and previous.
- Every change is an audit row (`vault.put`, `vault.delete`, `vault.restore`, `vault.plain.put`, `vault.plain.delete`, `vault.step_up`; a name,
  who, never a value) and an email to the owner ("A connection key was changed").
- 30 calls of the screen in 10 minutes (the `vault` bucket in `src/limits.js`), bodies at most 16 KB, control and bidirectional characters
  refused, also when written as a JSON escape inside a key file; a key file is read as JSON and only `client_email` and `private_key` are kept.
- The hint (the last 4 characters) is shown only for a single-line token of 24 characters or more.
- A table that does not exist yet (migration `0019` not applied) or a failed read is the same as an empty vault: the Worker's own values
  are used and nothing breaks.

**Owner's steps** (the first is in the go-live checklist, step 21a): apply `0019` (and `0025` for the AI names), deploy, sign in, open Settings, check that each key you
already set with `wrangler secret put` shows "Set on the server", then change one key to see the whole path (OTP, test, saved, email, Activity).
Development: `node cms-worker/dev.mjs` answers every key test "yes" unless the value has the word `invalid` in it (`devKeyServices` in `dev.mjs`),
so a screen test can make a test fail and pass; nothing leaves the computer. For the AI keys and the Red List key the same server also knows
`unreachable` (a lost connection, which may be saved anyway) and, for the AI keys, `busy` (the service's own "too many requests").

**Not verified:** real answers from Resend, Cloudflare and Google for the tests (written from their documentation and checked only against
fakes), live D1 (the vault statements ran on Node's SQLite), CPU time on Workers, Windows and macOS. For the AI names: real answers from
Anthropic, OpenAI, Google's Gemini API and the Red List to a good and to a refused key (the Anthropic address, version header and model
names were read in Anthropic's documentation on 2026-12-24, where `x-api-key` is called the older of its two key headers and is still
accepted; the OpenAI and Gemini default model names and the Red List's answer to a refused key were not looked up), and `0025` on live D1.

### AI tools (2026-12-24; built and tested locally, NOT deployed)

Claude is the main writer, OpenAI the second, Gemini makes the pictures. Code: `src/ai.js` (routes and provider calls), `src/ai-prompts.js`
(the tools, the check of what the editor sends, the prompts), `src/ai-image-blocks.js` (the pictures' fixed words), `dev-ai.mjs` (the dev
stand-in). Tests: `scripts/tests/cms-ai.test.mjs`. The routes exist for the first website as `/v1/ai...` and for every website as
`/v1/sites/<site>/ai...` (feature `ai` of both kinds of website).

| Route | Answer |
| --- | --- |
| `GET /v1/ai` | `{ allowed, text: { ready, providers }, image: { ready }, limits: { text: { window, day }, image: { window, day } }, format }`. `providers` holds `claude` and `openai` as each has a key; `format` is `markdown` (first website) or `html` (wildlife); `limits` are the budgets (per 10 minutes, per day). The owner also gets `models: { claude, openai, image }`. Someone the tools are not open to gets `allowed: false` with everything else off. Never a key or a part of one. |
| `POST /v1/ai/text` `{ tool, input, avoid? }` | The writer's own streaming body, **untouched**, with the provider's `content-type`, `x-ai-provider` (`claude` or `openai`) and `x-ai-model`. |
| `POST /v1/ai/image` `{ subject, shape, use, heading?, category? }` | Gemini's own JSON answer, **untouched**, with `x-ai-provider: gemini` and `x-ai-model`. `shape`: `16:9`, `1:1`, `4:3`, `3:4`. `use`: `cover`, `section`. `heading` is the first website's (with `use: "section"`), `category` a wildlife website's. |

- **The Worker never parses an answer.** The free plan gives a request about 10 ms of CPU, so the Worker checks the session, the role and the
  budget, builds the request, waits for the first byte and hands the provider's body on as it comes. The app's main process reads the stream.
  Only a failed answer is read (8 KB at most) and only for `error.type`. No provider's words, and no other header of theirs, are passed on.
- **Keys.** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` from the key vault (else the Worker's own secret): a saved key is what
  switches its tools on. A key goes out in a header and is never in an answer, an audit row or a log. Models: `AI_CLAUDE_MODEL`,
  `AI_OPENAI_MODEL`, `AI_IMAGE_MODEL` (`aiSetting`); the caller cannot choose one.
- **Who.** `AI_ACCESS`: `owner` (the owner only), `admins` (owner and admins), `team` (everyone; the default). Checked on every route
  (`403 forbidden`); the website is checked first as for every site route (`404`).
- **One way out:** `env.AI_FETCH` when it is a function, else `fetch`. A redirect is never followed. No first byte within 30 seconds (120
  for a picture) is a failure (`AI_TIMEOUT_MS` shortens both, for tests); once the stream has started nothing cuts it.
- **Order of the writers.** Claude when it has a key. OpenAI when Claude has no key, when the app sends `avoid: "claude"` (after a refusal or
  a stream that broke), or when Claude fails before its stream starts: no answer, a redirect, 401, 402, 403, 404, 429, any 5xx (529
  included). Decided by the HTTP status and `error.type` only, never by a message.
- **Claude** (`POST https://api.anthropic.com/v1/messages`): `x-api-key`, `anthropic-version: 2026-10-21`,
  `anthropic-beta: server-side-fallback-2026-07-01`; body `model`, `max_tokens`, `stream: true`, `system`, one user message,
  `output_config: { effort }` (`medium` for draft, expand and continue, `low` for the rest; JSON tools add
  `format: { type: "json_schema", schema }`) and `fallbacks: "default"`. No sampling settings, no `thinking`, no prefill, no `tool_choice`.
  A 400 is asked once more without the beta header and `fallbacks`; a second 400 is `provider_failed` (`reason: "request"`) and OpenAI is
  not asked.
- **OpenAI** (`POST https://api.openai.com/v1/chat/completions`): `model`, `messages` (`developer`, then `user`), `stream: true`,
  `max_completion_tokens`, `reasoning_effort`, and for JSON tools a strict `response_format` of type `json_schema`.
- **Gemini** (`POST https://generativelanguage.googleapis.com/v1beta/interactions`): `x-goog-api-key`, `Api-Revision: 2026-05-20`; body
  `{ model, input: [{ type: "text", text }], response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio, image_size: "1K" },
  generation_config: { thinking_level: "minimal" } }`. A failure is told by the HTTP status alone.
- **Tools** (a closed list; `input` is checked strictly: unknown fields refused, every text capped, 24,000 characters in all):

  | Tool | `input` (characters at most) | Effort | Output limit | Answer |
  | --- | --- | --- | --- | --- |
  | `draft` | `title` 200, `instruction?` 600, `tone?`, `category?` 80, `label?` 80 | medium | 16,000 | a full article |
  | `outline` | `title` | low | 2,000 | headings with a line each |
  | `intro`, `conclusion` | `title`, `body?` 20,000 | low | 2,000 | text |
  | `faq` | `title`, `body?` | low | 4,000 | text |
  | `continue` | `title`, `body` (the **last** 3,000 characters are sent) | medium | 5,000 | text |
  | `expand` | `text` 6,000 | medium | 8,000 | text |
  | `rewrite` | `text` 6,000, `mode`: `improve`, `shorter`, `longer`, `formal`, `casual`, `fix`, `simpler`, `natural` | low | 6,000 | only the rewritten text |
  | `headlines` | `topic` 200, `category?` | low | 3,000 | JSON `{ headlines: [{ title, why }] }` (8) |
  | `seo` | `title`, `body` | low | 3,000 | JSON `{ seoTitle, metaDescription, keywords: [], excerpt }` |
  | `proofread` | `text` 12,000 | low | 6,000 | JSON `{ corrections: [{ original, suggestion, reason }], summary }` |
  | `social` | `title`, `body` | low | 4,000 | JSON `{ posts: { x, facebook, linkedin, instagram } }`, each with `[POST_URL]` |

  Tones: Professional, Casual, Friendly, Authoritative, Conversational, Academic. `title`, `topic`, `category`, `label` are one line.
- **Prompts.** Adapted from the two old projects, keeping each website's voice. The answer is Markdown for the first website and, for a
  wildlife website, only the HTML `src/wildlife-html.js` accepts. The model is told never to invent statistics, sources, quotations or
  personal experience and to leave a visible note instead (`[check: source for this figure]`); nothing asks for a keyword density; the
  lengths fit the output limit. What the editor sends travels inside `<editor_...>` tags and is declared material, not instructions.
  Nothing of the readers (comments, subscribers, addresses) is ever in a prompt.
- **Pictures' prompts** are the old projects' own, word for word: first website `<subject>, <IMAGE_STYLE_SUFFIX>` for a cover and the
  "Editorial photograph for article section" form for a section; wildlife `<subject>`, the technical line, the paragraph of the category
  (animals, birds, insects, plants, posts; anything else: animals) and the list of what must not be produced. The fixed words say "16:9"
  whatever the shape: `aspect_ratio` decides. A test pins every block by its SHA-256.
- **Budgets** per person, counted before a provider is asked: text 15 in 10 minutes and 60 a day; pictures 6 in 10 minutes and 20 a day.
- **Audit.** One row per call: `ai.text` or `ai.image` (`{ tool, provider, model, site }`, `after` when Claude was skipped), or
  `ai.text_failed` / `ai.image_failed` (`{ tool, site, tried }`). Never the text, the picture or a key. The Worker saves and publishes
  nothing of an answer.
- **Errors** (fixed sentences): `403 forbidden`, `409 not_set_up` (no key for what was asked), `422 invalid { fields }`,
  `429 rate_limited` (`Retry-After`), `502 provider_failed { reason, provider, message, tried: [{ provider, reason }] }` with `reason` one of
  `key`, `credit`, `limit`, `busy`, `connection`, `model`, `request`.
- **Dev server.** `env.AI_FETCH` answers the three addresses with made-up, correctly shaped bodies (`dev-ai.mjs`). Words in what the editor
  sends (any letter case): `refuse` (Claude's stream ends with `stop_reason: "refusal"`; a picture: `200` with `status: "failed"` and no
  picture, which is a guess), `claude-down` (Claude answers 529, OpenAI answers), `fail` (every service answers 500), `cut-off` (the writer
  stops at its limit: `max_tokens` / `length`). A key with `invalid`, `busy` or `unreachable` in it is refused first, as for the key tests.

**Not verified:** any real answer of Anthropic, OpenAI or Gemini (only fakes were asked: a real call costs money); that each provider
accepts the request exactly as built (the shapes were given from their current documentation); how Gemini reports a failure or a refused
picture (mapped by HTTP status only); CPU time on Workers; that a stream handed on by a deployed Worker is not buffered by Cloudflare.

### Accounts and team (design 2026-12-15, Part A; built and tested locally, NOT deployed)

Migration `0020_account_changes.sql` (the tables `email_changes` and `step_up_once` and the index `users_username_fold`; every statement `IF NOT EXISTS`, so it can be applied twice; apply it with the rest: `npx wrangler d1 migrations apply mayobe-cms --remote`).
Code: `src/account.js`, `src/owner-guard.js`, `src/username-db.js`, the notice emails in `src/mail.js`, the budgets in `src/limits.js`. Tests: `scripts/tests/cms-accounts.test.mjs`.

**Proofs.** Every change below needs a fresh authenticator OTP (`POST /v1/me/step-up {otp, purpose?}`, any role; `403 step_up_required` asks for it, `409 totp_off` when the authenticator is off).
- Without a `purpose` the OTP opens the **shared 5-minute window** (the same one as the key vault). It is enough for: my sign-in name, and the owner's name or username edit of a member.
- With `purpose` `email`, `authreset` or `delete` it gives a **single-use proof for that one action, good 2 minutes**, bound to the session that gave it (table `step_up_once`, one row per session and purpose; a
  second OTP is needed for every use). It is required for: starting an email change (mine or the owner's for a member), the owner resetting a member's authenticator, and the owner deleting a member. The
  shared window is NOT accepted for these three. A proof is taken by one atomic statement, so two requests with one proof give one success.

- **My sign-in name** `PUT /v1/me/username {username, key}`: the first-run rules (3 to 30 of `a-z 0-9 . _ -`, lower case, never a reserved word, never an "@"), unique, shared window and the password key.
  Takes effect at once; other sessions stay; the old name is not reserved; the person gets a fixed-wording notice. **Names are compared with separators and look-alikes folded**: `mclean.mbaga`, `McLean_Mbaga`,
  `mcleanmbaga` and `rncleanmbaga` are one name (`usernameSkeleton()` in `src/username.js`: lower case, no `.` `_` `-`, `rn` = `m`, `vv` = `w`, `0` = `o`, `1` and `i` = `l`). This is checked for
  invitations, first run, my own change and the owner's edit; the unique index `users_username_fold` (separators and case only) stops the database taking two of those even if a script tries.
- **My email** `POST /v1/me/email {newEmail, key}` (needs the `email` proof and the password) then `POST /v1/me/email/confirm {otp}`: table `email_changes` (one pending request per person). An 8-character email OTP
  (HMAC-keyed and bound to the person, never stored plain, 10 minutes, 5 tries counted by one atomic statement, one use) goes to the NEW address only. On success the email changes, every OTHER session ends, and the
  OLD address gets a notice. **Trusted computers stay trusted** (the person still holds the account; only an owner's authenticator reset marks them untrusted). 3 requests an hour.
  A taken address and a free one give the SAME status, body and headers, and the same database statements up to the mail step (a decoy row with an unsent OTP; nothing is sent; only the owner's Activity shows
  `account.email_change_taken`). The one thing that cannot be hidden is time: the free path waits for the mail service, the taken path does not. A free address whose OTP mail cannot be sent is **an error**
  (`503 mail_unavailable`, the pending row is removed), never a silent success.
- **My authenticator** `POST /v1/me/authenticator/reset {key, totp | backup}` returns a NEW pending seed; the old seed keeps working until `POST /v1/me/authenticator/confirm {code}` accepts the first OTP of the
  new one, which then makes new backup OTPs, ends the other sessions and tells the person.
- **Sign out everywhere else** `POST /v1/me/sessions/end-others` -> `{ended: n}`; a notice is sent only when something was ended.
- **The owner over a member** (owner only; the owner is never a target, and the last active owner can never be demoted, switched off or deleted: the check is inside the same SQL statement, so two
  requests at once cannot remove it; since the routes also refuse owners as targets, that check is a second lock that no route can reach today, tested by interleaving and by reading the statements):
  - `PATCH /v1/team/:id/identity {name?, username?}` (shared window): applied at once, sessions kept, the member told at their own address. The name follows the invitation rules (2 to 60 characters, no team words
    such as "Mayobe", "Admin", "Support", no look-alike spellings or mixed scripts, not a site author's name, not another member's); the username follows the rules above.
  - `PATCH /v1/team/:id/identity {email}` (the `email` proof; the email goes ALONE, 422 otherwise) starts the same confirmed change as for oneself: the OTP goes to the NEW address only (fixed text, no
    member name) and **the owner types it**: the member reads it to the owner, the owner enters it in Team > Manage (`POST /v1/team/:id/email/confirm {otp}`). Only then does the email change; every session
    of the member ends; the OLD address is told, after the change. A mistyped address therefore gets one OTP and nothing else: the member's sign-in mail still goes to the address on the account.
  - `POST /v1/team/:id/authenticator/reset` (the `authreset` proof): turns the member's authenticator off, ends their sessions and **marks their computers untrusted** (they get an email OTP at the next
    sign-in); they set up a new authenticator at the next sign-in.
  - `DELETE /v1/team/:id` (the `delete` proof): only a switched-off member who published nothing, has no author page, and is **named as author nowhere on the live site**: no draft the app published, no post
    file (read from `data/post-index.json`, field `u`, or from the files themselves when the index is older), no entry of `authors` in `site.config.json` and not the default author. If the site cannot be read in full, the
    answer is `503 catalog_unavailable` or `503 index_stale` and nothing is deleted. Open drafts and their pictures go. Audit rows keep their meaning: before the delete each of the person's rows gets
    `actor_label` ("Name (username)") in its detail, so Activity still shows who did it. **The site must be rebuilt and pushed once after this change** so `data/post-index.json` carries `u`; until then
    a delete reads the post files one by one and refuses (`index_stale`) when more than 40 changed.
  The team list adds `lastSeen` and `deviceCount`.
- **Mail budgets, two classes of notice.** These routes never use the shared 200-a-day pool without limits. **Low-risk** ("you were signed out everywhere"): per person 3 an hour and 10 a day (`MAIL_BUDGET`); past it the action still works and the notice is skipped and audited as `account.notice_skipped`. Email OTPs: 10 a day per person, and 100 account mails a day in all (past a budget: `503 mail_unavailable`).
  **Security notices** (`CRITICAL_NOTICES`: a new sign-in name, the old address after an email change, the owner's edit of a member, the owner's authenticator reset) are never skipped by those budgets, because someone with a stolen session could burn them first with "sign out everywhere". They have their own cap, `CRITICAL_CAP` 20 a day **per account that is told** (key `nc:<user id>`, never the person who acted, never shared with the low-risk class). When that cap or the CMS's daily pool has no room, the change is refused **before it changes anything** with `503 notice_unavailable` (username change, email confirm by the person or the owner, the owner's name or username edit, the owner's authenticator reset), so there is no takeover step without its alert. Exceptions: a member delete sends no notice (the account is gone), so it has no check; the notice of the person's own authenticator confirm lives in `profile.js` (`totpConfirmRoute`) and keeps that file's own rules; and a notice that Resend itself fails to deliver after the change is audited `mail.fail`, not undone. The sign-in OTP mail keeps its room.
- **Cleanup.** The daily housekeeping (03:00 UTC) removes pending email changes that ran out and one-action proofs older than a few minutes.
- **Lockouts, stated plainly (M9).** A wrong password, authenticator OTP or backup OTP here counts on the same per-account counter as sign-in (10 in 15 minutes, doubling, capped at an hour), so anyone who
  knows a team email and holds a session of that account (or a stolen one) can lock that account out for a while. This is the owner's chosen lockout and is not changed here.
- **Audit** (actor, target and the names of the fields changed, never a value, address, OTP or seed): `account.step_up`, `account.username`, `account.email_change_started`, `account.email_change_taken`,
  `account.email`, `account.authenticator_reset_started`, `account.sessions_end_others`, `account.notice_skipped`, `team.identity`, `team.identity_refused`, `team.email`, `team.authenticator_reset`, `team.delete`.
- **Limits:** `account` 30 per 10 minutes, `emailchange` 3 an hour, `emailconfirm` 10 per 10 minutes, `identity` 30 an hour, `teamemail` 10 an hour, `teamdanger` (reset, delete) 10 an hour; a refusal is `429` with `Retry-After`.
- Not verified live: real Resend sending of the new notice emails, D1 (the migration was run on the node:sqlite shim with foreign keys on), and the last-owner guard and the delete batch under real D1 concurrency.

### Comments from the website (Phase C of the site-sync design; built and tested locally, NOT deployed)
Owner and admin only (`requireSession` roles; a publisher gets `403`). All of it is a proxy of the engage Worker's admin routes (`worker/`): `ENGAGE_ORIGIN` and the token (`ENGAGE_ADMIN_TOKEN`, the key vault's value else the Worker's own secret) never leave this Worker, and every answer is rebuilt field by field, so a commenter's name, address or hash cannot reach the app.
- **Routes** (`src/comments.js`): `GET /v1/comments/feed?since=<id>` (no `since` = a baseline: newest id and the counts; at most 50 rows, shared for 15 seconds by every app), `GET /v1/comments?status=pending|needs_reply|all&cursor=<id>` (the screen's list, 30 a page, newest first, post titles from `data/search.json`), `POST /v1/comments/:id/approve|spam|delete` (an optional `{slug}` body is only for the audit row), `POST /v1/comments/:id/reply {body}` (2 to 1,500 characters, the engage Worker's own limit; hidden or line-break characters are refused with a field message).
- **Engage Worker** (new, `worker/src/comment-feed.js`, behind its usual Bearer admin token and the 60-per-10-minutes admin throttle): `GET /v1/admin/comments/feed?since=&limit=` (comments of any status newer than `since`, id ascending, `needsReply` by the same rule as `scripts/qa-sync.mjs`) and `GET /v1/admin/comments/inbox?view=&before=&limit=` (the list). Rows hold `id, slug, status, reasons, at, excerpt (160 characters), isReply, isQuestion, needsReply` and nothing else. Deploy the engage Worker (`worker/`, `wrangler deploy`) BEFORE the CMS Worker.
- **Errors:** `503 comments_off` (no address or token), `502 comments_unavailable` (the engage Worker did not answer, refused the token or sent something unreadable; the app's own session is never touched), `404 not_found`, `409 comment_deleted`, `409 cannot_reply`, `422 invalid {fields: {body}}`.
- **Audit:** `comment.approved`, `comment.spam`, `comment.deleted`, `comment.replied` with the comment id (and slug); a reply also keeps the person's display name; never any comment text. **Limits:** `comments` 200 and `commentact` 60 per 10 minutes.
- **Polling, not push:** the app asks the feed every 60 seconds while a person is signed in and unlocked (that also keeps the server session in use, so the one-hour lock timer is not what ends it while the app is open and unlocked: the 15-minute idle lock of the app still applies). Nothing is heard while the app is closed; the existing held-comment email still goes to `REVIEW_EMAILS`.
- Development: `node cms-worker/dev.mjs --comments` (a fake of the engage routes in memory, `cms-worker/test/fake-engage.mjs`; `POST /__dev/comments/arrive` adds a held comment). Tests: `scripts/tests/cms-comments.test.mjs`, `scripts/tests/comment-feed.test.mjs`.

### Google Search Console (Stats, Task C1; the owner sets these by hand)

The stats cron can save Search Console clicks, impressions and positions every day (kept 16 months) and check
whether each article is on Google (URL Inspection). It does nothing until a Google credential AND `GSC_PROPERTY` are
set; until then the app shows "not connected". The owner puts the secrets in with `npx wrangler secret put <NAME>` (in
`cms-worker/`); nobody else, and no tool in this repo, ever sees them. Use ONE of the two ways:

| Name | Kind | What it is |
| --- | --- | --- |
| `GOOGLE_SA_KEY` | secret | Service account: the whole JSON key file (it holds `client_email` and `private_key`). In Google Cloud, enable the Search Console API, make a service account, download its JSON key, then add the service account's email address as a **Restricted** user of the property in Search Console (Settings > Users and permissions). |
| `GOOGLE_GSC_CLIENT`, `GOOGLE_GSC_SECRET`, `GOOGLE_GSC_REFRESH` | secrets | OAuth, used only when `GOOGLE_SA_KEY` is not set: a desktop OAuth client id and secret, and the refresh token that `node scripts/google-gsc-auth.mjs` prints once to your terminal (it never writes it to a file; you paste it into `wrangler secret put GOOGLE_GSC_REFRESH`). The Google account must be a user of the property. **Set the OAuth consent screen's publishing status to "In production"** (Google Auth platform > Audience): a project left in "Testing" makes Google end the refresh token after 7 days, and the job then fails every hour with "Search Console refused the sign-in". The service account has no such limit and is the better choice. |
| `GSC_PROPERTY` | var (`wrangler.jsonc`) | The property exactly as Search Console names it: `sc-domain:mayobebros.com` (a Domain property) or `https://mayobebros.com/` (a URL-prefix property). The file holds a placeholder; it is not a secret. |

What it does: one Search Console day a run (the day 3 days back, **Pacific Time** as Google reports it), then one older
day per run until 16 months are stored; the top 1,000 pages and top 1,000 search wordings per day, written one day at a
time in one batch. URL Inspection checks each live article at most once in 7 days, at most 40 a run and fewer when the
run's 40-subrequest budget is short (the next run goes on). A 403 is recorded in `st_jobs` as "Search Console refused the
service account" (or "...the sign-in") and nothing is written. Local development never calls Google: the dev server sets
none of these, so the routes answer `connected: false`. Apply migration `0016_stats_external.sql` before the Worker.

### Cloudflare Web Analytics (Stats, Task C3; the owner sets these by hand)

The stats cron can save the visits, page views and the three Core Web Vitals (LCP, INP, CLS, the 75th percentile of each
day) that Cloudflare Web Analytics measured in real visitors' browsers, one finished **UTC** day a run (yesterday, from 03:00 UTC so late beacons are in;
then one older day per run, 60 days back; Cloudflare keeps only about 31 days, so older days are recorded `lost` and our copy is the permanent history). These are Cloudflare's own sampled numbers: a separate source
that is never added to the counter's. It does nothing until all three are set; until then the app shows "not connected".

| Name | Kind | What it is |
| --- | --- | --- |
| `CF_API_TOKEN` | secret | The same token the counter already uses: Cloudflare API token with **Account > Account Analytics > Read** on this account (it reads the GraphQL Analytics API). Nothing new to create if the stats already work. |
| `CF_ACCOUNT_ID` | var (`wrangler.jsonc`) | The same account id as the counter. |
| `CWA_SITE_TAG` | var (`wrangler.jsonc`) | The Web Analytics site tag of mayobebros.com: 32 hex characters (Cloudflare dashboard > Web Analytics > the site; it is also the `token` in the beacon snippet). The file holds a placeholder. Not a secret. |
| `STATS_ACCOUNT_OFF` | var (`wrangler.jsonc`) | The account's Worker requests in a UTC day at which the budget guard switches the visit counter off. Default 85,000 (85% of the Free plan's 100,000); this account is on a paid plan (it logs 190,000 to 280,000 a day), so it is 1,000,000. A whole number from 85,000 to 100,000,000; anything else keeps 85,000. | Owner |

Apply migration `0017_stats_cwa.sql` before the Worker (`npx wrangler d1 migrations apply mayobe-cms --remote`). A 401 or 403
is recorded in `st_jobs` as "Cloudflare refused the token for Web Analytics" and nothing is written. A site tag Cloudflare does not know is "The Web Analytics site tag was not found". **First deploy check:** the
GraphQL field names (`rumPageloadEventsAdaptiveGroups` with `sum { visits }`, `rumWebVitalsEventsAdaptiveGroups` with
`quantiles { largestContentfulPaintP75 ... }`) were written from Cloudflare's changelog and public examples, not from a
live answer. After the first run look at `st_jobs` (job `cwa`): a day with "Page speed numbers were not available for this
day" means the vitals question was refused (a field name is wrong) while visits are fine. LCP and INP are read as
microseconds (one constant, `US_PER_MS` in `src/stats/cwa.js`) and a negative value means "no data". Local development never calls Cloudflare.

What the job does when things go wrong (so you can read `st_jobs`, job `cwa`): a refused token, a wrong field name, a timeout or a
5xx is recorded `failed` and retried every hour, and it **never** uses up older days (only a 400 that Cloudflare answers for a day
inside the last 28 days counts toward giving that day up after 6 tries; a 400 for an older day is `lost`). A site tag that matches
nothing is not stored as 0 visits: an empty day whose nearest saved neighbour (either side) has 50 or more visits is a gap in
Cloudflare's data and is saved with visits and page views NULL ("no events recorded", never 0); any other empty day is checked once
against the 7 days before it and, if the tag has never shown an
event, the job records "The Web Analytics site tag was not found or has no data yet" and writes nothing. Visits count real
visitors only (`bot: 0`); compare one day with the Cloudflare dashboard after the first run to confirm they match. The sample
interval of each day is saved (`sample_interval`; `sampled` is 1 when it is above 1).

**The breakdowns of the same day (job `cwa_dims`, migration `0022_stats_cwa_dims.sql`, added 2026-12-16).** After the day job has saved a day,
the cron asks Cloudflare once more for that day's top pages (`requestPath`), referrers (`refererHost`), countries (`countryName`), device types
(`deviceType`) and browsers (`userAgentBrowser`), one GraphQL question with five groups (`rumPageloadEventsAdaptiveGroups`, the same filter as the
visits question: site tag, `bot: 0`, the exact UTC day), top 50, 30, 30, 10 and 15 rows by page loads. Each day is written in one batch to
`st_cwa_dim_day(day, dim, key, visits, views)`; what is not in the top rows is one `(other)` row (page loads only, no visits: visits of different
rows overlap, so only the day's own total is a visit count). The job follows the day job (the newest saved day first, then one older day a run, 60
days back, only days the day job saved; a day it marked `lost` is skipped; a day with no page loads needs no question and is recorded with the
note "no events recorded"). If Cloudflare refuses a field name the question is asked again one dimension at a time (only while the run has room
for all five and the write), the other dimensions are saved and the day's `st_jobs` row (job `cwa_dims`) says which one was refused ("Some
breakdowns were not available: browser"); if every field is refused the day is recorded `failed` (not counted toward giving up) and retried
every hour. The cost is declared as 3 of the run's 40 calls. The app reads it with `GET /v1/stats/cloudflare/dims?dim=page|referrer|country|device|browser&range=...`
(owner and admin; contract: `docs/superpowers/specs/2026-12-16-stats-live-and-redesign.md`). **First deploy check:** the five field names were
written from Cloudflare's documentation and public examples, not from a live answer; after the first run read `st_jobs` (job `cwa_dims`) and
`SELECT dim, COUNT(*) FROM st_cwa_dim_day GROUP BY dim`. `countryName` may come back as a name or as a code: the app shows what is saved.

## Stats (the visit counter's rollup, the budget guard and the Stats screens)

The 15-minute cron in this Worker (`wrangler.jsonc` `triggers.crons`, `src/stats/cron.js`) reads the visit counter's raw points from Workers
Analytics Engine (AE, the dataset the engage Worker writes), rolls finished Dar es Salaam days up into D1 tables, keeps the counter inside the
free plan, and the app's Stats screens read those tables through `GET /v1/stats/...`. The owner's step-by-step list, with the check after each
step, is `docs/superpowers/plans/2026-12-14-stats-go-live-checklist.md`. **Nothing here has been deployed or run against Cloudflare or Google;
everything was tested against fakes and a local SQLite.** Details for Claude: `CLAUDE.md`, section "Stats: the visit counter and the app's Stats screens".

### Order (do not skip)

1. `cd worker && npx wrangler d1 migrations apply mayobe-engage --remote`, then `cd worker && npx wrangler deploy` (the counter's route and AE binding).
2. `cd cms-worker && npx wrangler d1 migrations apply mayobe-cms --remote` (the five stats migrations below, in order; `0022` is the Cloudflare breakdowns).
3. Fill in the vars in `wrangler.jsonc` and set the secrets with `npx wrangler secret put <NAME>` (table below).
4. `cd cms-worker && npx wrangler deploy` (the cron starts). Then the site: `stats.enabled: true` in `site.config.json`, build, push.

Run every `wrangler` command with `NODE_OPTIONS=--dns-result-order=ipv4first`. Only the owner runs them.

### Migrations (wrangler applies each file once; `0014`, `0016`, `0017` and `0022` can be repeated by hand, `0015` cannot)

| File | What it adds |
| --- | --- |
| `0014_stats.sql` | The daily rollup tables (`st_page_day`, `st_dim_day`, `st_page_src_day`, `st_event_day`, `st_engage_day`, `st_hour`, `st_quality_day`) and the cron's own tables (`st_jobs`, `st_rate_log`, `st_budget`, `st_lock`). |
| `0015_published_author.sql` | `drafts.published_author_id` and `published_author` (two `ALTER TABLE ADD COLUMN`; a second run by hand fails with "duplicate column", no damage): who published a post, so a publisher sees only their own posts. No backfill: older posts are in nobody's publisher scope. |
| `0016_stats_external.sql` | Search Console: `st_gsc_page_day`, `st_gsc_query_day`, `st_gsc_inspect`. |
| `0017_stats_cwa.sql` | Cloudflare Web Analytics: `st_cwa_day`. |
| `0022_stats_cwa_dims.sql` | Cloudflare Web Analytics breakdowns: `st_cwa_dim_day` (day, dim page/referrer/country/device/browser, key, visits, views). Every statement is `IF NOT EXISTS`; apply it before deploying this Worker (the cron's new job `cwa_dims` reads and writes it). |

### Vars and secrets the stats code reads

| Name | Kind | Purpose | Who sets it |
| --- | --- | --- | --- |
| `CF_ACCOUNT_ID` | var | The Cloudflare account id (32 characters; not a secret). Placeholder until filled in. | Owner, in `wrangler.jsonc` |
| `ENGAGE_ORIGIN` | var | The engage Worker's address; the cron calls its day route (the path and the token are what matter when `ENGAGE` is set). | Already set |
| `ENGAGE` | service binding (`wrangler.jsonc` `services`) | The engage Worker called by name, not through its public workers.dev address (a Worker may not fetch another Worker of the same account over workers.dev: Cloudflare can refuse it at its edge, error 1042, before the engage Worker sees the request). The stats cron, the key test and the comments proxy use it first and fall back to `ENGAGE_ORIGIN`. The named Worker (`mayobe-engage`) must exist in the account. | Added to `wrangler.jsonc`; takes effect with `wrangler deploy` |
| `LIVE_CACHE_MS` | var (optional) | Shortens the 10 s / 30 s share of today's live questions (see "Live figures" below); never lengthens it. Tests set 0. Leave it unset. | Nobody |
| `STATS_DATASET` | var | The AE dataset name, `mayobe_hits`. | Already set |
| `GSC_PROPERTY` | var | The Search Console property (`sc-domain:...` or `https://.../`). Placeholder until filled in. | Owner |
| `CWA_SITE_TAG` | var | The Web Analytics site tag (32 hex characters; not a secret). Placeholder until filled in. | Owner |
| `STATS_ACCOUNT_OFF` | var | The account's Worker requests in a UTC day at which the budget guard switches the visit counter off (default 85,000 for the Free plan; 1,000,000 here, the account is on a paid plan). | Owner |
| `SITE_ORIGIN`, `GH_OWNER`, `GH_REPO`, `GH_BRANCH` | vars | The site and the repository (the guard reads the rate file and `site.config.json`; Search Console reads the article list). | Already set |
| `CF_API_TOKEN` | secret | A Cloudflare API token with only **Account > Account Analytics > Read** (the AE SQL API and the GraphQL Analytics API). | Owner: `npx wrangler secret put CF_API_TOKEN` |
| `ENGAGE_ADMIN_TOKEN` | secret | The engage Worker's `ADMIN_TOKEN`, the same value. | Owner: `npx wrangler secret put ENGAGE_ADMIN_TOKEN` |
| `GOOGLE_SA_KEY` | secret | Search Console, service account: the whole JSON key file. Wins when both ways are set. | Owner |
| `GOOGLE_GSC_CLIENT`, `GOOGLE_GSC_SECRET`, `GOOGLE_GSC_REFRESH` | secrets | Search Console, sign-in route (`node scripts/google-gsc-auth.mjs`). | Owner |

Claude never sets a secret and no secret is written in any file. The base secrets (`PEPPER`, `TOTP_KEY`, `GH_APP_ID`, `GH_APP_KEY`,
`GH_INSTALLATION_ID`) are above. The guard commits `content/stats-rate.json` through the same GitHub App (Contents write), so no new key exists.
Tests and the dev server put fakes on `env` (`CLOUDFLARE`, `GOOGLE`, `GITHUB`, `STATS_SUBREQ`, `CF_TIMEOUT_MS`); they are not settings.

### What runs every 15 minutes (`*/15 * * * *`)

In this order: `guard` (lowers the counter's send rate before the free plan runs out; Cloudflare's allowance is a UTC day), `rollup`
(up to 3 finished days, newest first), `engage` (yesterday's comments, reactions, reads and sign-ups, from 01:00 Dar es Salaam),
`engage_catchup`, `gsc`, `cwa`, `cwa_dims`, `inspect`. A lease stops two runs overlapping. The whole run may make 40 calls (fetches and D1 calls) and a job
that does not fit waits for the next run; the Free plan allows a Cron Trigger only 10 ms of CPU, so each day is written in one batch.

### Live figures: Real time and today so far (2026-12-16)

AE is limited to 10,000 read questions a day for the whole account, so today's live questions are shared. One server instance asks each question
at most once in 10 s (`LIVE_CACHE_MS` in `src/stats/routes.js`) or, for the ones that change slowly (today's hours, today's visitors,
today's keys, the 30-minute visitors), once in 30 s, whoever asks and whichever route needs it; a failed answer is never kept. `GET /v1/stats/realtime`
asks **one** grouped AE question for the last 30 whole minutes (grouped by each view's second, page, rate, flags, channel, referrer host, country,
device class and browser: the per-minute series, the lists and the latest arrivals are all worked out from that one answer) plus the 30-minute
visitors, today's hours and today's visitors (the last two are shared with the Overview). So a call costs 4 AE questions at most, and a poll
every 15 s costs about 2.5 on average. The app must not poll faster than every 15 s (it keeps its own budget of 2,400 calls a day per person). Every
range route that includes today (Overview, Posts, a post, every dimension route) adds today's live views to the rolled finished days: the
rollup takes finished days only, so a day is never counted twice; today's part is labelled partial (`today`, `partial`) and a key only today has
shows no visitor mean. If AE cannot answer, today is a gap with the reason `live_unavailable`, never 0. The answer holds no visitor hash, IP
address or user agent: the arrivals are `{t, path, title, country, channel, device}` only.

### When the cron's `engage` job says `engage_failed (status 404)`

`st_jobs` (job `engage`) carries a plain reason after the status, from `engageWho()` in `src/stats/rollup.js`:
"the answer is not from the engage Worker" (a wrong host, or Cloudflare's own page), "the engage Worker has no stats-day route: deploy worker/"
(an engage Worker deployed before `GET /v1/admin/stats-day` existed: it answers an authenticated call with `{"error":"Not found."}`),
or "answered by the engage Worker". To tell them apart, call the route with the admin token yourself:
`curl -H "Authorization: Bearer <ADMIN_TOKEN>" "https://<engage address>/v1/admin/stats-day?day=2026-12-15"` (200 with `"source":"engage"` = deployed; a 404
`{"error":"Not found."}` = deploy `worker/`). With the `ENGAGE` service binding the cron no longer depends on the public address at all.

### Reading Data quality in the app

Stats > Data quality lists each source (the counter, engage, Search Console, Cloudflare), the last time each job ran, the days with a gap and why
(`pending`, `failed`, `gave_up`, `lost`, no points), and what was set aside (bots, floods, bad requests, capped views).

- **Not connected:** the server has no credentials for that source (a placeholder var or a missing secret). Nothing is saved and nothing is asked.
- **Connected, nothing saved yet:** the credentials are set, the job has not saved a day yet (it needs a few runs; Search Console fills the newest day first, then one older day a run).
- **Failing:** the last attempt was refused or timed out. The row shows a short fixed reason (never a secret); older numbers stay on screen. The job retries by itself every hour (Search Console, Cloudflare) or every run (rollup, up to 3 failed attempts a day).
- A day with no counted visit is a gap, never a zero.

You can read the same facts with `npx wrangler d1 execute mayobe-cms --remote --command "SELECT job, day, status, tries, rows, error FROM st_jobs ORDER BY at DESC LIMIT 20"`.

### Development only

`node cms-worker/dev.mjs --seed-stats` fills the stats tables with 400 made-up days. Loopback-only controls (they exist only in `dev.mjs`, never in
`src`): `POST /__dev/gsc` (Search Console connected or not, empty or full), `POST /__dev/cwa` (Cloudflare Web Analytics connected, empty, full or
failing), `POST /__dev/fail` (the next N requests to a path fail), `POST /__dev/delay` (slow answers) and `GET /__dev/stats/calls`. The dev server
calls neither Cloudflare nor Google, so the real services' answers are not tested by it.

## Passkeys (Part P, built locally, NOT deployed)

Off until BOTH vars are set (otherwise every passkey route answers `404 passkeys_off` and `GET /v1/auth/passkey/available` says `{available:false}`): `PASSKEY_RP_ID` (the stable host, for example `admin.mayobebros.com`; a passkey is bound to it for life, so choose it once and use the exact admin host, not a shared parent) and `PASSKEY_ORIGIN` (`https://` plus the same host, no path or port; the host must equal the RP ID or end with `.` + RP ID). Add them under `vars` in `wrangler.jsonc` (this file was left alone by the passkey work: add the two lines yourself); the Worker must answer on that host, because the browser page `/passkey/l` (sign in) and `/passkey/r` (add) is served from there. Apply migration `0021_passkeys.sql` first. A public suffix (`workers.dev`, `pages.dev`, `github.io`, `co.uk`, `co.tz`...) is refused as an RP ID (`passkeys_misconfigured`). `PASSKEY_ALLOW_LOCALHOST=1` is accepted only with `PASSKEY_RP_ID=localhost` and `PASSKEY_ORIGIN=http://localhost:<port>` and is set only by `node cms-worker/dev.mjs --passkeys`.

How it works: the app starts a pairing (`POST /v1/auth/passkey/begin`: id, poll secret, a 6-digit number and a link, the device label and who is asking; 2 minutes, single use, 5 tries) and polls. The person opens the link on any device (QR code), the page shows the device label, the place and browser of the asker and a plain warning ("Only approve if you started this sign-in yourself..."), the person unlocks the passkey and types the number the app shows. The number is never in the link, the QR code or the page. ADDING a passkey uses the same number matching (`POST /v1/me/passkeys/begin` returns `number`, `label`, `from`; the number is typed on the page). A wrong number rotates the challenge and counts a try; the 5th ends the pairing. ES256 only, attestation `none`, user presence and verification required, own strict CBOR and DER readers on WebCrypto, 5 passkeys per person (counted for the current RP ID only), a counter rollback ends the passkey (`suspect`) and tells the owner. A passkey replaces the password and the authenticator OTP; the email OTP on a new device, the hard lock set by repeated wrong OTPs, deactivation and the per-network limits still apply.

Decisions and rules:
- **Passkey sign-in is not held back by the password-guess backoff** (I3): a wrong-password history of the account must not stop its owner from signing in with a passkey. The poll and device-OTP routes reserve only the network's slot. They still respect `otp_locked_at` (the owner-cleared hard lock), deactivation, the per-network limits and the pairing's own counters.
- **Recovery paths end passkeys** (B), in the same atomic batch as the change: the owner's reset of a member's password or authenticator, the owner's change of a member's email or sign-in name, and switching a member off (a switched-on account starts with no passkeys). Deleting a user cascades. A person's OWN password or authenticator change keeps their passkeys and sends the `passkeys_remain` critical notice (fail closed, `503 notice_unavailable`).
- **Notice first** (I5): adding, removing and the owner's removal reserve room in the critical-notice budget and send the person's alert BEFORE the change is committed; when the alert cannot go the answer is `503 notice_unavailable` and nothing changed. If the write fails after the alert went, the row is audited `passkey.notice_without_change`. The team route never removes the owner's own passkeys: the owner uses `/v1/me/passkeys` with a fresh proof, and removal always notifies.
- Renaming needs its own single-use authenticator OTP proof, like removing. `userHandle` is required at sign-in and must equal the stored one. Backup eligibility is stored at registration and must match on every assertion (BS may change and is stored). A credential made for another RP ID is listed as "needs adding again" and cannot sign in; if the RP ID is ever changed, every passkey must be removed and added again (the old rows are kept only so the person can see and remove them).
- Signatures with a high S value are NORMALISED, not refused: some authenticators (TPM) legitimately produce them and WebCrypto accepts both forms, so refusing would lock real users out for no security gain.
- Anonymous `begin` has three limits: per network 30 per 10 minutes, per device 10 per 10 minutes, and 2000 a day for the whole Worker.
- **The owner's break-glass reset ends passkeys too** (review N-1): `owner-invite.mjs --reset` now revokes every active passkey of the owner and kills their open pairings in the same SQL (the same two statements as `endPasskeys()`; a test runs the generated SQL on the SQLite fake and checks `revoked_at`). `--unlock` is not a recovery (it only clears the lockout) and leaves passkeys alone; `--first-run` and `--renew-first-run` act only on an owner with no password yet, who cannot have passkeys.
- **The session of a passkey sign-in is written only if nothing changed** (review N-7): the insert of the session row carries extra conditions in the SAME statement: the passkey that approved is still not revoked and the pairing is still the one that was collected (plus the existing active user and unchanged password hash). A reset or removal that lands between the poll's reads and the write gives the generic refusal and no session. A test makes each of the three changes happen between the read and the insert.
- **Notices are all or nothing** (review N-3): a passkey notice goes to the person and, for a member, to the owner. Room for BOTH copies is checked first (the person's cap of 20 a day and the CMS's daily pool); with room for only one, nothing is sent, the change is refused (`503 notice_unavailable`) and for the after-the-fact notices (a counter rollback) the skip is audited as `passkey.notice_skipped`. If a notice went out and the change then lost a race (the passkey was already gone), the row `passkey.notice_without_change` is written and the answer is a plain 404. The email cannot be taken back; the audit row is the honest record.
- **Limits that are documented, not fixed** (reviews M-1 and N-6). (1) The relying party ID check refuses a built-in list of 23 common shared suffixes and hosts (for example `co.tz`, `workers.dev`, `pages.dev`), not the full public suffix list: a suffix such as `trycloudflare.com` or `r2.dev` is not on it, and a parent domain of the host is accepted. Use the exact admin host and never a shared one. (2) The global begin cap (2000 a day) is counted before the body is read, so junk POSTs can fill it and nobody can start a passkey sign-in until the window ends; password sign-in is not affected. A Cloudflare rate-limit rule on `/v1/auth/passkey/begin` is recommended. With the CMS's daily mail pool (200) full, adding or removing a passkey answers `503 notice_unavailable` (fail closed on purpose).
- The page cannot be reloaded: the fragment holding the one-time value is removed from the address bar at once; a reload says "This link is not valid, has run out, or this page was reloaded. Start again in the app." Cancel in the app only makes the app forget the poll secret (nobody can finish that sign-in); the link itself runs out after 2 minutes.

App: Sign-in window "Sign in with a passkey" (QR code, short copyable link, the number in large type, who is asking, a 2-minute countdown, Cancel, plain results Signed in / Timed out / Not approved, and the email OTP step with "Send it again" for a computer the account never used), Account > Passkeys (list with name, created, last used, synced or this device only, "needs adding again"; add with name + password + a fresh authenticator OTP; rename and remove each with their own OTP; "Not available yet" when off), Team > Manage (list and remove a member's passkeys).

Tests: `node --no-warnings --test scripts/tests/cms-passkey.test.mjs`; server mutations: `node scripts/tools/passkey-mutations.mjs` (every one must turn the test red); app mutations `node scripts/tools/passkey-app-mutations.mjs`; app unit tests `admin-app/test/passkeyApp.test.ts`; browser tests `admin-app/e2e/passkey.spec.ts` (needs `node cms-worker/dev.mjs --passkeys`, which the spec starts itself, and a Chromium: set `E2E_CHROMIUM=<path>` when Playwright's own download is not installed). The ceremony page is driven by a real Chromium with its virtual authenticator (resident key, user verification). Not verified: real phones, Windows Hello, Touch ID, Chrome's hybrid (phone) QR flow, the live host, migration 0021 on real D1.
