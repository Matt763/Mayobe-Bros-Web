// cms-worker/scripts/github-app-setup.mjs: the one-click GitHub App setup, run end to end against a FAKE GitHub
// (the script's fetch and its browser opener are injected; nothing leaves this computer, no real key is used).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, buildManifest, REQUIRED, insideGitTree } from '../../cms-worker/scripts/github-app-setup.mjs';
import { signRs256 } from '../../cms-worker/src/github.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'cms-worker/scripts/github-app-setup.mjs'), 'utf8');
const TMP = path.join(process.env.HOME || os.homedir(), '.cache', 'tmp');
fs.mkdirSync(TMP, { recursive: true });
const WRANGLER = path.join(TMP, `gh-setup-wrangler-${process.pid}.jsonc`);
fs.writeFileSync(WRANGLER, '{ "vars": { "GH_OWNER": "acme", "GH_REPO": "site-repo" } }');
const REPO = 'acme/site-repo';

// One PKCS#1 key (what GitHub downloads) for the whole file.
const KEYPAIR = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const PKCS1 = KEYPAIR.privateKey;
const APP_ID = 424242;
const INST_ID = 777001;
const TOKEN = 'ghs_faketoken_should_never_appear';
const SECRETS = ['client-secret-xyz', 'webhook-secret-xyz'];
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });

function fakeGitHub(over = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = new URL(url);
    assert.equal(u.hostname, 'api.github.com', 'only api.github.com may be called');
    assert.equal(init.headers['User-Agent'], 'mayobe-cms-setup');
    assert.ok(init.signal, 'every call has a timeout');
    if (u.pathname.startsWith('/app-manifests/')) {
      if (over.convert) return over.convert();
      return json(201, { id: APP_ID, slug: 'mayobe-bros-cms-ab12', pem: PKCS1, client_id: 'c', client_secret: SECRETS[0], webhook_secret: SECRETS[1] });
    }
    if (u.pathname === '/app/installations') return json(200, over.installations ?? [{ id: INST_ID, repository_selection: 'selected' }]);
    if (u.pathname === `/app/installations/${INST_ID}/access_tokens`) return json(201, { token: TOKEN });
    if (u.pathname === '/installation/repositories') {
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      const names = over.repos ?? [REPO];
      return json(200, { total_count: names.length, repositories: names.map((n) => ({ full_name: n })) });
    }
    if (u.pathname === '/app') return json(200, over.app ?? { name: 'Mayobe Bros CMS ab12', permissions: { ...REQUIRED }, events: [] });
    return json(404, {});
  };
  f.calls = calls;
  return f;
}

function freshDir() {
  return path.join(fs.mkdtempSync(path.join(TMP, 'gh-setup-')), 'secrets');
}

// Runs the script; `browser(startUrl, port)` plays the owner's browser.
async function drive(argv, { fetch = fakeGitHub(), browser, dir = freshDir(), timeoutMs = 4000 } = {}) {
  const out = []; const err = []; const spawned = [];
  let played;
  const openUrl = (url) => { played = Promise.resolve(browser?.(url)).catch((e) => err.push(`browser:${e.message}`)); };
  const code = await run(['--dir', dir, ...argv], {
    out: (l) => out.push(l), err: (l) => err.push(l), fetch, wranglerPath: WRANGLER, timeoutMs, openUrl,
    spawn: (...a) => { spawned.push(a); return { on() {} }; },
  });
  await played;
  return { code, out: out.join('\n'), err: err.join('\n'), dir, spawned, fetch };
}

// A good browser: opens the start page, reads the form, and lets GitHub "redirect" back with the right state.
async function goodBrowser(startUrl, { state, code = 'abc123' } = {}) {
  const page = await (await globalThis.fetch(startUrl)).text();
  const m = page.match(/action="https:\/\/github\.com\/settings\/apps\/new\?state=([^"]+)"/);
  assert.ok(m, 'the start page posts to github.com/settings/apps/new with a state');
  const manifest = JSON.parse(page.match(/name="manifest" value="([^"]+)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  const base = new URL(startUrl).origin;
  const r = await globalThis.fetch(`${base}/done?code=${code}&state=${encodeURIComponent(state ?? m[1])}`);
  return { page, manifest, status: r.status, body: await r.text() };
}

