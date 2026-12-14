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
    folder also holds `0014` to `0017` (the Stats tables): they are applied in the same command and the list then runs to `0017`. That is correct.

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

## G. Your owner account

23. **Owner only.** In `cms-worker/`: `read -s CMS_PEPPER; export CMS_PEPPER` (paste the same PEPPER value).
24. **Owner only.** `node scripts/owner-invite.mjs --email <your email> --name "<your name as on the site>"`.
    It prints an invitation key (shown once) and two `npx wrangler d1 execute mayobe-cms --remote ...` commands.
25. **Owner only.** Run the two printed commands in the order shown, then `unset CMS_PEPPER`.

## H. The app on your Ubuntu computer

26. Build it pointed at the server: in `admin-app/`, `CMS_URL=https://mayobe-cms.mattmclean763.workers.dev npm run build`.
27. Start it: `npx electron-vite preview` (installers come in Phase 6).
    Check after: the sign-in window opens and shows the Mayobe Bros Admin screen.
28. **Owner only.** Accept the invite: your email, the invitation key, a new password, then the email OTP sent to you.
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
- **Wrong OTPs but the right password** (someone may know your password), **or password, authenticator and backup OTPs
  all lost:** `read -s CMS_PEPPER; export CMS_PEPPER`, then
  `node scripts/owner-invite.mjs --email <your email> --reset`, run the printed commands in order, `unset CMS_PEPPER`,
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
