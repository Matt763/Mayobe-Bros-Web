# Owner's go-live checklist: admin app and CMS server (2026-12-09)

Plain steps to put the admin app and its server live for the first time. Do them in this order, one at a time.
**"Owner only"** means the step creates something in the cloud, sets a secret, sends mail or changes the live site:
nobody else (and no agent) runs it. Claude can sit with you, read outputs and check results, but only after you say so.
Commands with `wrangler` run inside `cms-worker/` with `export NODE_OPTIONS=--dns-result-order=ipv4first` first.
Full details for every step: `cms-worker/README.md` ("Deploy checklist" and "Lost access").

## A. The site first (Plan 0 steps still open)

1. **Owner only.** Push the Plan 0 work and the admin branch to `main` (after the usual ancestor check).
   Check after: GitHub Actions "Build and deploy" runs and its "Parity with the committed files" step passes.
2. **Owner only.** Confirm the `github-pages` environment allows only `main`, then set the repository variable
   `PAGES_VIA_ACTIONS` to `true` (GitHub > Settings > Secrets and variables > Actions > Variables) and switch
   GitHub Pages to "GitHub Actions" (Settings > Pages).
   Check after: the next push deploys from Actions; `node scripts/check-live.mjs` prints `ok`.
3. **Owner, with Claude.** Plan 0 Task 7: the generated files leave git (`.gitignore`, untrack, commit), then push
   (owner only). A CMS commit changes only a post, so while built pages are still tracked every CMS publish fails parity.
   Check after: `node scripts/check-live.mjs` prints `ok` again.
4. Check that the live site serves `https://mayobebros.com/data/post-index.json`.
   Check after: the address answers 200 with JSON (without it, publish answers `index_stale`).

## B. GitHub App

Steps 5 to 7 use one helper, `cms-worker/scripts/github-app-setup.mjs` (run from `cms-worker/`). It makes the App with ONE click through
GitHub's "App manifest flow", writes the secrets to a new folder OUTSIDE every repository (`~/mayobe-cms-secrets/`, owner-only permissions),
prints nothing secret, and never runs wrangler or sets a secret itself. Nothing is created until you press the buttons on GitHub.

5. **Owner only.** `node scripts/github-app-setup.mjs`. A page opens (or open the address it prints); press **Continue to GitHub**, then
   **Create GitHub App**. The App has no webhook and only these permissions: Contents read and write, Actions read, Pages read, Metadata read.
   Check after: the folder holds `app-id.txt`, `key.pem`, `key-pkcs8.pem` and `slug.txt`; `node scripts/github-app-setup.mjs --check --online`
   lists exactly those four permissions.
6. **Owner only.** Open the Install link the script printed, choose **Only select repositories**, pick the site repository only, press Install.
   Check after: `node scripts/github-app-setup.mjs --installation` says the installation covers only the site repository
   (it refuses "All repositories" and a wrong repository) and saves `installation-id.txt`.
7. **Owner only.** Save the files of `~/mayobe-cms-secrets/` in your password manager. The key is already PKCS#8 (`BEGIN PRIVATE KEY`): no
   `openssl` conversion is needed. The three `wrangler secret put` commands are steps 18 to 20 below (the script prints them with the exact file
   names); delete the folder after step 20.

## C. Database and storage

8. **Owner only.** `npx wrangler d1 create mayobe-cms`, then put the printed `database_id` into `cms-worker/wrangler.jsonc`.
9. **Owner only.** `npx wrangler r2 bucket create cms-media`.
10. **Owner only.** `npx wrangler d1 migrations apply mayobe-cms --remote` on this NEW, empty database.
    Check after: it lists migrations `0001` to `0013` as applied (0013 assumes no older data). If you deploy from the branch `worktree-admin-cms`, that
    folder also holds `0014` to `0017` (the Stats tables) and `0018_username_first_run.sql` (usernames, the first run and temporary passwords): they are
    applied in the same command and the list then runs to `0018`. That is correct. If `0001` to `0017` are already applied, the same command applies
    only `0018`, once (it is not idempotent; wrangler records it, so it is never run twice). The same branch also holds `0019_vault.sql` (the key
    vault: `vault`, `app_settings` and `step_up`); it is applied in the same command, the list then runs to `0019`, and `0020_account_changes.sql` (account management, step 21b) comes after it, and it is safe to apply again
    (every statement is `IF NOT EXISTS`).

## D. Email for the one-time passwords (OTPs)

11. **Owner only.** Look at the `_dmarc` TXT record of mayobebros.com in the Cloudflare DNS page and write down what it says.
    If there is none, first check that Resend's DKIM and SPF records are verified in Resend.
12. **Owner only.** CMS emails go through **Resend**. mayobebros.com is already verified there for the newsletter: open Resend > Domains
    and check it still says Verified. Nothing is onboarded in Cloudflare any more.
