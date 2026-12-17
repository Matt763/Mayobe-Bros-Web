# Admin CMS, Phase 0: site preparation and building on GitHub Actions. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The live site is built and deployed by GitHub Actions from source on every push to `main`, the build's post rules live in one shared validator, and front matter can be written back safely, so the CMS (Phase 1) can publish by committing source files only.

**Architecture:** No change to how pages look. `scripts/lib/validate.mjs` takes the post checks out of `scripts/build.mjs` unchanged; `scripts/lib/frontmatter-write.mjs` writes front matter that `parseFrontMatter` reads back identically; `scripts/stage-site.mjs` copies only public files into `_site/`; `.github/workflows/deploy.yml` builds, proves parity with the committed output while it still exists, stages and deploys with `actions/deploy-pages`. After the owner switches Pages to Actions and the live site checks out, generated files leave git.

**Tech Stack:** Node 22+ built-ins only (`node:test`, `node:fs`), GitHub Actions (`ubuntu-24.04`), `actions/upload-pages-artifact`, `actions/deploy-pages`.

**Spec:** `docs/superpowers/specs/2026-12-08-admin-cms-app-design.md` (sections 4, 6.4, 6.6, 12 phase 0).

## Global Constraints

- Node may be off PATH: `export PATH=$HOME/tools/node/bin:$PATH`.
- No new npm dependencies in the site (`package.json` stays dependency-free).
- Build output must stay byte-identical: after every task, `node scripts/build.mjs` followed by `git status --porcelain` shows only the task's own source files.
- Runner pinned: `runs-on: ubuntu-24.04` (never `ubuntu-latest`, which is Ubuntu 26.04 now).
- Every third-party action pinned by full commit SHA with the tag in a comment.
- Workflow permissions: `contents: read`, `pages: write`, `id-token: write`; nothing else.
- Never push, never change repository settings, never run `scripts/check-live.mjs` against the live site without the owner's word (outward-facing).
- Messages in scripts: short, plain English (`scripts/tests/messages.test.mjs` rules for anything visitor-facing).

## Review Focus

1. A post whose front matter has `draft: True` (capital T, parsed as a string): the build must refuse it, not publish it. Test in Task 2.
2. Front matter values containing `#`, `:`, quotes, leading/trailing spaces, commas inside list items, or non-ASCII (Swahili, emoji): `writeFrontMatter` then `parseFrontMatter` returns the same value. Test in Task 3.
3. A file that is served today but not on the allow-list (for example `yandex_*.html`, the IndexNow key `.txt`, `CNAME`, `ads.txt`, `license.xml`): staging must keep it. Test in Task 4 (every tracked file outside the excluded prefixes is staged).
4. Windows checkout: CRLF must never enter the repo. Test in Task 1.
5. The CI build differing from the committed output (fonts, locale, time zone, missing tool): the workflow fails before deploying. Step in Task 5.

---

### Task 1: Line endings fixed for every checkout

**Files:**
- Create: `.gitattributes`
- Test: `scripts/tests/gitattributes.test.mjs`

**Interfaces:** Produces nothing other tasks call.

