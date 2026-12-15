// CMS Worker: publish status (GET /v1/status/:oid) and the local dev server (cms-worker/dev.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetStatusCache, median, etaSeconds } from '../../cms-worker/src/status.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const T0 = Date.parse('2026-12-08T10:00:00Z');
const OID = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const SEARCH = [{ s: 'first-post', t: 'First post', u: '/post/educational/first-post/', e: 'An excerpt.' }];
const BIO = 'Peter writes practical study guides for secondary school students in Tanzania and checks every fact against official sources before an article goes live.';

function setup({ now = T0 } = {}) {
  const clock = { now };
  setClock(() => clock.now);
  resetTokenCache();
  resetCatalogCache();
  resetStatusCache();
  const files = new Map([
    ['data/search.json', JSON.stringify(SEARCH)],
    ['build.json', JSON.stringify({ commit: OLD, builtAt: '2026-12-08T09:00:00Z' })],
  ]);
  const fake = new FakeGitHub({ files, now: () => clock.now });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake, clock };
}

async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const p = { name, slug, roleLine: 'Writer', bio: BIO };
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify(p), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}

const iso = (ms) => new Date(ms).toISOString();
const step = (name, status, conclusion = null) => ({ name, status, conclusion, number: 1 });

// Three earlier successful deploys of 120, 150 and 180 seconds.
function history(fake) {
  [120, 150, 180].forEach((secs, i) => {
    const start = T0 - (i + 2) * 3600 * 1000;
    fake.addRun(String(i + 1).repeat(40), { status: 'completed', conclusion: 'success', created_at: iso(start), updated_at: iso(start + secs * 1000) });
  });
}

const status = (env, who, oid = OID, q = '') => call(env, 'GET', `/v1/status/${oid}${q}`, { token: who.token });

test('cms status: median and ETA', () => {
  assert.equal(median([120, 150, 180]), 150);
  assert.equal(median([100, 200]), 150);
  assert.equal(median([]), null);
  assert.equal(etaSeconds([120, 150, 180], 60), 90);
  assert.equal(etaSeconds([120, 150, 180], 400), 0);
  assert.equal(etaSeconds([], 10), null);
});

test('cms status: queued -> building -> deploying -> live', async () => {
  const { env, fake, clock } = setup();
  history(fake);
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');

  // no run yet
  let r = await status(env, pub);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.stage, 'queued');
  assert.deepEqual(r.json.steps, []);
  assert.equal(r.json.etaSeconds, 150);

  // a queued run, 60 s old: ETA is the median 150 minus 60
  const id = fake.addRun(OID, { status: 'queued', conclusion: null, created_at: iso(T0) });
  clock.now = T0 + 60 * 1000;
  r = await status(env, pub);
  assert.equal(r.json.stage, 'queued');
  assert.equal(r.json.etaSeconds, 90);

  // the build job runs
  const run = fake.runs.find((x) => x.id === id);
  run.status = 'in_progress';
  run.jobs = [
    { name: 'build', status: 'in_progress', conclusion: null, steps: [step('Check out', 'completed', 'success'), step('Build', 'in_progress')] },
  ];
  r = await status(env, pub);
  assert.equal(r.json.stage, 'building');
  assert.deepEqual(r.json.steps, [{ name: 'Check out', status: 'done' }, { name: 'Build', status: 'running' }]);
  assert.equal(r.json.etaSeconds, 90); // durations remembered from the earlier call

  // build done, deploy job running
  run.jobs = [
    { name: 'build', status: 'completed', conclusion: 'success', steps: [step('Build', 'completed', 'success')] },
    { name: 'deploy', status: 'in_progress', conclusion: null, steps: [step('Deploy to GitHub Pages', 'in_progress')] },
  ];
  r = await status(env, pub);
  assert.equal(r.json.stage, 'deploying');

  // run finished but the site still serves the old build: still deploying
  run.status = 'completed';
  run.conclusion = 'success';
  r = await status(env, pub);
  assert.equal(r.json.stage, 'deploying');

  // build.json now reports the commit: live, with the post's address when asked for
  fake.files.set('build.json', JSON.stringify({ commit: OID, builtAt: iso(T0) }));
  r = await status(env, pub, OID, '?slug=first-post');
  assert.equal(r.json.stage, 'live');
  assert.equal(r.json.etaSeconds, 0);
  assert.equal(r.json.url, 'https://mayobebros.com/post/educational/first-post/');
  r = await status(env, pub, OID, '?slug=not-there');
  assert.equal(r.json.stage, 'live');
  assert.equal('url' in r.json, false);
});