13. **Owner only.** Resend > API Keys > Create API key, permission **Sending access**, domain **mayobebros.com**. Put the key in your password
    manager FIRST, then `npx wrangler secret put RESEND_API_KEY` (step 20). `MAIL_FROM` in `wrangler.jsonc` (`vars`) is already
    `Mayobe Bros Admin <admin@mayobebros.com>`; change it only to another address on mayobebros.com.
14. **Owner only.** Send yourself one sample: `RESEND_API_KEY=re_... node scripts/cms-mail-test.mjs you@example.com --yes`
    (`--dry` reads it without sending; `--kind alert` or `--kind notice` for the other designs). Look at it on your phone, in light and dark.
    Resend has no verified-recipients rule: team members need no extra step before you invite them.

## E. Secrets (names only; values never go in a file or in the repository)

15. **Owner only.** Make `PEPPER` (`openssl rand -base64 48`) and **save it in your password manager first**.
16. **Owner only.** `npx wrangler secret put PEPPER` and paste it.
17. **Owner only.** Make and set `TOTP_KEY` (`openssl rand -base64 32`, then `npx wrangler secret put TOTP_KEY`). Never change it later.
18. **Owner only.** `npx wrangler secret put GH_APP_ID` (the number in `app-id.txt`, step 5).
19. **Owner only.** `npx wrangler secret put GH_APP_KEY < ~/mayobe-cms-secrets/key-pkcs8.pem` (the folder stays until step 20).
20. **Owner only.** `npx wrangler secret put GH_INSTALLATION_ID` (the number in `installation-id.txt`, step 6; after saving `~/mayobe-cms-secrets/` in the password manager, delete that folder), then `npx wrangler secret put RESEND_API_KEY` (from step 13).
    Check after: `npx wrangler secret list` shows exactly these six names: `PEPPER`, `TOTP_KEY`, `GH_APP_ID`, `GH_APP_KEY`, `GH_INSTALLATION_ID`, `RESEND_API_KEY`.
    There are no session or JWT secrets (sessions are random tokens stored as SHA-256). Email is Resend (`RESEND_API_KEY`); there is no `EMAIL` binding.

## F. Put the server live

21. **Owner only.** `npx wrangler deploy` in `cms-worker/`. From that branch the Worker also starts the stats cron (every 15 minutes). Until you set the
    two stats secrets (`docs/superpowers/plans/2026-12-14-stats-go-live-checklist.md`, step 12), its `guard` and `rollup` jobs are recorded `failed`
    in the database every 15 minutes. That is expected and harmless.
22. Check it answers: `curl -s https://mayobe-cms.mattmclean763.workers.dev/v1/nothing` prints `{"error":"not_found"}`.

21a. **Owner only, after step 29 (you can sign in).** The key vault (Settings > Connections): `0019` is applied (step 10) and the Worker is deployed (step 21).
    Open **Settings** in the app (owner only: admins and publishers have no such entry and the server answers 403 to them). Check that every key you set
    with `wrangler secret put` shows **Set on the server**: they keep working, nothing has to be moved. Then change ONE key to see the whole path (a new
    Resend key is the best one: it sends a real test message to your own address first): the dialog asks for an authenticator OTP, tests the new
    value, saves it, an email "A connection key was changed" arrives, Activity lists it. **Remove** goes back to the server's own value.
    **Which keys are managed where:** the seven secrets (`RESEND_API_KEY`, `CF_API_TOKEN`, `ENGAGE_ADMIN_TOKEN`, `GOOGLE_SA_KEY`, `GOOGLE_GSC_CLIENT`,
    `GOOGLE_GSC_SECRET`, `GOOGLE_GSC_REFRESH`) and the four plain settings (`CF_ACCOUNT_ID`, `CWA_SITE_TAG`, `GSC_PROPERTY`, `MAIL_FROM`) can be changed in the
    app (the app's value wins; Remove returns to `wrangler`'s). `PEPPER`, `TOTP_KEY`, `GH_APP_ID`, `GH_APP_KEY` and `GH_INSTALLATION_ID` stay `wrangler secret`s
    and cannot be changed from the app, on purpose. If you ever replace `TOTP_KEY`, every key saved in the app becomes unreadable: set each again.
    Details: "Keys in the app" in `cms-worker/README.md`. Afterwards delete the old `wrangler secret` of every key now kept in the app
    (`npx wrangler secret delete NAME`): it stays valid, and is the fallback, until you do. **If a key or sender saved in the app ever cuts your email off**
    (new-device OTPs stop arriving), undo it outside the app: `npx wrangler d1 execute mayobe-cms --remote --command "DELETE FROM vault WHERE name='RESEND_API_KEY'"`
    (and `DELETE FROM app_settings WHERE name='MAIL_FROM'` for the sender), then sign in again: the Worker uses the `wrangler secret` and `vars` again.