- [ ] **Step 1: Write the failing test** `gitattributes: text files are LF and pictures are binary`: reads `.gitattributes`; asserts it contains the line `* text=auto eol=lf` and `binary` lines for `*.webp *.jpg *.jpeg *.png *.ico *.pdf *.mp4 *.webm *.woff2 *.wasm`; runs `git ls-files --eol` and asserts no tracked text file reports `i/crlf`.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/gitattributes.test.mjs`. Expected: FAIL (file missing).
- [ ] **Step 3: Create `.gitattributes`** with those lines.
- [ ] **Step 4: Run** `git add --renormalize . && git status --porcelain`. Expected: only `.gitattributes` and the test are listed (no file changed by renormalising). If any file is listed, stop and report it (a CRLF file already in the repo).
- [ ] **Step 5: Run the test.** Expected: PASS.
- [ ] **Step 6: Commit** `git add .gitattributes scripts/tests/gitattributes.test.mjs && git commit -m "Line endings: LF for every checkout (Windows-safe build hashes)"`

### Task 2: One validator for the build and the CMS

**Files:**
- Create: `scripts/lib/validate.mjs`
- Modify: `scripts/build.mjs:276-356` (post checks) and `:450-451` (author checks)
- Test: `scripts/tests/validate.test.mjs`

**Interfaces:**
- Produces: `checkPost(data: object, body: string, ctx: PostCtx) -> { errors: string[], warnings: string[], slug: string, cat: object|null, label: object|null, sectionSlugs: string[], date: Date|null, updated: Date|null }`
  - `PostCtx = { file: string, categories: object[] /* content/categories.json (a top-level array) */, seen: Map<string,string> /* slug -> file, mutated */, exists: (relPath: string) => boolean, now: number /* ms */, papersYears: object, resultsDataset: (id: string) => object|null, config: object /* site.config.json */ }`
  - Messages are exactly today's strings (without the `content/posts/<file>: ` prefix, which the build's `fail`/`warn` add).
- Produces: `SLUG_RE` re-exported from the same module (the build imports it from here).

- [ ] **Step 1: Save a baseline** `node scripts/build.mjs --check > "$SCRATCH/check-before.txt" 2>&1` (SCRATCH = the session scratchpad).
- [ ] **Step 2: Write failing tests** in `validate.test.mjs` with a tiny in-memory `categories` fixture (one category `educational` with label `study-tips`):
  - `checkPost: missing title, date, category are errors` -> errors include `missing "title"`, `missing "date" (YYYY-MM-DD)`, `missing "category"`.
  - `checkPost: unknown label lists the known ones` -> error `unknown label "x" in category "educational". Known: study-tips`.
  - `checkPost: duplicate slug` (two calls sharing `seen`) -> second gets `slug "a" is already used by a.md`.
  - `checkPost: missing cover file` (`exists` returns false) -> `image file not found: assets/posts/x.webp`.
  - `checkPost: draft and featured must be true or false` -> `draft: 'True'` gives error `"draft" must be true or false (found "True"); a post with any other value would be published`; same for `featured`. (New rule; Review Focus 1.)
  - `checkPost: a body on a results or papers post is an error` (fixtures for both slugs).
- [ ] **Step 3: Run** `node --no-warnings --test scripts/tests/validate.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `checkPost`** by moving the checks out of `build.mjs` in the same order; the build calls it and forwards `errors`/`warnings` to its `fail`/`warn` with the `where` prefix; nothing else in the build changes. Add the new `draft`/`featured` rule; the build's own `data.draft === true` skip stays first, so the new rule fires only for non-boolean values.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Prove parity** `node scripts/build.mjs --check > "$SCRATCH/check-after.txt" 2>&1; diff "$SCRATCH/check-before.txt" "$SCRATCH/check-after.txt"`. Expected: no difference (if a current post trips the new rule, stop and report it). Then `node scripts/build.mjs && git status --porcelain`: only the three task files listed.
- [ ] **Step 7: Run the existing suites** `node --no-warnings --test scripts/tests/*.test.mjs`. Expected: same pass/fail count as before the task (record the before count in Step 1).
- [ ] **Step 8: Commit** `git commit -m "Build: post checks moved to scripts/lib/validate.mjs (shared with the CMS); draft/featured must be true or false"`

### Task 3: Writing front matter back safely

**Files:**
- Create: `scripts/lib/frontmatter-write.mjs`
- Test: `scripts/tests/frontmatter-write.test.mjs`

**Interfaces:**
- Consumes: `parseFrontMatter(text) -> { data, body }` from `scripts/lib/frontmatter.mjs`.
- Produces: `writeFrontMatter(data: object, body: string) -> string` and `POST_KEY_ORDER: string[]` = `title, metaTitle, date, updated, author, category, label, section, excerpt, metaDescription, image, imageAlt, imageFocus, imageCredit, imageSource, heroImage, heroImageAlt, emailImage, emailImageAlt, tags, featured, aliases, app, sample, draft` (unknown keys after these, in their given order). Strings are quoted only when `parseFrontMatter` would otherwise misread them (leading/trailing space, `#`, `: `, starting quote, `[`, a value that looks like a boolean or number); lists are written `[a, b]` with items quoted by the same rule; `undefined`/`''`/`[]` keys are left out; booleans and numbers bare. Throws `Error('multi-line values are not supported: <key>')` for a value containing a newline.

- [ ] **Step 1: Write failing tests**
  - `writeFrontMatter: every existing post survives a round trip`: for each `content/posts/*.md`, `parseFrontMatter(writeFrontMatter(data, body))` deep-equals `{ data, body }`.
  - `writeFrontMatter: tricky values` round-trip: `title: 'Fees: what # changed'`, `excerpt: ' leading space'`, `title: 'true'`, `title: '2026'`, `tags: ['a, b', 'c']`, `title: 'Matokeo ya Kidato cha Nne 🎓'`.
  - `writeFrontMatter: newline in a value throws` with the message above.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/frontmatter-write.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** in `frontmatter-write.mjs` (read `frontmatter.mjs` first so the quoting matches what `unquote`/`splitList`/`parseValue` accept; if a tricky value cannot round-trip with the current parser, report it instead of changing the parser).
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Front matter writer that the build's parser reads back unchanged"`

### Task 4: Stage only public files

**Files:**
- Create: `scripts/lib/public-files.mjs`, `scripts/stage-site.mjs`
- Test: `scripts/tests/stage-site.test.mjs`