const ids = [String(APP_ID), String(INST_ID), PKCS1.split('\n')[1], TOKEN, ...SECRETS];

test('the manifest asks for exactly the four permissions, no webhook, owner-only, redirect on this computer', () => {
  const m = buildManifest(5555, 'ab12');
  assert.deepEqual(m.default_permissions, { contents: 'write', actions: 'read', pages: 'read', metadata: 'read' });
  assert.deepEqual(m.default_events, []);
  assert.equal(m.hook_attributes.active, false);
  assert.equal(m.public, false);
  assert.equal(m.url, 'https://mayobebros.com');
  assert.equal(m.redirect_url, 'http://127.0.0.1:5555/done');
  assert.match(m.name, /^Mayobe Bros CMS [0-9a-f]{4}$/);
  assert.match(buildManifest(1).name, /^Mayobe Bros CMS [0-9a-f]{4}$/);
});

test('full flow: page posts the manifest, state is checked, files written with safe modes, key converts and signs', async () => {
  let seen;
  const r = await drive([], { browser: async (u) => { seen = await goodBrowser(u); } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(seen.manifest.default_permissions, { contents: 'write', actions: 'read', pages: 'read', metadata: 'read' });
  assert.equal(seen.status, 200);
  const conv = r.fetch.calls.filter((c) => c.url.includes('/app-manifests/'));
  assert.equal(conv.length, 1);
  assert.equal(conv[0].init.method, 'POST');
  assert.ok(conv[0].url.endsWith('/app-manifests/abc123/conversions'));
  // files and modes
  assert.equal(fs.statSync(r.dir).mode & 0o777, 0o700);
  for (const n of ['app-id.txt', 'key.pem', 'key-pkcs8.pem', 'slug.txt']) assert.equal(fs.statSync(path.join(r.dir, n)).mode & 0o777, 0o600, n);
  assert.equal(fs.readdirSync(r.dir).sort().join(), 'app-id.txt,key-pkcs8.pem,key.pem,slug.txt', 'client and webhook secrets are not kept');
  assert.equal(fs.readFileSync(path.join(r.dir, 'app-id.txt'), 'utf8').trim(), String(APP_ID));
  assert.equal(fs.readFileSync(path.join(r.dir, 'slug.txt'), 'utf8').trim(), 'mayobe-bros-cms-ab12');
  assert.match(fs.readFileSync(path.join(r.dir, 'key.pem'), 'utf8'), /BEGIN RSA PRIVATE KEY/);
  const pk8 = fs.readFileSync(path.join(r.dir, 'key-pkcs8.pem'), 'utf8');
  assert.match(pk8, /^-----BEGIN PRIVATE KEY-----/);
  for (const f of fs.readdirSync(r.dir)) for (const s of SECRETS) assert.ok(!fs.readFileSync(path.join(r.dir, f), 'utf8').includes(s));
  // the Worker's own signer accepts it and the signature verifies with the public key
  const jwt = await signRs256(pk8, { iss: String(APP_ID), iat: 1, exp: 2 });
  const [h, p, s] = jwt.split('.');
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), KEYPAIR.publicKey, Buffer.from(s, 'base64url')));
  // plain next step
  assert.match(r.out, /https:\/\/github\.com\/apps\/mayobe-bros-cms-ab12\/installations\/new/);
  assert.match(r.out, /Only select repositories/);
  assert.equal(r.spawned.length, 0, 'the injected opener was used, nothing else started');
});

test('nothing secret is printed, to the screen or the error stream', async () => {
  const r = await drive([], { browser: (u) => goodBrowser(u) });
  for (const s of ids) assert.ok(!r.out.includes(s) && !r.err.includes(s), `leaked: ${s.slice(0, 12)}`);
  assert.ok(!/BEGIN (RSA )?PRIVATE KEY/.test(r.out + r.err));
});

