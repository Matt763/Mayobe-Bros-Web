// Makes the CMS's GitHub App with ONE click, on YOUR computer (owner only). Run from cms-worker/:
//
//   node scripts/github-app-setup.mjs                 1. creates the App (a page opens, you press "Create GitHub App")
//   (open the Install link it prints, choose "Only select repositories" and the site repository only)
//   node scripts/github-app-setup.mjs --installation  2. finds the installation and checks it covers only the site repository
//   node scripts/github-app-setup.mjs --check         read-only check of the saved files (add --online to ask GitHub too)
//
// Options: --dir <folder> (default ~/mayobe-cms-secrets), --force (overwrite files), --no-open (do not try to open the browser).
// How step 1 works: GitHub's "App manifest flow" (docs.github.com > Apps > Sharing GitHub Apps > Registering a GitHub App
// from a manifest, checked 2026-12-14): this script serves a local page on 127.0.0.1 that POSTs the manifest (form field
// `manifest`, `state` in the action's query string) to https://github.com/settings/apps/new; GitHub shows ONE confirmation,
// then sends the browser back to http://127.0.0.1:<port>/done?code=...&state=...; the script checks `state` and exchanges
// the code with POST https://api.github.com/app-manifests/{code}/conversions (the whole flow must finish within one hour).
// The secrets are written to a NEW folder OUTSIDE every git repository (mode 0700, files 0600): app-id.txt, key.pem (as
// GitHub made it), key-pkcs8.pem (what the Worker needs), slug.txt. The App's client secret and webhook secret are thrown
// away unseen. Nothing secret is printed. This script NEVER runs wrangler and NEVER sets a secret: it prints the three
// commands for you. The only servers it talks to are 127.0.0.1 and api.github.com. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signRs256 } from '../src/github.js';

const API = 'https://api.github.com';
const SITE = 'https://mayobebros.com';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REQUIRED = { contents: 'write', actions: 'read', pages: 'read', metadata: 'read' };
// Permissions that must never be on this App (a leak of its key would reach far beyond posts).
const DANGEROUS = new Set([
  'administration', 'secrets', 'workflows', 'actions_variables', 'environments', 'repository_hooks', 'pull_requests',
  'members', 'organization_administration', 'organization_secrets', 'organization_hooks', 'single_file', 'statuses',
]);
const FILES = ['app-id.txt', 'key.pem', 'key-pkcs8.pem', 'slug.txt'];
const plain = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 200);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildManifest(port, suffix = crypto.randomBytes(2).toString('hex')) {
  return {
    name: `Mayobe Bros CMS ${suffix}`, // app names are global on GitHub, so a short random tail avoids a clash
    url: SITE,
    description: 'Lets the Mayobe Bros admin app publish posts to the site repository.',
    public: false,
    hook_attributes: { url: `${SITE}/`, active: false }, // no webhook
    redirect_url: `http://127.0.0.1:${port}/done`,
    default_events: [],
    default_permissions: { ...REQUIRED },
  };
}

// True when `p` (or the nearest folder that exists above it) is inside a git work tree.
export function insideGitTree(p) {
  let d = path.resolve(p);
  for (;;) {
    if (fs.existsSync(d) && fs.statSync(d).isDirectory() && fs.existsSync(path.join(d, '.git'))) return true;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

// PKCS#1 ("BEGIN RSA PRIVATE KEY", what GitHub gives) -> PKCS#8 ("BEGIN PRIVATE KEY", what the Worker needs); proved by signing.
export async function toPkcs8(pem) {
  const key = crypto.createPrivateKey({ key: pem, format: 'pem' });
  const out = key.export({ type: 'pkcs8', format: 'pem' });
  const jwt = await signRs256(out, { iat: 1, exp: 2, iss: 'test' }, 'the converted key');
  const [h, p, s] = jwt.split('.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey(key), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('The converted key does not sign correctly.');
  return out;
}

const readWranglerRepo = (file) => {
  const t = fs.readFileSync(file, 'utf8');
  const o = t.match(/"GH_OWNER"\s*:\s*"([^"]+)"/)?.[1];
  const r = t.match(/"GH_REPO"\s*:\s*"([^"]+)"/)?.[1];
  if (!o || !r) throw new Error('GH_OWNER / GH_REPO were not found in wrangler.jsonc.');
  return `${o}/${r}`;
};

async function gh(fetchFn, url, init = {}, bearer) {
  const headers = { 'User-Agent': 'mayobe-cms-setup', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers || {}) };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  return fetchFn(url, { ...init, headers, signal: AbortSignal.timeout(10_000) });
}