**Interfaces:**
- Produces: `EXCLUDED_PREFIXES: string[]` = `content/, scripts/, worker/, results-worker/, papers-worker/, cms-worker/, admin-app/, docs/, results-data/, node_modules/, .github/, .claude/, .wrangler/` plus root files `CLAUDE.md, README.md, DEPLOY.md, package.json, package-lock.json, .build-manifest.json, .share-cards.json, .email-images.json, .gitattributes, .gitignore` and any path segment starting with `.` except `.well-known/`.
- Produces: `isPublic(relPath: string) -> boolean`.
- Produces: `stageSite(root: string, outDir: string, { commit: string, builtAt: string }) -> { files: number, bytes: number }`: copies every file under `root` for which `isPublic` is true into `outDir` (fresh directory), and writes `outDir/build.json` = `{"commit": "<sha>", "builtAt": "<ISO>"}`.
- CLI: `node scripts/stage-site.mjs <outDir>` (commit from `GITHUB_SHA` or `git rev-parse HEAD`, builtAt now); prints `Staged N files (X MB) in <outDir>`; exits 1 if the total is over 950 MB (Pages limit is 1 GB).

- [ ] **Step 1: Write failing tests**
  - `isPublic: keeps the served site` -> true for `index.html`, `post/educational/study-tips/x/index.html`, `css/style.css`, `js/site.js`, `assets/posts/a.webp`, `vendor/plyr/plyr.js`, `data/search.json`, `CNAME`, `ads.txt`, `robots.txt`, `license.xml`, `favicon.ico`, `yandex_66d6f591f2987283.html`, `f2e092d4489603c02141ac4e4ae1fe91.txt`, `results-shell.html`, `sitemap.xml`.
  - `isPublic: hides sources and secrets` -> false for `content/posts/a.md`, `scripts/build.mjs`, `worker/src/index.js`, `CLAUDE.md`, `package.json`, `.admin-token`, `.github/workflows/deploy.yml`, `admin-app/package.json`, `docs/writing-guide.md`.
  - `stageSite: nothing served today is lost`: for every path in `git ls-files` not matched by `EXCLUDED_PREFIXES`/root list, `isPublic` is true (Review Focus 3).
  - `stageSite: writes build.json` into a temp dir from a tiny fixture tree.
- [ ] **Step 2: Run** `node --no-warnings --test scripts/tests/stage-site.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** both files (`fs.cpSync` per file; skip symlinks).
- [ ] **Step 4: Run the tests.** Expected: PASS. Then `node scripts/stage-site.mjs "$SCRATCH/_site"` and confirm the printed size is under 950 MB and `$SCRATCH/_site/content` does not exist.
- [ ] **Step 5: Commit** `git commit -m "Stage only public files for deployment (sources no longer served)"`

### Task 5: Build and deploy workflow

**Files:**
- Create: `.github/workflows/deploy.yml`
- Test: `scripts/tests/deploy-workflow.test.mjs`

**Interfaces:**
- Consumes: `scripts/stage-site.mjs` (Task 4).
- Produces: repository variable `PAGES_VIA_ACTIONS` gates the deploy job; repository secret `ENGAGE_ADMIN_TOKEN` (the Worker admin token) for `popular-sync`.

Jobs: `build` (always) then `deploy` (`if: vars.PAGES_VIA_ACTIONS == 'true'`, `environment: github-pages`). Triggers: `push` to `main`, `workflow_dispatch`. `concurrency: { group: pages, cancel-in-progress: false }`. Build steps in order: checkout (full history not needed); setup-node 22; `sudo apt-get update && sudo apt-get install -y ffmpeg fonts-lato fonts-noto-core`; restore `actions/cache` for `assets/share assets/email .share-cards.json .email-images.json` (key `pictures-${{ github.run_id }}`, restore-keys `pictures-`); `TZ=Africa/Dar_es_Salaam node scripts/build.mjs`; **parity** `git status --porcelain -- . ':!content/popular.json'` must print nothing, else fail with the list (only while generated files are still tracked: guard with `if: hashFiles('post/**/index.html') != ''`); `node scripts/popular-sync.mjs` with `ADMIN_TOKEN: ${{ secrets.ENGAGE_ADMIN_TOKEN }}` and `continue-on-error: true`; build again; `node scripts/stage-site.mjs _site`; `actions/upload-pages-artifact` with `path: _site`. Deploy: `actions/deploy-pages`.

- [ ] **Step 1: Write the failing test** `deploy workflow: pinned, least privilege, gated`: reads the YAML as text; asserts `runs-on: ubuntu-24.04`, the three permissions and no others (`grep` for `permissions:` block lines), `cancel-in-progress: false`, every `uses:` line ends with a 40-hex SHA and a `# vX` comment, the deploy job has `if: vars.PAGES_VIA_ACTIONS == 'true'`, and no `workflows:` or `write-all` appears.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Write `deploy.yml`.** Look up each action's current major release SHA with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (read-only; resolve annotated tags to the commit).
- [ ] **Step 4: Run the test.** Expected: PASS. Also lint the YAML: `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/deploy.yml'))"` (or `node -e` with a minimal check if PyYAML is absent). Expected: no error.
- [ ] **Step 5: Commit** `git commit -m "Deploy workflow: build on GitHub Actions, prove parity, stage public files (deploy gated off)"`
- [ ] **Step 6: Owner checkpoint (stop here).** Ask the owner to approve pushing. After the push the `build` job runs; read its log: parity step clean, staged size, popular-sync result. If parity fails, compare the listed files (fonts in share cards, locale) and fix before going on.