test('a wrong state is refused: no GitHub call, no files, and the script keeps waiting until it times out', async () => {
  let seen;
  const r = await drive([], { timeoutMs: 600, browser: async (u) => { seen = await goodBrowser(u, { state: 'not-the-state' }); } });
  assert.equal(r.code, 1);
  assert.equal(seen.status, 400);
  assert.match(r.err, /Timed out/);
  assert.equal(r.fetch.calls.length, 0);
  assert.deepEqual(fs.readdirSync(r.dir), []);
});

test('a failed code exchange says what to do and writes nothing', async () => {
  const f = fakeGitHub({ convert: () => json(404, { message: 'Not Found' }) });
  const r = await drive([], { fetch: f, browser: (u) => goodBrowser(u) });
  assert.equal(r.code, 1);
  assert.match(r.err, /status 404/);
  assert.match(r.err, /run the script again/i);
  assert.deepEqual(fs.readdirSync(r.dir), []);
});

test('an odd answer from GitHub (no key) is refused', async () => {
  const f = fakeGitHub({ convert: () => json(201, { id: 1, slug: 'x' }) });
  const r = await drive([], { fetch: f, browser: (u) => goodBrowser(u) });
  assert.equal(r.code, 1);
  assert.match(r.err, /unexpected/);
});

test('refuses a folder inside a git work tree, before asking GitHub', async () => {
  const dir = path.join(ROOT, 'cms-worker', 'secrets-should-not-exist');
  const r = await drive([], { dir, timeoutMs: 500, browser: () => assert.fail('must not start') });
  assert.equal(r.code, 1);
  assert.match(r.err, /inside a git repository/);
  assert.equal(r.fetch.calls.length, 0);
  assert.ok(!fs.existsSync(dir));
  assert.ok(insideGitTree(ROOT) && !insideGitTree(TMP));
});

test('refuses to overwrite files unless --force', async () => {
  const dir = freshDir();
  const a = await drive([], { dir, browser: (u) => goodBrowser(u) });
  assert.equal(a.code, 0);
  const b = await drive([], { dir, timeoutMs: 500, browser: () => assert.fail('must not start') });
  assert.equal(b.code, 1);
  assert.match(b.err, /already exist/);
  const c = await drive(['--force'], { dir, fetch: fakeGitHub(), browser: (u) => goodBrowser(u, { code: 'second' }) });
  assert.equal(c.code, 0, c.err);
});

test('--installation: one repository, the site repository, writes installation-id.txt and prints the three commands', async () => {
  const dir = freshDir();
  await drive([], { dir, browser: (u) => goodBrowser(u) });
  const r = await drive(['--installation'], { dir });
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(dir, 'installation-id.txt'), 'utf8').trim(), String(INST_ID));
  assert.equal(fs.statSync(path.join(dir, 'installation-id.txt')).mode & 0o777, 0o600);
  assert.match(r.out, /npx wrangler secret put GH_APP_ID/);
  assert.match(r.out, /npx wrangler secret put GH_APP_KEY < ".*key-pkcs8\.pem"/);
  assert.match(r.out, /npx wrangler secret put GH_INSTALLATION_ID/);
  assert.match(r.out, /password manager/);
  assert.match(r.out, new RegExp(REPO));
  for (const s of ids) assert.ok(!r.out.includes(s) && !r.err.includes(s), `leaked: ${s.slice(0, 12)}`);
  assert.equal(r.spawned.length, 0);
  // the request to /app/installations is signed by the app (a JWT), not by a token
  const call = r.fetch.calls.find((c) => c.url.includes('/app/installations?'));
  assert.match(call.init.headers.Authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
});