const appJwt = (pkcs8, appId) => {
  const now = Math.floor(Date.now() / 1000);
  return signRs256(pkcs8, { iat: now - 60, exp: now + 540, iss: String(appId) }, 'key-pkcs8.pem');
};

function loadFiles(dir) {
  const get = (n) => fs.readFileSync(path.join(dir, n), 'utf8');
  for (const n of FILES) if (!fs.existsSync(path.join(dir, n))) throw new Error(`${n} is missing in ${dir}. Run the script without options first.`);
  const appId = get('app-id.txt').trim();
  if (!/^\d+$/.test(appId)) throw new Error('app-id.txt does not hold a number.');
  return { appId, pkcs8: get('key-pkcs8.pem'), slug: get('slug.txt').trim() };
}

function modeProblems(dir) {
  const bad = [];
  for (const n of FILES.concat(['installation-id.txt'])) {
    const f = path.join(dir, n);
    if (fs.existsSync(f) && (fs.statSync(f).mode & 0o077)) bad.push(n);
  }
  return bad;
}

function printCommands(out, dir) {
  const q = (n) => `"${path.join(dir, n)}"`;
  out('Next, set the three secrets yourself. Run these in the folder cms-worker/ (each one asks for the value):');
  out('  export NODE_OPTIONS=--dns-result-order=ipv4first');
  out(`  npx wrangler secret put GH_APP_ID            (paste the number inside ${q('app-id.txt')})`);
  out(`  npx wrangler secret put GH_APP_KEY < ${q('key-pkcs8.pem')}`);
  out(`  npx wrangler secret put GH_INSTALLATION_ID   (paste the number inside ${q('installation-id.txt')})`);
  out('Then save the files of that folder in your password manager and delete the folder. This script never sets a secret.');
}

// ---------------------------------------------------------------------------------------------------------------------
export async function run(argv, io = {}) {
  const out = io.out || ((l) => console.log(l));
  const err = io.err || ((l) => console.error(l));
  const fetchFn = io.fetch || fetch;
  const spawnFn = io.spawn || spawn;
  const wranglerPath = io.wranglerPath || path.join(HERE, '..', 'wrangler.jsonc');
  const args = new Set(argv.filter((a) => a.startsWith('--') && !a.startsWith('--dir')));
  const di = argv.findIndex((a) => a === '--dir');
  const dir = path.resolve(di >= 0 ? argv[di + 1] || '' : io.dir || path.join(os.homedir(), 'mayobe-cms-secrets'));
  if (di >= 0 && !argv[di + 1]) { err('--dir needs a folder.'); return 1; }
  const force = args.has('--force');

  try {
    if (args.has('--check')) return await check(dir, args.has('--online'), fetchFn, out, err);
    if (args.has('--installation')) return await installation(dir, fetchFn, readWranglerRepo(wranglerPath), out, err, force);
    return await create(dir, force, fetchFn, spawnFn, args.has('--no-open'), io, out, err);
  } catch (e) {
    err(plain(e.message));
    return 1;
  }
}