21b. **Owner only, after step 29.** Account management (migration `0020_account_changes.sql`, applied with the rest in step 10; the list then runs to `0020`; every statement is
    `IF NOT EXISTS`, so it is safe to apply again). After `wrangler deploy` you can, in the app: change your own **sign-in name** and **email** (Account & Security: an authenticator OTP first, then an
    email OTP that goes to the NEW address only), set up a new **authenticator** (new QR code, new backup OTPs shown once), and **sign out everywhere else**. In **Team > Manage** you can **edit a person's
    name, username and email** (changing the email sends an OTP to the NEW address; they read it to you and you type it in Team > Manage; only then does it change and they are signed out everywhere), **reset their authenticator**, and **delete** an account that is switched off and has published nothing (you type their name to
    confirm). The last owner can never be changed this way. Nothing needs a new secret. Details: "Accounts and team" in `cms-worker/README.md`.

## G. Your owner account (the first run: no invitation key; design 2026-12-14)

You choose an **initial password** (8 characters or more; make it long, it only has to last 24 hours). It is typed into your shell
without echo, used once by the script, and never written in a file, an argument, a log or this repository. Pick a **username** too
(3 to 30 of `a-z 0-9 . _ -`, not a reserved word such as `admin`, `owner` or `ceo`).

23. **Owner only.** In `cms-worker/` (use the same PEPPER value as the Worker's secret; Node 24.7 or newer, or run `npm ci` in `admin-app/` first):
    open `bash`, then `IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD` (nothing shows as you type; paste the PEPPER, press Enter,
    then type the initial password and press Enter). Do NOT `export` them. A short or all-digit initial password (your phone number) is allowed:
    the script prints a plain warning, because anyone who knows your username and that value can make the server email you a temporary password
    (they cannot read it; it is valid 24 hours).
24. **Owner only.** `CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node scripts/owner-invite.mjs --first-run --email <your email> --name "<your name as on the site>" --username <your username>`,
    then at once `unset CMS_PEPPER CMS_FIRST_PASSWORD`.
    It prints **the address the temporary password will be sent to: check it is YOUR address**, two `npx wrangler d1 execute mayobe-cms --remote ...` commands and a check (and no secret). It refuses a secret given as an argument.
25. **Owner only.** Run the two printed commands in the order shown, then the printed check.
    Check after: the second command ends with `success`; the first fails with a UNIQUE error if run twice (a first run happens once); the check shows your email, username and an end time about 24 hours away (**no row means the email did not match**).
    If the 24 hours pass before step 28, or the email was wrong, run steps 23 to 25 again with `--renew-first-run --email <your email> [--new-email <right email>]` instead of step 24 (a new 24 hours, a new salt, a fresh count of first-run emails).

## H. The app on your Ubuntu computer

26. Build it pointed at the server: in `admin-app/`, `CMS_URL=https://mayobe-cms.mattmclean763.workers.dev npm run build`.
27. Start it: `npx electron-vite preview` (installers come in Phase 6).
    Check after: the sign-in window opens and shows the Mayobe Bros Admin screen.
28. **Owner only.** Sign in for the first time: your **username** (not your email: a person who has a username is reached only by it) and the initial password. The server emails a **temporary password** (12 characters,
    valid 15 minutes, only to your own address). Type it with the new password you want (10 characters or more, 2 capitals, 2 lower-case letters, 3 digits,
    1 symbol, a space counts as a symbol: the app checks this), then sign in with the new password and the email OTP sent to you.
    Step by step in the app, with what you should see:
    a. The **Sign in** window: type your username and the initial password, press Sign in. *You should see* "Check your email" and the line "We sent a temporary password to the email on this account." with your address partly hidden. (A wrong username or password only says "Username or password is incorrect." and sends nothing.)
    b. Open the email "Your Mayobe Bros Admin temporary password", copy the 12 characters, paste them in the "Temporary password" box, press Continue. *You should see* "Create your new password".
    c. Type the new password twice. *You should see* no rule wording at first, only one grey line ("Use uppercase and lowercase letters, numbers, a symbol and at least 10 characters."). When you type, the first rule (2 uppercase letters) slides in and pushes the rest of the screen down smoothly; its ring draws round like a loading circle and then the check mark draws inside it. The next rule (2 lowercase letters) slides in only after the first is complete, and so on for 3 numbers, 1 symbol and 10 characters; deleting letters un-draws a check but never hides a rule. A "Passwords match" row appears once you type in the second box and all five rules are done. There is no bar under the rules. The **Create password** button stays dim and cannot be pressed until every row is ticked and the two passwords match; then it lifts into full colour. (If the temporary password was wrong or ran out: "Temporary password is incorrect or has expired." and you are back at its box; sign in again with the initial password to get a new one.)
    d. Press Create password. *You should see* the **Sign in** window again, your username already filled in, the password empty and the line "Password created. Sign in with your new password."
    e. Sign in with the new password. *You should see* the email OTP step (a one-time password sent to you), then setup (step 29).
    A member whose password you reset (Team > Manage > Reset password) sees the temporary password ONCE, with a Copy button and "Emailed to <name>." (or "The email did not go out. Give it to them yourself."); they press "I have a temporary password" on the Sign in window, type their username and it, and follow c to e.
    (The older way still works: `--email <your email> --name "<name>"` makes a 7-day invitation key; the account has no username then, so it is accepted with your email and the key.)
29. **Owner only.** Finish setup: profile, the authenticator OTP (scan the QR code with your phone's app), and save the
    backup OTPs somewhere safe (the app offers a text file), then confirm they are saved.
    Check after: the Dashboard opens with the gold owner theme.

## I. First real post

30. **Owner only.** Write or open one real post that passes every check, add its cover, and press Publish
    (give a reason if there are warnings).
    Check after: the build status reaches Live and "View on the site" opens the post.
31. **Owner only.** `node scripts/check-live.mjs` from the repository root.
    Check after: it prints `ok`.
32. Report to Claude what you saw; then invite the team (Team > Invite), one verified address at a time.

## If you are locked out (owner)

- **Paused after wrong tries:** it lifts by itself within an hour. To clear it now, or after 100 wrong OTPs in a row
  (that lock does not lift by itself): in `cms-worker/`, `node scripts/owner-invite.mjs --email <your email> --unlock`,
  then run the two commands it prints (no `CMS_PEPPER` needed).
- **The first run lapsed** (24 hours passed, or the temporary password expired before you used it) and you have no password yet:
  in `bash`: `IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD`, then
  `CMS_PEPPER="$CMS_PEPPER" CMS_FIRST_PASSWORD="$CMS_FIRST_PASSWORD" node scripts/owner-invite.mjs --renew-first-run --email <your email> [--new-email <right email>]`,
  `unset CMS_PEPPER CMS_FIRST_PASSWORD`, run the commands it prints and the check (0 rows = the email did not match).
- **Wrong OTPs but the right password** (someone may know your password), **or password, authenticator and backup OTPs
  all lost:** `IFS= read -rs CMS_PEPPER`, then
  `CMS_PEPPER="$CMS_PEPPER" node scripts/owner-invite.mjs --email <your email> --reset`, `unset CMS_PEPPER`, run the printed commands in order,
  and accept the new invitation in the app (password, email OTP, authenticator, backup OTPs again).
- **PEPPER lost or replaced:** follow "If PEPPER is lost" in `cms-worker/README.md`.

## Then: the visit counter and the Stats screens

Do not start this before step 32 works. The second checklist (decide on consent, Cloudflare token, the engage Worker, tables 0014 to 0017,
secrets, the site switch, rollback) is `docs/superpowers/plans/2026-12-14-stats-go-live-checklist.md`.

## Later (not needed for the first run)

- Turnstile or a Cloudflare rate rule in front of the Worker (blunts someone keeping an account paused).
- The IndexNow secret for "Tell Bing and Yandex" (Plan 1c).
- Ask about the 3 links in `jobs-for-hge-combination.md` and `jobs-for-hgk-combination.md` that point at addresses
  no post has.

## Step 21c: passkeys (optional, after the Worker is live)
1. Choose the stable host (for example `admin.mayobebros.com`) and route the Worker to it. It cannot change later without every passkey being added again.
2. `npx wrangler d1 migrations apply mayobe-cms --remote` (adds `0021_passkeys.sql`).
3. Add `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` to `vars` in `wrangler.jsonc`, then `wrangler deploy`. Without them passkeys stay off.
4. Rebuild the app with `CMS_URL` set to that host if it is new.
5. Use the exact admin host as `PASSKEY_RP_ID` (not a shared parent domain and never a `workers.dev` address: those are refused). Do not use `PASSKEY_ALLOW_LOCALHOST` in production.
6. Check on a real phone and computer: add a passkey in Account (the browser opens on the admin address, you type the number the app shows), sign in with it on a computer the account never used (the email OTP still follows), rename it, remove it. Nothing about the Chrome phone QR flow, Windows Hello or Touch ID has been tried by the build.
7. Known limits (not fixed, on purpose): the host check refuses only a built-in list of 23 common shared suffixes and hosts, not the whole public suffix list, so choose the exact admin host yourself and never a parent or shared domain. The daily cap on starting passkey sign-ins can be filled by junk requests (password sign-in keeps working): add a Cloudflare rate-limit rule on `/v1/auth/passkey/begin`.
8. If you ever change the host later, every passkey must be removed and added again (the Account list marks them "needs adding again").