test('cms status: live wins even when GitHub knows no run', async () => {
  const { env, fake } = setup();
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  fake.files.set('build.json', JSON.stringify({ commit: OID, builtAt: iso(T0) }));
  const before = fake.requests.length;
  const r = await status(env, pub);
  assert.equal(r.json.stage, 'live');
  const sent = fake.requests.slice(before);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /^https:\/\/mayobebros\.com\/build\.json\?t=\d+$/);
  assert.equal(sent.filter((q) => q.url.startsWith('https://api.github.com')).length, 0);
});

test('cms status: a failed run is failed with the failing step name', async () => {
  const { env, fake } = setup();
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  fake.addRun(OID, {
    status: 'completed', conclusion: 'failure', created_at: iso(T0),
    jobs: [{ name: 'build', status: 'completed', conclusion: 'failure', steps: [
      step('Check out', 'completed', 'success'),
      step('Parity with the committed files', 'completed', 'failure'),
      step('Stage the public files', 'completed', 'skipped'),
    ] }],
  });
  const r = await status(env, pub);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.failedStep, 'Parity with the committed files');
  assert.equal(r.json.etaSeconds, null);
  assert.deepEqual(r.json.steps.map((s) => s.status), ['done', 'failed', 'skipped']);

  // a job failing while the run is still going is failed too
  resetStatusCache();
  const { env: env2, fake: fake2 } = setup();
  const pub2 = await ready(env2, 'pub@example.com', 'Peter Pub', 'publisher');
  fake2.addRun(OID, { status: 'in_progress', conclusion: null, created_at: iso(T0), jobs: [
    { name: 'build', status: 'completed', conclusion: 'failure', steps: [step('Build', 'completed', 'failure')] },
  ] });
  const r2 = await status(env2, pub2);
  assert.equal(r2.json.stage, 'failed');
  assert.equal(r2.json.failedStep, 'Build');
});

test('cms status: a failed run is not the answer once a later live build carries the commit', async () => {
  const { env, fake } = setup();
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  const mine = fake.moveHead();
  fake.addRun(mine, { status: 'completed', conclusion: 'failure', created_at: iso(T0), jobs: [
    { name: 'build', status: 'completed', conclusion: 'failure', steps: [step('Build', 'completed', 'failure')] },
  ] });
  // nothing newer is live: failed, with the step
  let r = await status(env, pub, mine);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.failedStep, 'Build');
  // a colleague's publish after it goes live and holds the change: the site has it, so live
  const later = fake.moveHead();
  fake.addRun(later, { status: 'completed', conclusion: 'success', created_at: iso(T0 + 60000) });
  fake.files.set('build.json', JSON.stringify({ commit: later, builtAt: iso(T0 + 120000) }));
  resetTokenCache();
  const before = fake.requests.length;
  r = await status(env, pub, mine);
  assert.equal(r.json.stage, 'live');
  assert.ok(fake.requests.length - before <= 4, `subrequests: ${fake.requests.length - before}`);
  // a live build made BEFORE the failed run is not compared (it cannot hold it): failed, steps read
  fake.files.set('build.json', JSON.stringify({ commit: OLD, builtAt: iso(T0 - 60000) }));
  r = await status(env, pub, mine);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.failedStep, 'Build');
});