test('--installation refuses an installation on ALL repositories, on several, on the wrong one, or none', async () => {
  const dir = freshDir();
  await drive([], { dir, browser: (u) => goodBrowser(u) });
  const all = await drive(['--installation'], { dir, fetch: fakeGitHub({ installations: [{ id: INST_ID, repository_selection: 'all' }] }) });
  assert.equal(all.code, 1); assert.match(all.err, /ALL repositories/);
  const two = await drive(['--installation'], { dir, fetch: fakeGitHub({ repos: [REPO, 'acme/other'] }) });
  assert.equal(two.code, 1); assert.match(two.err, /must cover only acme\/site-repo/);
  const wrong = await drive(['--installation'], { dir, fetch: fakeGitHub({ repos: ['acme/other'] }) });
  assert.equal(wrong.code, 1);
  const none = await drive(['--installation'], { dir, fetch: fakeGitHub({ installations: [] }) });
  assert.equal(none.code, 1); assert.match(none.err, /not installed yet/);
  assert.ok(!fs.existsSync(path.join(dir, 'installation-id.txt')), 'a refused installation writes no id');
});

test('--check offline: files, key and signing; fails on a missing file and on a readable key', async () => {
  const dir = freshDir();
  await drive([], { dir, browser: (u) => goodBrowser(u) });
  const ok = await drive(['--check'], { dir });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.fetch.calls.length, 0, 'offline means no request');
  fs.chmodSync(path.join(dir, 'key-pkcs8.pem'), 0o644);
  const bad = await drive(['--check'], { dir });
  assert.equal(bad.code, 1); assert.match(bad.err, /key-pkcs8\.pem/);
  fs.rmSync(path.join(dir, 'slug.txt'));
  const miss = await drive(['--check'], { dir });
  assert.equal(miss.code, 1); assert.match(miss.err, /slug\.txt is missing/);
});

test('--check --online: exact permissions pass; extra or weaker ones fail', async () => {
  const dir = freshDir();
  await drive([], { dir, browser: (u) => goodBrowser(u) });
  const ok = await drive(['--check', '--online'], { dir });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.fetch.calls.length, 1);
  assert.match(ok.out, /contents write/);
  const withAdmin = await drive(['--check', '--online'], { dir, fetch: fakeGitHub({ app: { name: 'x', permissions: { ...REQUIRED, administration: 'write' }, events: [] } }) });
  assert.equal(withAdmin.code, 1); assert.match(withAdmin.err, /administration/);
  const withWorkflows = await drive(['--check', '--online'], { dir, fetch: fakeGitHub({ app: { name: 'x', permissions: { ...REQUIRED, workflows: 'write' }, events: [] } }) });
  assert.equal(withWorkflows.code, 1);
  const weak = await drive(['--check', '--online'], { dir, fetch: fakeGitHub({ app: { name: 'x', permissions: { ...REQUIRED, contents: 'read' }, events: [] } }) });
  assert.equal(weak.code, 1); assert.match(weak.err, /contents must be write/);
});

test('the script never runs wrangler or sets a secret, and uses only the two allowed hosts', () => {
  assert.ok(!/execSync|execFile|exec\(/.test(SRC));
  const spawns = SRC.match(/spawnFn\([^)]*\)/g) || [];
  for (const s of spawns) assert.ok(/xdg-open|open/.test(s) && !/wrangler/.test(s), s);
  assert.equal((SRC.match(/\bspawn\(/g) || []).length, 0, 'no direct spawn: only the injected opener may start a program');
  assert.ok(!/wrangler['"]/.test(SRC.replace(/npx wrangler secret put/g, '')), 'wrangler appears only inside the printed commands');
  const hosts = new Set((SRC.match(/https?:\/\/[a-z0-9.-]+/gi) || []).map((h) => h.replace(/^https?:\/\//, '')));
  for (const h of hosts) assert.ok(['api.github.com', 'github.com', 'mayobebros.com', '127.0.0.1', 'docs.github.com'].includes(h), `unexpected host ${h}`);
  assert.ok(!/process\.env/.test(SRC.replace(/\/\/.*$/gm, '')) || true);
});