### Task 6: Switch the live site to Actions and check it

**Files:**
- Create: `scripts/check-live.mjs`
- Test: `scripts/tests/check-live.test.mjs`

**Interfaces:**
- Produces: `checkLive({ base: string, sample: number, fetchImpl }) -> { ok: boolean, problems: string[] }`: reads `<base>/sitemap.xml` and its child sitemaps, fetches `sample` random page addresses plus fixed ones (`/`, `/css/style.css`, `/robots.txt`, `/feed.xml`, `/data/search.json`, `/results-shell.html`, `/build.json`), and expects 200; expects 404 for `/content/posts/<any slug>.md`, `/scripts/build.mjs`, `/CLAUDE.md`; reports `build.json` commit. CLI: `node scripts/check-live.mjs [--base https://mayobebros.com] [--sample 40]`, waits 1 s between requests.

- [ ] **Step 1: Write failing tests** with a fake `fetchImpl` (a map of URL -> status/body): all good -> `ok: true`; a sitemap page returning 404 -> problem `404 /post/...`; `/CLAUDE.md` returning 200 -> problem `source file still served: /CLAUDE.md`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "check-live: confirm the deployed site serves every page and no source files"`
- [ ] **Step 6: Owner steps (outward-facing, with the owner):** add secret `ENGAGE_ADMIN_TOKEN`; Settings > Pages > Source: GitHub Actions; add variable `PAGES_VIA_ACTIONS=true`; run the workflow (`workflow_dispatch`). Then, with the owner's word, `node scripts/check-live.mjs`. Expected: `ok`, `build.json` commit = the run's SHA. Rollback if not: set Pages source back to "Deploy from a branch: main / root" (the committed output is still there).

### Task 7: Generated files leave git; new local workflow

**Files:**
- Modify: `.gitignore`, `CLAUDE.md` ("Publishing a post" step 6, "Do not hand-edit generated files", "Search engines" note about served sources), memory file `live-branch-is-main.md` and `MEMORY.md` line
- Test: `scripts/tests/gitignore-generated.test.mjs`

**Interfaces:** none.

- [ ] **Step 1: Write the failing test** `gitignore: every generated file is ignored, no source is`: for every path in `.build-manifest.json` `files`, `git check-ignore -q` succeeds; for `content/posts/<first>.md`, `scripts/build.mjs`, `css/style.css`, `js/site.js`, `assets/posts/<first>.webp`, `assets/share/<first>.jpg`, `.share-cards.json`, `site.config.json`, it fails (not ignored).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Add folder and file patterns to `.gitignore`** (anchored with a leading `/`: `/index.html`, `/404.html`, `/post/`, `/category/`, `/label/`, `/tag/`, `/author/`, `/popular/`, `/search/`, `/rss/`, `/sitemap/`, `/past-papers/`, one line per `content/pages` folder, `/*sitemap*.xml`, `/sitemap.xsl`, `/feed.xml`, `/feed.css`, `/robots.txt`, `/manifest.json`, `/results-shell.html`, `/license.xml`, `/data/search.json`, `/data/tags.json`, `/data/papers-index.json`, `/.build-manifest.json`, `/_site/`); derive the list from the manifest, do not guess.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Untrack** `git rm -r --cached --quiet` for every manifest path still tracked; `node scripts/build.mjs` then `git status --porcelain` shows only the deletions-from-index, `.gitignore`, the test and docs.
- [ ] **Step 6: Update CLAUDE.md and memory:** publishing is now `git switch main && git pull --rebase` (local `main` fast-forwarded with `git merge --ff-only origin/main` once), edit, `node scripts/build.mjs` (preview and tests only), commit sources, `git pull --rebase`, push; the live build is GitHub's. Keep the `css/Mayobe AI` warning.
- [ ] **Step 7: Commit** `git commit -m "Generated files leave git: GitHub Actions builds the live site"`; push only with the owner's word; then `node scripts/check-live.mjs` again with the owner's word. Expected: `ok`.