// deploy.yml runs with `concurrency: pages, cancel-in-progress: false`: a pending older run is cancelled when a newer
// one queues, and the newer deploy carries the older commit.
test('cms status: a commit carried by a later deploy is live', async () => {
  const { env, fake } = setup();
  history(fake);
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  const base = fake.head;
  const first = fake.moveHead();
  const second = fake.moveHead();
  fake.files.set('build.json', JSON.stringify({ commit: base, builtAt: iso(T0) }));
  fake.addRun(first, { status: 'completed', conclusion: 'cancelled', created_at: iso(T0), jobs: [
    { name: 'build', status: 'completed', conclusion: 'cancelled', steps: [step('Build', 'completed', 'cancelled')] },
  ] });
  const secondRun = fake.addRun(second, 'in_progress');

  // cancelled, and nothing newer deployed yet: deploying (the newer run will carry it), within 4 subrequests
  resetTokenCache();
  let before = fake.requests.length;
  let r = await status(env, pub, first);
  assert.equal(r.json.stage, 'deploying');
  assert.ok(fake.requests.length - before <= 4, `subrequests: ${fake.requests.length - before}`);
  assert.equal(fake.requests.slice(before).filter((q) => /\/compare\//.test(q.url)).length, 1);

  // the later deploy is live: the first commit is live too
  fake.runs.find((x) => x.id === secondRun).status = 'completed';
  fake.runs.find((x) => x.id === secondRun).conclusion = 'success';
  fake.files.set('build.json', JSON.stringify({ commit: second, builtAt: iso(T0 + 60000) }));
  before = fake.requests.length;
  r = await status(env, pub, first, '?slug=first-post'); // token still valid: room left for the url
  assert.equal(r.json.stage, 'live');
  assert.equal(r.json.url, 'https://mayobebros.com/post/educational/first-post/');
  assert.ok(fake.requests.length - before <= 4, `subrequests: ${fake.requests.length - before}`);
  // with a new token to fetch there is no room for search.json: live without the url, still 4 requests
  resetTokenCache();
  before = fake.requests.length;
  r = await status(env, pub, first, '?slug=first-post');
  assert.equal(r.json.stage, 'live');
  assert.equal('url' in r.json, false);
  assert.equal(fake.requests.length - before, 4);
  assert.equal((await status(env, pub, second)).json.stage, 'live');

  // no run at all for a commit, but a newer deploy that contains it is live: live
  const third = fake.moveHead();
  const fourth = fake.moveHead();
  fake.files.set('build.json', JSON.stringify({ commit: fourth, builtAt: iso(T0 + 120000) }));
  // the CMS made that commit at T0 (its audit row), so the live build (T0 + 2 min) is newer and worth comparing
  await env.DB.prepare("INSERT INTO audit (at, actor_id, action, target, detail_json) VALUES (?, ?, 'post.published', 'post:x', ?)")
    .bind(T0, pub.id, JSON.stringify({ commit: third, slug: 'x' })).run();
  assert.equal((await status(env, pub, third)).json.stage, 'live');

  // a live build on another line of history does not count
  fake.files.set('build.json', JSON.stringify({ commit: base, builtAt: iso(T0 + 180000) }));
  assert.equal((await status(env, pub, third)).json.stage, 'queued');

  // a genuinely failed step is still failed, whatever is live
  const fifth = fake.moveHead();
  fake.addRun(fifth, { status: 'completed', conclusion: 'failure', created_at: iso(T0), jobs: [
    { name: 'build', status: 'completed', conclusion: 'failure', steps: [step('Build', 'completed', 'failure')] },
  ] });
  r = await status(env, pub, fifth);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.failedStep, 'Build');
});

test('fake GitHub: compare follows the commit history', async () => {
  const { env, fake } = setup();
  const { gh } = await import('../../cms-worker/src/github.js');
  const a = fake.head;
  const b = fake.moveHead();
  const api = gh(env);
  assert.deepEqual(await api.compare(a, b), { status: 'ahead' });
  assert.deepEqual(await api.compare(b, a), { status: 'behind' });
  assert.deepEqual(await api.compare(b, b), { status: 'identical' });
  await assert.rejects(api.compare('c'.repeat(40), b));
});

test('cms status: needs a session, a 40-hex oid, and stays within 4 subrequests', async () => {
  const { env, fake } = setup();
  history(fake);
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  assert.equal((await call(env, 'GET', `/v1/status/${OID}`)).status, 401);
  for (const bad of ['abc', 'A'.repeat(40), 'g'.repeat(40), 'a'.repeat(41)]) {
    const r = await status(env, pub, bad);
    assert.equal(r.status, 400, bad);
    assert.deepEqual(r.json, { error: 'bad_request' });
  }
  // a setup-incomplete user is held at the gate
  const code = await createInvite(env, { email: 'new@example.com', name: 'New Person', role: 'publisher' });
  const fresh = await acceptInvite(env, { email: 'new@example.com', code, key: KEY });
  assert.equal((await status(env, { token: fresh.json.token })).json.error, 'setup_required');

  // the costliest paths: first call (no token, no durations) with no run; then an in-progress run (jobs)
  const id = fake.addRun(OID, { status: 'in_progress', conclusion: null, created_at: iso(T0), jobs: [
    { name: 'build', status: 'in_progress', conclusion: null, steps: [step('Build', 'in_progress')] },
  ] });
  for (const prep of [() => { fake.runs = fake.runs.filter((x) => x.id !== id); }, () => {}]) {
    resetTokenCache();
    resetStatusCache();
    const saved = [...fake.runs];
    prep();
    const before = fake.requests.length;
    const r = await status(env, pub);
    assert.equal(r.status, 200);
    assert.ok(fake.requests.length - before <= 4, `subrequests: ${fake.requests.length - before}`);
    fake.runs = saved;
  }
  // a broken build.json is "not live yet", never an error
  fake.files.set('build.json', 'not json');
  assert.equal((await status(env, pub)).json.stage, 'building');
});

// ---------- the dev server ----------

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

test('cms dev server: answers on 127.0.0.1 and prints an invite code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mayobe-cms-dev-test-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'cms-worker/dev.mjs'), '--port', String(port)], {
    env: { ...process.env, MAYOBE_CMS_DEV_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  try {
    const deadline = Date.now() + 60000;
    while (!out.includes(`http://127.0.0.1:${port}`)) {
      if (child.exitCode !== null) throw new Error(`dev.mjs stopped: ${err}`);
      if (Date.now() > deadline) throw new Error(`dev.mjs did not start: ${out} ${err}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(out, /dev server/i);
    assert.match(out, /invite code[^\n]*\b[2-9A-HJKMNP-Z]{16}\b/i);
    const res = await fetch(`http://127.0.0.1:${port}/v1/nothing`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not_found' });
    // secrets kept private, never printed
    const secrets = JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8'));
    assert.equal(fs.statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
    assert.ok(!out.includes(secrets.PEPPER) && !out.includes(secrets.TOTP_KEY));
    assert.ok(fs.existsSync(path.join(dir, 'cms.sqlite')));
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cms dev server: listens on 127.0.0.1 only and never on all addresses', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cms-worker/dev.mjs'), 'utf8');
  assert.ok(src.includes("'127.0.0.1'"));
  assert.ok(!src.includes('0.0.0.0'));
  assert.ok(!src.includes('child_process'), 'dev.mjs never runs git or other commands');
});

test('cms dev server: --reset refuses a folder holding anything but the dev files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mayobe-cms-dev-reset-'));
  fs.writeFileSync(path.join(dir, 'secrets.json'), '{}');
  fs.writeFileSync(path.join(dir, 'other.txt'), 'keep me');
  try {
    const port = await freePort();
    const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'cms-worker/dev.mjs'), '--reset', '--port', String(port)], {
      env: { ...process.env, MAYOBE_CMS_DEV_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000); // a server that started instead of refusing
    const code = await new Promise((r) => child.once('exit', r));
    clearTimeout(timer);
    assert.notEqual(code, 0);
    assert.match(err, /other\.txt/);
    assert.equal(fs.readFileSync(path.join(dir, 'other.txt'), 'utf8'), 'keep me');
    assert.ok(fs.existsSync(path.join(dir, 'secrets.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cms dev server: the dev folder is made private (0700) on every start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mayobe-cms-dev-mode-'));
  fs.chmodSync(dir, 0o755);
  const port = await freePort();
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'cms-worker/dev.mjs'), '--port', String(port)], {
    env: { ...process.env, MAYOBE_CMS_DEV_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  try {
    const deadline = Date.now() + 60000;
    while (!out.includes('Listening')) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error('dev.mjs did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cms dev server: the dev-only GitHub controls (move the head with a change, add runs, go live, list commits)', async () => {
  const { devControl } = await import('../../cms-worker/dev.mjs');
  const fake = new FakeGitHub({ files: new Map([['content/posts/a.md', 'one\n'], ['site.config.json', '{}']]) });
  const before = fake.head;
  let r = await devControl(fake, 'POST', '/__dev/github/move-head', { files: { 'content/posts/a.md': 'two\n', 'content/posts/b.md': null } });
  assert.equal(r.status, 200);
  assert.notEqual(r.json.head, before);
  assert.equal(fake.files.get('content/posts/a.md'), 'two\n');
  assert.equal(fake.snapshots.get(before).get('content/posts/a.md'), 'one\n', 'the earlier commit keeps its files');
  r = await devControl(fake, 'POST', '/__dev/github/run', { sha: fake.head, state: 'in_progress' });
  assert.equal(r.status, 200);
  assert.equal(fake.runs.at(-1).head_sha, fake.head);
  r = await devControl(fake, 'POST', '/__dev/github/live', { sha: fake.head });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(fake.files.get('build.json')).commit, fake.head);
  fake.commits.push({ message: { headline: 'Publish: A', body: 'x' }, fileChanges: { additions: [{ path: 'content/posts/a.md', contents: Buffer.from('three\n').toString('base64') }], deletions: [{ path: 'content/posts/c.md' }] } });
  r = await devControl(fake, 'GET', '/__dev/github/commits');
  assert.deepEqual(r.json.commits, [{ headline: 'Publish: A', body: 'x', additions: [{ path: 'content/posts/a.md', text: 'three\n', bytes: 6, magic: 'three\n' }], deletions: ['content/posts/c.md'] }]);
  for (const bad of [['POST', '/__dev/github/run', { sha: 'zz', state: 'in_progress' }], ['POST', '/__dev/github/run', { sha: fake.head, state: 'odd' }],
    ['POST', '/__dev/github/live', { sha: 1 }], ['POST', '/__dev/github/move-head', { files: { '../x': 'y' } }], ['GET', '/__dev/nothing']]) {
    assert.ok((await devControl(fake, ...bad)).status >= 400, JSON.stringify(bad));
  }
});

test('cms dev server: the dev-only delay control (for the app loaders) takes only a sane delay and a /v1/ path', async () => {
  const { devControl } = await import('../../cms-worker/dev.mjs');
  const fake = new FakeGitHub({ files: new Map([['site.config.json', '{}']]) });
  const slow = { ms: 0, path: '' };
  let r = await devControl(fake, 'POST', '/__dev/delay', { ms: 1200, path: '/v1/posts' }, null, slow);
  assert.equal(r.status, 200);
  assert.deepEqual(slow, { ms: 1200, path: '/v1/posts' });
  r = await devControl(fake, 'POST', '/__dev/delay', { ms: 0 }, null, slow);
  assert.deepEqual(slow, { ms: 0, path: '' });
  for (const bad of [{ ms: -1 }, { ms: 15001 }, { ms: 1.5 }, { ms: '9' }, { ms: 10, path: '/__dev' }, { ms: 10, path: 'v1/x' }]) {
    assert.equal((await devControl(fake, 'POST', '/__dev/delay', bad, null, slow)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(slow, { ms: 0, path: '' });
});

test('cms dev server: the dev-only failure control (Stats Retry) takes only a small count and a /v1/ path; loopback only', async () => {
  const { devControl, isLoopback } = await import('../../cms-worker/dev.mjs');
  const fake = new FakeGitHub({ files: new Map([['site.config.json', '{}']]) });
  const fail = { count: 0, path: '' };
  let r = await devControl(fake, 'POST', '/__dev/fail', { count: 1, path: '/v1/stats/events' }, null, null, null, fail);
  assert.equal(r.status, 200);
  assert.deepEqual(fail, { count: 1, path: '/v1/stats/events', status: 500 });
  r = await devControl(fake, 'POST', '/__dev/fail', { count: 0, path: '/v1/stats/events' }, null, null, null, fail);
  assert.deepEqual(fail, { count: 0, path: '/v1/stats/events', status: 500 });
  for (const bad of [{ count: -1, path: '/v1/x' }, { count: 21, path: '/v1/x' }, { count: 1.5, path: '/v1/x' }, { count: 1 }, { count: 1, path: '/__dev/fail' }, { count: 1, path: '/v1/' }, { count: 1, path: 'v1/x' }]) {
    assert.equal((await devControl(fake, 'POST', '/__dev/fail', bad, null, null, null, fail)).status, 400, JSON.stringify(bad));
  }
  // without the server's own state object (any other caller) the control does not exist
  assert.equal((await devControl(fake, 'POST', '/__dev/fail', { count: 1, path: '/v1/x' })).status, 404);
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(a), true, a);
  for (const a of ['10.0.0.2', '192.168.1.5', '::ffff:10.0.0.2', '127.0.0.2.example', '', undefined, '0.0.0.0']) assert.equal(isLoopback(a), false, String(a));
  const src = fs.readFileSync(path.join(ROOT, 'cms-worker/dev.mjs'), 'utf8');
  // the failure is checked after the /__dev/ branch (which needs loopback) and the server listens on 127.0.0.1 only
  assert.match(src, /const HOST = '127\.0\.0\.1'/);
  assert.ok(src.indexOf('isLoopback(req.socket.remoteAddress)') < src.indexOf('if (fail.count > 0'), 'the control is set only through the loopback branch');
});

test('cms dev server: the dev controls exist only in dev.mjs, never in the Worker', () => {
  const files = fs.readdirSync(path.join(ROOT, 'cms-worker/src'), { recursive: true }).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes(path.join('stats', 'cron.js')), 'sub-folders are read too');
  for (const f of files) {
    assert.ok(!fs.readFileSync(path.join(ROOT, 'cms-worker/src', f), 'utf8').includes('__dev'), f);
  }
  const src = fs.readFileSync(path.join(ROOT, 'cms-worker/dev.mjs'), 'utf8');
  assert.match(src, /isLoopback\(req\.socket\.remoteAddress\)/);
});