async function create(dir, force, fetchFn, spawnFn, noOpen, io, out, err) {
  // Everything that can fail is checked BEFORE GitHub is asked (the code works once and the key is shown once).
  if (insideGitTree(dir)) throw new Error(`${dir} is inside a git repository. Choose a folder outside every repository (--dir).`);
  const existing = FILES.filter((n) => fs.existsSync(path.join(dir, n)));
  if (existing.length && !force) throw new Error(`${existing.join(', ')} already exist in ${dir}. Use --force only if you really want to replace them (an older App keeps working until you delete it on GitHub).`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);

  const state = crypto.randomBytes(24).toString('base64url');
  const server = http.createServer();
  const finished = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out. Run the script again.')), io.timeoutMs ?? 10 * 60e3);
    timer.unref?.();
    server.on('request', async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const html = (code, body) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(`<!doctype html><meta charset="utf-8"><title>Mayobe Bros CMS</title><body style="font:16px system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem">${body}`); };
      if (u.pathname === `/start/${state}`) {
        const m = buildManifest(server.address().port);
        html(200, `<h1>Create the GitHub App</h1><p>Press the button. GitHub will ask you to confirm once.</p>
<form id="f" method="post" action="https://github.com/settings/apps/new?state=${esc(state)}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(m))}"><button type="submit" style="font:inherit;padding:.6rem 1rem">Continue to GitHub</button></form>
<script>document.getElementById('f').submit()</script>`);
        return;
      }
      if (u.pathname === '/done' && u.searchParams.get('state') === state && u.searchParams.get('code')) {
        clearTimeout(timer);
        try {
          const slug = await exchange(u.searchParams.get('code'), dir, force, fetchFn);
          html(200, `<h1>The App is made.</h1><p>Next: <a href="https://github.com/apps/${esc(slug)}/installations/new">open the Install page</a>, choose <b>Only select repositories</b>, pick the site repository only and press Install. Then go back to the terminal.</p>`);
          resolve(slug);
        } catch (e) {
          html(500, '<h1>Something went wrong.</h1><p>Go back to the terminal.</p>');
          reject(e);
        }
        return;
      }
      html(400, 'This request was not expected.'); // a stray request: ignored, keep waiting
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const startUrl = `http://127.0.0.1:${server.address().port}/start/${state}`;
  out('Step 1 of 2: creating the GitHub App. A page opens in your browser; sign in to GitHub if asked and press "Create GitHub App".');
  out(`If no page opens, open this address yourself:\n\n${startUrl}\n`);
  out('Waiting (10 minutes at most)...');
  try { if (io.openUrl) io.openUrl(startUrl); } catch { /* the printed address is enough */ }
  if (!io.openUrl && !noOpen) {
    try { spawnFn(process.platform === 'darwin' ? 'open' : 'xdg-open', [startUrl], { stdio: 'ignore', detached: true }).on?.('error', () => {}); } catch { /* the printed address is enough */ }
  }
  try {
    const slug = await finished;
    out('\nThe App is made. Its files are in the folder below (outside the repository):');
    out(`  ${dir}`);
    out('\nNow install it on the site repository ONLY:');
    out(`  https://github.com/apps/${slug}/installations/new`);
    out('Choose "Only select repositories", pick the site repository and press Install.');
    out('Then run:  node scripts/github-app-setup.mjs --installation');
    return 0;
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}

async function exchange(code, dir, force, fetchFn) {
  let res;
  try {
    res = await gh(fetchFn, `${API}/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST' });
  } catch {
    throw new Error('GitHub did not answer in 10 seconds. Run the script again.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GitHub did not give the App (status ${res.status}). The code works only once and for an hour: run the script again.`);
  if (!Number.isInteger(body.id) || typeof body.slug !== 'string' || typeof body.pem !== 'string') throw new Error('GitHub sent an unexpected answer. Run the script again.');
  if (!/^[a-z0-9-]+$/i.test(body.slug)) throw new Error('GitHub sent an unexpected App name.');
  const pkcs8 = await toPkcs8(body.pem); // client_secret and webhook_secret are never looked at or kept
  const files = { 'app-id.txt': `${body.id}\n`, 'key.pem': body.pem.endsWith('\n') ? body.pem : `${body.pem}\n`, 'key-pkcs8.pem': pkcs8, 'slug.txt': `${body.slug}\n` };
  for (const [n, v] of Object.entries(files)) {
    const f = path.join(dir, n);
    fs.writeFileSync(f, v, { mode: 0o600, flag: force ? 'w' : 'wx' });
    fs.chmodSync(f, 0o600);
  }
  return body.slug;
}

async function installation(dir, fetchFn, repo, out, err, force) {
  const { appId, pkcs8 } = loadFiles(dir);
  const jwt = await appJwt(pkcs8, appId);
  const list = await gh(fetchFn, `${API}/app/installations?per_page=100`, {}, jwt);
  if (!list.ok) throw new Error(`GitHub refused the App's own sign-in (status ${list.status}). Check with --check --online.`);
  const items = await list.json();
  if (!Array.isArray(items) || items.length === 0) throw new Error('The App is not installed yet. Open its Install page (see step 1), choose the site repository only, then run this again.');
  if (items.length > 1) throw new Error(`The App is installed ${items.length} times. Remove the extra ones on GitHub (Settings > Applications > Installed GitHub Apps) so only one is left.`);
  const inst = items[0];
  if (!Number.isInteger(inst.id)) throw new Error('GitHub sent an unexpected answer.');
  if (inst.repository_selection !== 'selected') throw new Error('The App is installed on ALL repositories. Change it on GitHub: Installed GitHub Apps > Configure > "Only select repositories" > the site repository only. Then run this again.');
  // Which repositories? That needs an installation token (made with the App's own sign-in, used once, never printed or saved).
  const tk = await gh(fetchFn, `${API}/app/installations/${inst.id}/access_tokens`, { method: 'POST' }, jwt);
  const tkBody = await tk.json().catch(() => ({}));
  if (!tk.ok || typeof tkBody.token !== 'string') throw new Error(`GitHub would not give the installation access (status ${tk.status}).`);
  const rr = await gh(fetchFn, `${API}/installation/repositories?per_page=100`, {}, tkBody.token);
  const rb = await rr.json().catch(() => ({}));
  if (!rr.ok || !Array.isArray(rb.repositories)) throw new Error(`GitHub would not list the repositories (status ${rr.status}).`);
  const names = rb.repositories.map((r) => plain(r.full_name));
  out(`The installation covers: ${names.join(', ') || '(nothing)'}`);
  if (names.length !== 1 || names[0].toLowerCase() !== repo.toLowerCase()) {
    throw new Error(`It must cover only ${repo}. Fix it on GitHub (Installed GitHub Apps > Configure > Repository access), then run this again.`);
  }
  const f = path.join(dir, 'installation-id.txt');
  if (fs.existsSync(f) && !force) throw new Error('installation-id.txt already exists. Use --force to replace it.');
  fs.writeFileSync(f, `${inst.id}\n`, { mode: 0o600 });
  fs.chmodSync(f, 0o600);
  out(`The installation is right: only ${repo}. Its id is saved in ${f}`);
  out('');
  printCommands(out, dir);
  return 0;
}

async function check(dir, online, fetchFn, out, err) {
  let failed = false;
  const { appId, pkcs8 } = loadFiles(dir);
  if (!/BEGIN PRIVATE KEY/.test(pkcs8)) throw new Error('key-pkcs8.pem is not a PKCS#8 key (it must start with BEGIN PRIVATE KEY).');
  const jwt = await appJwt(pkcs8, appId);
  if (jwt.split('.').length !== 3) throw new Error('The key did not sign.');
  out('Files found, key reads and signs a test sign-in: ok.');
  const bad = modeProblems(dir);
  if (bad.length) { err(`These files can be read by other users of this computer: ${bad.join(', ')} (run chmod 600 on them).`); failed = true; }
  if (!online) { out('(Offline check only. Add --online to ask GitHub too.)'); return failed ? 1 : 0; }
  const res = await gh(fetchFn, `${API}/app`, {}, jwt);
  if (!res.ok) throw new Error(`GitHub refused the App's sign-in (status ${res.status}).`);
  const app = await res.json();
  const perms = app.permissions && typeof app.permissions === 'object' ? app.permissions : {};
  out(`App: ${plain(app.name)}`);
  out(`Permissions: ${Object.entries(perms).map(([k, v]) => `${plain(k)} ${plain(v)}`).join(', ') || '(none)'}`);
  for (const [k, want] of Object.entries(REQUIRED)) {
    const have = perms[k];
    const enough = want === 'write' ? have === 'write' : have === 'read' || have === 'write';
    if (!enough) { err(`Missing: ${k} must be ${want}${have ? ` (it is ${plain(have)})` : ''}.`); failed = true; }
  }
  for (const [k, v] of Object.entries(perms)) {
    if (k in REQUIRED) continue;
    if (DANGEROUS.has(k) || v !== 'read') { err(`Too much: ${plain(k)} ${plain(v)} is not needed. Remove it on the App's settings page.`); failed = true; }
    else out(`Note: ${plain(k)} read is not needed (harmless).`);
  }
  if (Array.isArray(app.events) && app.events.length) { err('The App listens to webhook events; it should have none.'); failed = true; }
  out(failed ? 'Check failed.' : 'The App has exactly the permissions it needs.');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2));
}
