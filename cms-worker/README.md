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
- It prints an invite code for the dev owner (`owner@dev.local`, the first author's name in `site.config.json`).
  Accept it in the app built with `CMS_URL=http://127.0.0.1:8790`.
- `--reset` deletes the dev files in `~/.cache/mayobe-cms-dev/` (all dev users, drafts and secrets) before starting.
  It refuses, deleting nothing, when the folder holds any other file. The folder is set to mode 700 on every start.
  `MAYOBE_CMS_DEV_DIR` points it at another folder.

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

1. **Create the GitHub App** (GitHub, Settings > Developer settings > GitHub Apps > New). Permissions, on **this
   repository only**: Contents read and write, Actions read, Pages read, Metadata read. No webhook. Install it on the
   site repository only and note the **App ID** and the **installation id** (the number at the end of the installation's
   settings address).
2. **Make its private key PKCS#8.** GitHub downloads a PKCS#1 key (`BEGIN RSA PRIVATE KEY`); the Worker needs
   `BEGIN PRIVATE KEY`:
   ```
   openssl pkcs8 -topk8 -nocrypt -in key.pem -out key-pkcs8.pem
   ```
   Keep both files out of every repository; delete them once the secret is set.
3. `npx wrangler d1 create mayobe-cms`, then put the printed `database_id` into `wrangler.jsonc`.
4. `npx wrangler r2 bucket create cms-media`
5. `npx wrangler d1 migrations apply mayobe-cms --remote`
6. Set the secrets (each command asks for the value; never put one in a file in the repository):
   ```
   npx wrangler secret put PEPPER
   npx wrangler secret put TOTP_KEY
   npx wrangler secret put GH_APP_ID
   npx wrangler secret put GH_APP_KEY < key-pkcs8.pem
   npx wrangler secret put GH_INSTALLATION_ID
   ```
7. `npx wrangler deploy`
8. Check it answers: `curl -s https://mayobe-cms.mattmclean763.workers.dev/v1/nothing` prints `{"error":"not_found"}`.
9. Make the owner's invite (still in `cms-worker/`): `node scripts/owner-invite.mjs --email <your email> --name "<your name as on the site>"`.
   It prints the code and two `wrangler d1 execute` commands; run them in order, then accept the invite in the app.

### What each secret is

| Secret | What it is | How to make it |
| --- | --- | --- |
| `PEPPER` | A long random string mixed into every stored password hash. If it changes, no stored password matches any more and everyone must be reset. | `openssl rand -base64 48` |
| `TOTP_KEY` | 32 random bytes that encrypt the two-step sign-in secrets. Changing it breaks every two-step setup. | `openssl rand -base64 32` |
| `GH_APP_ID` | The GitHub App's numeric App ID. | From the app's settings page |
| `GH_APP_KEY` | The GitHub App's private key, PKCS#8 PEM (`BEGIN PRIVATE KEY`). | Step 2 above |
| `GH_INSTALLATION_ID` | The id of the app's installation on the site repository. | From the installation's settings address |

The plain settings (`SITE_ORIGIN`, `GH_OWNER`, `GH_REPO`, `GH_BRANCH`) are the `vars` in `wrangler.jsonc`.
