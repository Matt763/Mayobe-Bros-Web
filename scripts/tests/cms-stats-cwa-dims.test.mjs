// CMS Worker stats: the Cloudflare Web Analytics breakdowns (pages, referrers, countries, devices, browsers) saved by the cron
// job `cwa_dims` (src/stats/cwa-dims.js, migration 0022) and read by GET /v1/stats/cloudflare/dims. The GraphQL question and the
// field names it asks for, the top N + '(other)' rows, one atomic idempotent day, the plan (follows the day job, newest first,
// skips days that are lost, waits an hour after a failure), the per-dimension fallback when Cloudflare refuses a field, plain
// failure sentences with no secret, the budget, and the route (shape, sums, gaps with reasons, roles, bad queries). A fake
// Cloudflare only: the real field names were NOT seen in a live answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { runCron, JOBS } from '../../cms-worker/src/stats/cron.js';
import { withCwaJobs, latestDay, floorDay, MSG_NO_EVENTS } from '../../cms-worker/src/stats/cwa.js';
import {
  withCwaDimsJobs, dimsQuery, dimRows, cleanKey, planDims, storeDims, classifyDims,
  DIM_FIELDS, DIM_NAMES, DIM_TOP, OTHER_KEY, KEY_MAX, DIMS_COST, MSG_DIMS_NONE, MSG_DIMS_PARTIAL,
} from '../../cms-worker/src/stats/cwa-dims.js';
import { ACCOUNT } from '../../cms-worker/test/fake-ae.mjs';
import { subrequestBudget } from '../../cms-worker/src/stats/cf.js';

const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const KEY = Buffer.alloc(32, 7).toString('base64url');
const SITE_TAG = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'cf-token-SECRET-0123456789';
const NOW = Date.parse('2026-12-13T06:00:00Z'); // the newest day is 2026-12-12 (UTC yesterday)
const TARGET = '2026-12-12';
const DAY_MS = 86_400_000;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const ctx = { waitUntil() {}, passThroughOnException() {} };
const SECRETS = [TOKEN, SITE_TAG];
// a GitHub App key, so the catalog (the page titles of the route) can be read through the fake GitHub
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

// ---------------- a fake Cloudflare GraphQL (the dimension question only) ----------------

// data(day) -> { page: [[key, visits, views], ...], referrer: [...], ... } or null = no groups at all that day
const sample = () => ({
  page: [['/post/educational/necta-guide/', 30, 60], ['/', 20, 25], ['/past-papers/', 5, 5]],
  referrer: [['www.google.com', 40, 50], ['', 10, 30], ['l.facebook.com', 3, 3]],
  country: [['TZ', 45, 80], ['KE', 4, 6], ['UG', 1, 2]],
  device: [['mobile', 40, 70], ['desktop', 10, 18]],
  browser: [['Chrome', 35, 60], ['Safari', 8, 12], ['Firefox', 3, 5]],
});
function fakeCf() {
  const c = {
    calls: [], status: 200, data: () => sample(), badFields: new Set(), failNth: null, errorsFor: null,
  };
  c.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    c.calls.push({ url: String(url), auth: init.headers?.Authorization, query: body.query, vars: body.variables });
    if (c.failNth && c.calls.length === c.failNth.n) {
      if (c.failNth.throw) throw new TypeError('network down');
      return new Response('{"errors":[{"message":"unavailable"}]}', { status: c.failNth.status });
    }
    if (c.status !== 200) return new Response('{"errors":[{"message":"nope"}]}', { status: c.status });
    const day = body.variables.start.slice(0, 10);
    const groups = [...body.query.matchAll(/(\w+): rumPageloadEventsAdaptiveGroups\(limit: (\d+)[\s\S]*?dimensions \{ (\w+) \}/g)].map((m) => ({ alias: m[1], limit: Number(m[2]), field: m[3] }));
    if (!groups.length) return Response.json({ data: { viewer: { accounts: [{}] } } });
    for (const g of groups) {
      if (c.badFields.has(g.field)) return Response.json({ data: null, errors: [{ message: `Cannot query field "${g.field}" on type "RumPageloadEventsAdaptiveGroupsDimensions"` }] });
    }
    if (c.errorsFor && c.errorsFor(day)) return Response.json({ data: null, errors: c.errorsFor(day) });
    const data = c.data(day);
    const acc = {};
    for (const g of groups) {
      const rows = data?.[g.alias] ?? [];
      acc[g.alias] = rows.slice(0, g.limit).map(([key, visits, views]) => ({ count: views, sum: { visits }, dimensions: { [g.field]: key } }));
    }
    return Response.json({ data: { viewer: { accounts: [acc] } } });
  };
  return c;
}

const CATEGORIES = [{ name: 'Education', slug: 'educational', labels: [] }];
const POST_PATH = '/post/educational/necta-guide/';

function setup({ cf: cfOpt = {}, extra = {}, tag = SITE_TAG, token = TOKEN } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga' }] })],
    ['data/search.json', JSON.stringify([{ s: 'necta-guide', t: 'The NECTA guide', u: POST_PATH, e: 'x', c: 'Education', l: '', d: '2026-11-01' }])],
    ['content/posts/necta-guide.md', '---\ntitle: The NECTA guide\ndate: 2026-11-01\nauthor: Mclean Mbaga\ncategory: educational\nexcerpt: x\n---\n\nBody.\n'],
  ]);
  const cf = Object.assign(fakeCf(), cfOpt);
  const env = makeEnv({
    GITHUB: new FakeGitHub({ files }), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, CLOUDFLARE: cf, CF_ACCOUNT_ID: ACCOUNT, STATS_DATASET: 'mayobe_hits',
    ...(token ? { CF_API_TOKEN: token } : {}), ...(tag ? { CWA_SITE_TAG: tag } : {}), ...extra,
  });
  return { env, cf };
}

const only = (...names) => withCwaDimsJobs(withCwaJobs(JOBS)).filter((j) => names.includes(j.name));
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;
const ins = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const jobRow = async (env, day) => (await all(env, "SELECT * FROM st_jobs WHERE job = 'cwa_dims' AND day = ?", day))[0];
const dimRowsOf = async (env, day, dim) => (await all(env, 'SELECT key, visits, views FROM st_cwa_dim_day WHERE day = ? AND dim = ? ORDER BY views DESC, key', day, dim)).map((x) => ({ ...x }));
const runDims = (env, now = NOW) => runCron(env, ctx, now, only('cwa_dims'));
// the day job's two rows, as the cwa job writes them
const cwaDone = async (env, d, v = {}) => {
  await ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at) VALUES ('cwa', ?, 'done', 1, 1, ?)", d, Date.now());
  await ins(env, 'INSERT OR REPLACE INTO st_cwa_day (day, visits, pageviews, sampled) VALUES (?, ?, ?, 1)', d, 'visits' in v ? v.visits : 45, 'pageviews' in v ? v.pageviews : 90);
};
const cwaStatus = (env, d, status) => ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, ?, 1, 0, ?, 'x')", d, status, Date.now());

function captureConsole() {
  const lines = [];
  const orig = {};
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) {
    orig[k] = console[k];
    console[k] = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.message : JSON.stringify(x))).join(' '));
  }
  return { lines, restore: () => Object.assign(console, orig) };
}
const assertNoSecret = (text, where) => {
  for (const s of SECRETS) assert.ok(!String(text).includes(s), `${where} holds a secret: ${s.slice(0, 10)}`);
};

// ---------------- migration ----------------

test('cwa dims: migration 0022 applies after 0021, twice, with the dimension check', () => {
  const db = new DatabaseSync(':memory:');
  const names = fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();
  assert.ok(names.includes('0022_stats_cwa_dims.sql'));
  assert.equal(names.indexOf('0022_stats_cwa_dims.sql'), names.indexOf('0021_passkeys.sql') + 1);
  for (const n of names) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  db.exec(fs.readFileSync(new URL('0022_stats_cwa_dims.sql', MIGRATIONS), 'utf8'));
  const info = db.prepare('PRAGMA table_info(st_cwa_dim_day)').all();
  assert.deepEqual(info.map((c) => c.name), ['day', 'dim', 'key', 'visits', 'views']);
  assert.deepEqual(info.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name), ['day', 'dim', 'key']);
  assert.equal(info.find((c) => c.name === 'visits').notnull, 0); // the '(other)' row has none
  assert.equal(info.find((c) => c.name === 'views').notnull, 1);
  db.exec("INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES ('2026-12-01', 'page', '/', NULL, 3)");
  assert.throws(() => db.exec("INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES ('2026-12-01', 'visitor', 'x', 1, 1)"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES ('2026-12-01', 'page', '/', 1, 1)"), /UNIQUE|PRIMARY/);
});

// ---------------- the question and the answer ----------------

test('cwa dims: the question asks five groups with the field names, count order, a top N each and the proven filter', () => {
  const q = dimsQuery();
  assert.deepEqual(DIM_FIELDS, { page: 'requestPath', referrer: 'refererHost', country: 'countryName', device: 'deviceType', browser: 'userAgentBrowser' });
  for (const d of DIM_NAMES) {
    const re = new RegExp(`${d}: rumPageloadEventsAdaptiveGroups\\(limit: ${DIM_TOP[d]}, orderBy: \\[count_DESC\\], filter: \\{ siteTag: \\$siteTag, bot: 0, datetime_geq: \\$start, datetime_lt: \\$end \\}\\)`);
    assert.match(q, re, d);
    assert.match(q, new RegExp(`dimensions \\{ ${DIM_FIELDS[d]} \\}`), d);
  }
  assert.match(q, /\$accountTag: string!, \$siteTag: string!, \$start: Time!, \$end: Time!/);
  assert.match(q, /sum \{ visits \}/);
  // one dimension alone (the fallback)
  const one = dimsQuery(['browser']);
  assert.match(one, /browser: rumPageloadEventsAdaptiveGroups/);
  assert.ok(!/page: rumPageload|country: rumPageload/.test(one));
  assert.deepEqual(DIM_TOP, { page: 50, referrer: 30, country: 30, device: 10, browser: 15 });
});

test('cwa dims: dimRows sorts by page loads, keeps the top N, adds (other) from the day total, cleans keys, merges duplicates', () => {
  const acc = { page: [
    { count: 5, sum: { visits: 2 }, dimensions: { requestPath: '/b' } },
    { count: 9, sum: { visits: 4 }, dimensions: { requestPath: '/a' } },
    { count: 3, sum: { visits: 1 }, dimensions: { requestPath: null } },
    { count: 2, sum: { visits: 1 }, dimensions: { requestPath: '' } }, // merges with the null one: both are ''
    { count: 1, sum: { visits: 1 }, dimensions: { requestPath: '/ev​il‮\n' } },
    { count: 4, sum: { visits: 1 }, dimensions: { requestPath: OTHER_KEY } }, // a real key can never be the remainder row's name
    { count: 1, sum: { visits: 1 }, dimensions: { requestPath: { not: 'a string' } } },
  ] };
  const rows = dimRows(acc, 'page', 30);
  assert.deepEqual(rows, [['/a', 4, 9], ['', 2, 5], ['/b', 2, 5], ['/evil', 1, 1], [OTHER_KEY, null, 10]]); // 30 - (9 + 5 + 5 + 1) = 10
  // no total known: no remainder row
  assert.ok(!dimRows(acc, 'page', null).some((r) => r[0] === OTHER_KEY));
  // the kept rows already add up to the total (or more, by rounding): no remainder
  assert.ok(!dimRows(acc, 'page', 20).some((r) => r[0] === OTHER_KEY));
  assert.ok(!dimRows(acc, 'page', 5).some((r) => r[0] === OTHER_KEY));
  // the top N cap
  const many = { device: Array.from({ length: 30 }, (_, i) => ({ count: 100 - i, sum: { visits: 1 }, dimensions: { deviceType: `d${i}` } })) };
  assert.equal(dimRows(many, 'device', null).length, DIM_TOP.device);
  // shapes this code does not read are a schema ('dataset') problem of that dimension, never zeros
  for (const bad of [{}, { page: 'x' }, { page: [{ count: 1 }] }, { page: [{ count: 1, dimensions: { other: 'x' } }] }, { page: [{ count: -1, dimensions: { requestPath: '/' } }] }]) {
    assert.throws(() => dimRows(bad, 'page', 5), (e) => e.kind === 'dataset', JSON.stringify(bad));
  }
  assert.equal(cleanKey('x'.repeat(KEY_MAX + 50)).length, KEY_MAX);
  assert.equal(cleanKey(undefined), '');
  assert.equal(cleanKey(7), '7');
  assert.equal(cleanKey(true), null);
});

// ---------------- the day job ----------------

test('cwa dims: a finished day is saved in one batch with its st_jobs row, within the declared budget, and again is a no-op', async () => {
  const { env, cf } = setup();
  await cwaDone(env, TARGET);
  const r = await runDims(env);
  assert.deepEqual(r.ran, ['cwa_dims'], JSON.stringify(r));
  assert.equal(cf.calls.length, 1, 'one combined question');
  assert.equal(cf.calls[0].auth, `Bearer ${TOKEN}`);
  assert.equal(cf.calls[0].vars.siteTag, SITE_TAG);
  assert.equal(cf.calls[0].vars.start, `${TARGET}T00:00:00Z`);
  assert.equal(cf.calls[0].vars.end, `${addDays(TARGET, 1)}T00:00:00Z`);
  assert.ok(r.subrequests <= DIMS_COST + 3, `${r.subrequests} subrequests`); // plan + question + batch, the lease and its release
  assert.deepEqual(await dimRowsOf(env, TARGET, 'page'), [
    { key: POST_PATH, visits: 30, views: 60 }, { key: '/', visits: 20, views: 25 }, { key: '/past-papers/', visits: 5, views: 5 },
  ]);
  // the day's page loads were 90; the three pages hold 90: no '(other)' row
  assert.ok(!(await dimRowsOf(env, TARGET, 'page')).some((x) => x.key === OTHER_KEY));
  // the browsers hold 77 of 90: the rest is '(other)', with page loads and no visits
  const b = await dimRowsOf(env, TARGET, 'browser');
  assert.deepEqual(b.find((x) => x.key === OTHER_KEY), { key: OTHER_KEY, visits: null, views: 13 });
  assert.equal(b.reduce((s, x) => s + x.views, 0), 90);
  for (const d of DIM_NAMES) assert.ok((await dimRowsOf(env, TARGET, d)).length > 0, d);
  const row = await jobRow(env, TARGET);
  assert.equal(row.status, 'done');
  assert.equal(row.tries, 1);
  assert.equal(row.error, null);
  assert.equal(row.rows, (await all(env, 'SELECT COUNT(*) AS n FROM st_cwa_dim_day WHERE day = ?', TARGET))[0].n);
  // idempotent: the day is settled, nothing is asked again
  const again = await runDims(env, NOW + 3600e3);
  assert.deepEqual(again.skipped.map((s) => s.why), ['not_due']);
  assert.equal(cf.calls.length, 1);
  // storing it again (a manual re-run) replaces the rows, never doubles them
  await storeDims(env, TARGET, 90, NOW);
  assert.equal((await dimRowsOf(env, TARGET, 'page')).length, 3);
  assert.equal((await jobRow(env, TARGET)).tries, 2);
});

test('cwa dims: the plan follows the day job: newest saved day first, then older ones, one day a run; unsaved and lost days are skipped', async () => {
  const { env, cf } = setup();
  assert.equal(await planDims(env, NOW), null, 'no day saved yet');
  await cwaDone(env, TARGET);
  await cwaDone(env, addDays(TARGET, -1));
  await cwaStatus(env, addDays(TARGET, -2), 'lost');
  await cwaStatus(env, addDays(TARGET, -3), 'failed');
  await cwaDone(env, addDays(TARGET, -4));
  const days = [];
  for (let i = 0; i < 5; i++) {
    const r = await runDims(env, NOW + i * 15 * 60e3);
    if (r.ran.includes('cwa_dims')) days.push(cf.calls.at(-1).vars.start.slice(0, 10));
  }
  assert.deepEqual(days, [TARGET, addDays(TARGET, -1), addDays(TARGET, -4)]);
  assert.equal((await all(env, "SELECT COUNT(*) AS n FROM st_jobs WHERE job = 'cwa_dims' AND status = 'done'"))[0].n, 3);
  assert.equal(await jobRow(env, addDays(TARGET, -2)), undefined, 'a lost day has no breakdown row');
  assert.equal(await jobRow(env, addDays(TARGET, -3)), undefined, 'a day the day job has not saved is not asked yet');
  // not connected: nothing is asked
  const off = setup({ tag: null });
  await cwaDone(off.env, TARGET);
  assert.equal((await runDims(off.env)).skipped[0].why, 'not_due');
  assert.equal(off.cf.calls.length, 0);
});

test('cwa dims: a day with no page loads needs no question and says so; a day the day job saved with 0 or NULL page loads', async () => {
  for (const pageviews of [null, 0]) {
    const { env, cf } = setup();
    await cwaDone(env, TARGET, { visits: null, pageviews });
    await ins(env, "INSERT OR REPLACE INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES (?, 'page', '/stale', 1, 1)", TARGET);
    const r = await runDims(env);
    assert.deepEqual(r.ran, ['cwa_dims']);
    assert.equal(cf.calls.length, 0);
    const row = await jobRow(env, TARGET);
    assert.equal(row.status, 'done');
    assert.equal(row.rows, 0);
    assert.equal(row.error, MSG_NO_EVENTS);
    assert.equal((await all(env, 'SELECT COUNT(*) AS n FROM st_cwa_dim_day'))[0].n, 0, 'old rows of the day are replaced');
  }
});

test('cwa dims: Cloudflare refuses a field: the question is asked again one dimension at a time and the others are saved', async () => {
  const { env, cf } = setup({ cf: { badFields: new Set(['userAgentBrowser']) } });
  await cwaDone(env, TARGET);
  const r = await runDims(env);
  assert.deepEqual(r.ran, ['cwa_dims'], JSON.stringify(r));
  assert.equal(cf.calls.length, 1 + DIM_NAMES.length, 'the combined question, then one each');
  assert.equal((await dimRowsOf(env, TARGET, 'browser')).length, 0);
  for (const d of DIM_NAMES.filter((x) => x !== 'browser')) assert.ok((await dimRowsOf(env, TARGET, d)).length > 0, d);
  const row = await jobRow(env, TARGET);
  assert.equal(row.status, 'done');
  assert.equal(row.error, `${MSG_DIMS_PARTIAL}: browser`);
  assert.equal(row.tries, 1);
  assertNoSecret(row.error, 'the note');
});

test('cwa dims: every field refused is a failure of the connection, never a done day; it is retried every hour', async () => {
  const { env, cf } = setup({ cf: { badFields: new Set(Object.values(DIM_FIELDS)) } });
  await cwaDone(env, TARGET);
  const cons = captureConsole();
  let r;
  try {
    r = await runDims(env);
  } finally {
    cons.restore();
  }
  assert.deepEqual(r.failed.map((f) => f.name), ['cwa_dims']);
  assert.equal(r.failed[0].error, MSG_DIMS_NONE);
  const row = await jobRow(env, TARGET);
  assert.equal(row.status, 'failed');
  assert.equal(row.tries, 0, 'a failure that is not about the day does not count toward giving it up');
  assert.equal((await all(env, 'SELECT COUNT(*) AS n FROM st_cwa_dim_day'))[0].n, 0);
  assertNoSecret(cons.lines.join('\n'), 'the log');
  const calls = cf.calls.length;
  assert.equal((await runDims(env, NOW + 30 * 60e3)).ran.length, 0, 'waits for the hour');
  assert.equal(cf.calls.length, calls);
  cf.badFields.clear();
  const later = await runDims(env, NOW + 61 * 60e3);
  assert.deepEqual(later.ran, ['cwa_dims']);
  assert.equal((await jobRow(env, TARGET)).status, 'done');
});

test('cwa dims: the one-dimension fallback starts only with room for every dimension and the batch, else the day waits', async () => {
  const { env } = setup({ cf: { badFields: new Set(['requestPath']) } });
  await cwaDone(env, TARGET);
  const b = subrequestBudget(40, 2);
  env.STATS_SUBREQ = b;
  b.used = 40 - 2 - 3; // 3 left: enough for the combined question and the batch, not for five more questions
  await assert.rejects(() => storeDims(env, TARGET, 90, NOW), (e) => e.message === 'budget');
  assert.equal((await all(env, 'SELECT COUNT(*) AS n FROM st_cwa_dim_day'))[0].n, 0, 'nothing half saved');
});

test('cwa dims: failures are plain sentences: a 400 for an old day is lost, inside the window it counts, anything else is retried', async () => {
  const env = {};
  assert.equal(classifyDims({ kind: 'bad400' }, addDays(latestDay(NOW), -40), NOW, 0, env).status, 'lost');
  assert.equal(classifyDims({ kind: 'bad400' }, TARGET, NOW, 0, env).status, 'failed');
  assert.equal(classifyDims({ kind: 'bad400' }, TARGET, NOW, 5, env).status, 'gave_up');
  const t = classifyDims(new Error('Cloudflare answered 503'), TARGET, NOW, 2, env);
  assert.deepEqual([t.status, t.bump], ['failed', 0]);
  // through the cron: a 401 is a failure of the connection, a 400 for an old day is lost and never retried
  const a = setup({ cf: { status: 401 } });
  await cwaDone(a.env, TARGET);
  const cons = captureConsole();
  try {
    const r = await runDims(a.env);
    assert.deepEqual(r.failed.map((f) => f.name), ['cwa_dims']);
    assert.match(r.failed[0].error, /refused the token/);
    assertNoSecret(JSON.stringify(r), 'the cron summary');
  } finally {
    cons.restore();
  }
  assert.equal((await jobRow(a.env, TARGET)).tries, 0);
  const old = addDays(latestDay(NOW), -40);
  const b = setup({ cf: { status: 400 } });
  await cwaDone(b.env, old);
  const rb = await runDims(b.env);
  assert.deepEqual(rb.failed, []);
  assert.equal((await jobRow(b.env, old)).status, 'lost');
  assert.equal((await runDims(b.env, NOW + 2 * 3600e3)).ran.length, 0, 'a lost day is never retried');
});

test('cwa dims: a network error or an answer with no account is a failure of the connection, nothing stored', async () => {
  for (const failNth of [{ n: 1, throw: true }, { n: 1, status: 503 }]) {
    const { env } = setup({ cf: { failNth } });
    await cwaDone(env, TARGET);
    const cons = captureConsole();
    try {
      const r = await runDims(env);
      assert.deepEqual(r.failed.map((f) => f.name), ['cwa_dims']);
    } finally {
      cons.restore();
    }
    assert.equal((await all(env, 'SELECT COUNT(*) AS n FROM st_cwa_dim_day'))[0].n, 0);
    assert.equal((await jobRow(env, TARGET)).status, 'failed');
  }
});

test('cwa dims: the job is wired after cwa and before inspect, costs 3, and the day job is untouched by it', () => {
  const names = withCwaDimsJobs(withCwaJobs(JOBS)).map((j) => j.name);
  assert.ok(names.indexOf('cwa') < names.indexOf('cwa_dims') && names.indexOf('cwa_dims') < names.indexOf('inspect'));
  assert.equal(DIMS_COST, 3);
  assert.equal(JOBS.find((j) => j.name === 'cwa_dims').cost, 3);
  assert.equal(typeof withCwaDimsJobs(JOBS).find((j) => j.name === 'cwa_dims').run, 'function');
  assert.equal(floorDay(NOW) <= TARGET, true);
});

// ---------------- the route ----------------

async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}
const get = (env, who, path) => call(env, 'GET', path, { token: who?.token });
const LATEST = latestDay(Date.now());
const day = (n) => addDays(LATEST, n);
async function routeSetup(opts) {
  const s = setup(opts);
  s.team = {
    owner: await ready(s.env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
    admin: await ready(s.env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(s.env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
  return s;
}
// A saved breakdown day, as the job writes it: the day job's rows, its own st_jobs row and the dimension rows.
async function saveDay(env, d, { views = 90, visits = 45, rows } = {}) {
  await cwaDone(env, d, { visits, pageviews: views });
  const data = rows ?? sample();
  for (const dim of DIM_NAMES) {
    const list = dimRows({ [dim]: data[dim].map(([k, v, w]) => ({ count: w, sum: { visits: v }, dimensions: { [DIM_FIELDS[dim]]: k } })) }, dim, views);
    for (const [k, v, w] of list) await ins(env, 'INSERT OR REPLACE INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES (?, ?, ?, ?, ?)', d, dim, k, v, w);
  }
  await ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at) VALUES ('cwa_dims', ?, 'done', 1, 9, ?)", d, Date.now());
}

test('GET /v1/stats/cloudflare/dims: shape, rows summed over the saved days, (other) last with no visits, titles for pages', async () => {
  const { env, team } = await routeSetup();
  await saveDay(env, day(-2));
  await saveDay(env, day(-1), { rows: { ...sample(), page: [['/', 10, 12], [POST_PATH, 10, 40], ['/x/', 1, 1]] } });
  const r = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=page&range=week');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const j = r.json;
  assert.equal(j.source, 'cloudflare');
  assert.equal(j.connected, true);
  assert.equal(j.sampled, true);
  assert.equal(j.tz, 'UTC');
  assert.equal(j.dim, 'page');
  assert.equal(j.state, 'ok');
  assert.equal(j.lastError, null);
  assert.equal(j.asked, 'week');
  assert.deepEqual(j.days, { from: day(-2), to: day(-1), saved: 2 });
  assert.deepEqual(j.range, { from: day(-2), to: day(0) });
  assert.deepEqual(j.gaps, [day(0)]);
  assert.deepEqual(j.states, [{ day: day(0), state: 'pending' }]);
  assert.equal(j.clamped, null);
  assert.equal(j.truncated, false);
  // day(-2): the guide 30/60, '/' 20/25, '/past-papers/' 5/5 (+ no other: 90 total); day(-1): '/' 10/12, the guide 10/40, '/x/' 1/1, other 37
  assert.deepEqual(j.rows, [
    { key: POST_PATH, title: 'The NECTA guide', visits: 40, views: 100 },
    { key: '/', title: null, visits: 30, views: 37 },
    { key: '/past-papers/', title: null, visits: 5, views: 5 },
    { key: '/x/', title: null, visits: 1, views: 1 },
    { key: OTHER_KEY, title: null, visits: null, views: 37 },
  ]);
  // the totals are Cloudflare's own totals of the saved days; the views of the rows add up to them
  assert.deepEqual(j.total, { visits: 90, views: 180 });
  assert.equal(j.rows.reduce((s, x) => s + x.views, 0), j.total.views);
  assert.deepEqual(j.notes.map((n) => n.id), ['sampled', 'utc', 'top', 'overlap']);
  // another dimension: no titles
  const c = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=country&range=week');
  assert.deepEqual(c.json.rows[0], { key: 'TZ', visits: 90, views: 160 });
  assert.ok(c.json.rows.every((x) => !('title' in x)));
  assert.deepEqual(c.json.rows.at(-1).key, OTHER_KEY); // 90 - 88 = 2 per day
  assert.deepEqual(c.json.rows.at(-1), { key: OTHER_KEY, visits: null, views: 4 });
  // the same days for every dimension (the five dimensions share one saved day)
  for (const dim of DIM_NAMES) {
    const x = await get(env, team.owner, `/v1/stats/cloudflare/dims?dim=${dim}&range=week`);
    assert.equal(x.status, 200, dim);
    assert.equal(x.json.rows.reduce((s, y) => s + y.views, 0), 180, dim);
  }
});

test('GET /v1/stats/cloudflare/dims: a day with nothing saved is a gap with its reason; leading days before the first saved day are not listed', async () => {
  const { env, team } = await routeSetup();
  await saveDay(env, day(-6));
  // day(-5): the day job found no events; day(-4): its breakdown failed; day(-3): lost; day(-2): breakdown done but not for this dimension
  await cwaDone(env, day(-5), { visits: null, pageviews: null });
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'done', 1, 0, ?, ?)", day(-5), Date.now(), MSG_NO_EVENTS);
  await cwaDone(env, day(-4));
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'failed', 0, 0, ?, 'Cloudflare answered 503')", day(-4), Date.now());
  await cwaStatus(env, day(-3), 'lost');
  await cwaDone(env, day(-2));
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'done', 1, 4, ?, ?)", day(-2), Date.now(), `${MSG_DIMS_PARTIAL}: browser`);
  for (const dim of ['page', 'referrer', 'country', 'device']) await ins(env, "INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES (?, ?, 'x', 1, 90)", day(-2), dim);
  const r = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=browser&range=month');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.days, { from: day(-6), to: day(-6), saved: 1 });
  assert.deepEqual(r.json.range, { from: day(-6), to: day(0) }); // the days before the first saved day are not "gaps": they are not reached yet
  assert.deepEqual(r.json.states, [
    { day: day(-5), state: 'no_events' }, { day: day(-4), state: 'failed' }, { day: day(-3), state: 'lost' }, { day: day(-2), state: 'unavailable' },
    { day: day(-1), state: 'pending' }, { day: day(0), state: 'pending' },
  ]);
  assert.deepEqual(r.json.gaps, r.json.states.map((s) => s.day));
  assert.equal(r.json.state, 'ok'); // a day's failure is a gap with its reason; the job is "failing" only while its newest run failed (a later day was saved after it)
  // the totals are those of the saved days only
  assert.deepEqual(r.json.total, { visits: 45, views: 90 });
});

test('GET /v1/stats/cloudflare/dims: failing keeps the older numbers and says why; connected with nothing saved is empty; not connected is said plainly', async () => {
  const { env, team } = await routeSetup();
  let r = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=page&range=week');
  assert.equal(r.json.state, 'empty');
  assert.deepEqual(r.json.rows, []);
  assert.equal(r.json.total, null);
  assert.deepEqual(r.json.days, { from: null, to: null, saved: 0 });
  assert.deepEqual(r.json.gaps, []);
  await saveDay(env, day(-1));
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'failed', 0, 0, ?, ?)", day(0), Date.now() + 60e3, `Cloudflare answered 503 ${TOKEN}`);
  r = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=page&range=week');
  assert.equal(r.json.state, 'failing');
  assert.match(r.json.lastError, /503/);
  assertNoSecret(JSON.stringify(r.json), 'the answer');
  assert.ok(r.json.rows.length > 0, 'the older numbers stay');
  for (const o of [{ tag: null }, { token: null }, { tag: 'FILL-IN-web-analytics-site-tag' }]) {
    const x = await routeSetup(o);
    const n = await get(x.env, x.team.owner, '/v1/stats/cloudflare/dims?dim=page&range=week');
    assert.equal(n.status, 200);
    assert.deepEqual(n.json, { source: 'cloudflare', connected: false, tz: 'UTC', dim: 'page' });
    assert.equal(x.cf.calls.length, 0);
  }
});

test('GET /v1/stats/cloudflare/dims: from and to, the range presets and the clamp to the newest saved day', async () => {
  const { env, team } = await routeSetup();
  for (const n of [-5, -4, -3, -2, -1]) await saveDay(env, day(n), { views: 10 + n + 6, visits: 5 });
  const custom = await get(env, team.owner, `/v1/stats/cloudflare/dims?dim=device&from=${day(-4)}&to=${day(-3)}`);
  assert.equal(custom.status, 200, JSON.stringify(custom.json));
  assert.equal(custom.json.asked, 'custom');
  assert.deepEqual(custom.json.range, { from: day(-4), to: day(-3) });
  assert.deepEqual(custom.json.days, { from: day(-4), to: day(-3), saved: 2 });
  // a `to` after the newest day Cloudflare data can exist is cut to it
  const future = await get(env, team.owner, `/v1/stats/cloudflare/dims?dim=device&from=${day(-2)}&to=${addDays(LATEST, 30)}`);
  assert.deepEqual(future.json.range, { from: day(-2), to: day(0) });
  assert.equal(future.json.days.saved, 2);
  const today = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=device&range=today');
  assert.equal(today.json.asked, 'today');
  assert.ok(today.json.notes.some((n) => n.id === 'today'));
  assert.deepEqual(today.json.range, { from: day(0), to: day(0) });
  const allr = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=device&range=all');
  assert.deepEqual(allr.json.days, { from: day(-5), to: day(-1), saved: 5 });
  assert.equal(allr.json.range.from, day(-5));
  const year = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=device&range=year');
  assert.equal(year.json.days.saved, 5);
  assert.equal(year.json.clamped, null);
});

test('GET /v1/stats/cloudflare/dims: roles, bad queries (each refused before any read) and no token', async () => {
  const { env, team } = await routeSetup();
  await saveDay(env, day(-1));
  assert.equal((await get(env, team.admin, '/v1/stats/cloudflare/dims?dim=page&range=week')).status, 200);
  assert.equal((await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=browser')).status, 200);
  const p = await get(env, team.pub, '/v1/stats/cloudflare/dims?dim=page&range=week');
  assert.equal(p.status, 403);
  assert.deepEqual(p.json, { error: 'stats_forbidden' });
  assert.equal((await get(env, null, '/v1/stats/cloudflare/dims?dim=page')).status, 401);
  const bad = [
    ['', 'bad_query'], ['dim=', 'bad_query'], ['dim=visitor', 'bad_query'], ['dim=PAGE', 'bad_query'], ["dim=page'%20OR%201=1", 'bad_query'],
    ['dim=page&dim=country', 'bad_query'], ['dim=page&x=1', 'bad_query'], ['dim=page&range=decade', 'bad_range'], ['dim=page&range=week&range=month', 'bad_query'],
    [`dim=page&range=week&from=${day(-3)}&to=${day(-1)}`, 'bad_query'], [`dim=page&from=${day(-3)}`, 'bad_query'], [`dim=page&to=${day(-1)}`, 'bad_query'],
    [`dim=page&from=${day(-1)}&to=${day(-3)}`, 'bad_query'], ['dim=page&from=2026-02-30&to=2026-03-02', 'bad_query'], ['dim=page&from=2026-1-1&to=2026-1-2', 'bad_query'],
    [`dim=page&from=${addDays(LATEST, -500)}&to=${LATEST}`, 'bad_query'], [`dim=page&from=${addDays(LATEST, 5)}&to=${addDays(LATEST, 9)}`, 'bad_query'],
    [`dim=page&from=${day(-3)}'--&to=${day(-1)}`, 'bad_query'],
  ];
  for (const [q, code] of bad) {
    const r = await get(env, team.owner, `/v1/stats/cloudflare/dims?${q}`);
    assert.equal(r.status, 400, q);
    assert.deepEqual(r.json, { error: code }, q);
  }
  assert.equal((await call(env, 'POST', '/v1/stats/cloudflare/dims?dim=page', { token: team.owner.token })).status, 405);
});

test('GET /v1/stats/cloudflare/dims: a request reads a bounded number of D1 rows and makes one batch; no question goes to Cloudflare', async () => {
  const { env, team, cf } = await routeSetup();
  for (let i = 1; i <= 40; i++) await saveDay(env, day(-i));
  let batches = 0;
  const db = env.DB;
  env.DB = { prepare: (sql) => db.prepare(sql), batch: (list) => { batches++; return db.batch(list); }, raw: db.raw };
  const r = await get(env, team.owner, '/v1/stats/cloudflare/dims?dim=page&range=year');
  assert.equal(r.status, 200);
  assert.equal(r.json.days.saved, 40);
  assert.ok(batches <= 2, `${batches} batches`);
  assert.equal(cf.calls.length, 0);
});

// ---------------- the dev server's fakes ----------------

test('dev: seedCwa also seeds the breakdowns (with a job row each day); cwaControls empties them with the days', async () => {
  const { seedCwa, cwaControls } = await import('../../cms-worker/dev.mjs');
  const db = new DatabaseSync(':memory:');
  for (const n of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  seedCwa(db, NOW);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT day) AS n FROM st_cwa_dim_day').get().n, 44);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM st_jobs WHERE job = 'cwa_dims' AND status = 'done'").get().n, 44);
  for (const dim of DIM_NAMES) assert.ok(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_dim_day WHERE dim = ?').get(dim).n >= 44, dim);
  // the remainder row has page loads and no visits, as the job writes it
  const other = db.prepare("SELECT visits, views FROM st_cwa_dim_day WHERE key = '(other)' AND dim = 'page' LIMIT 1").get();
  assert.equal(other.visits, null);
  assert.ok(other.views > 0);
  cwaControls(db, { CWA_SITE_TAG: SITE_TAG }, () => NOW).setData('empty');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_dim_day').get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM st_jobs WHERE job = 'cwa_dims'").get().n, 0);
});

test('dev: the live fake answers the real-time question with devices, browsers, sources and arrivals', async () => {
  const { liveStatsAe } = await import('../../cms-worker/dev.mjs');
  const post = (slug, title, date) => [`content/posts/${slug}.md`, `---\ntitle: ${title}\ndate: ${date}\nauthor: Mclean Mbaga\ncategory: educational\nexcerpt: x\n---\n\nBody.\n`];
  const files = new Map([
    ['data/search.json', JSON.stringify([
      { s: 'a-post', t: 'A post', u: '/post/educational/a-post/', e: 'x', c: 'Education', l: '', d: '2026-11-01' },
      { s: 'b-post', t: 'B post', u: '/post/educational/b-post/', e: 'x', c: 'Education', l: '', d: '2026-11-02' },
    ])],
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga' }] })],
    post('a-post', 'A post', '2026-11-01'),
    post('b-post', 'B post', '2026-11-02'),
  ]);
  const live = liveStatsAe(files);
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const env = makeEnv({
    GITHUB: new FakeGitHub({ files }), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, CLOUDFLARE: live, CF_ACCOUNT_ID: ACCOUNT,
    CF_API_TOKEN: TOKEN, STATS_DATASET: 'mayobe_hits',
  });
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const r = await get(env, owner, '/v1/stats/realtime');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.available, true);
  assert.equal(r.json.minutes.length, 30);
  assert.ok(r.json.last30.views > 0);
  assert.ok(r.json.devices.some((x) => x.device === 'phone'));
  assert.ok(r.json.browsers.some((x) => x.browser === 'Chrome'));
  assert.ok(r.json.sources.some((x) => x.host === 'www.google.com'));
  assert.equal(r.json.arrivals.length, 15);
  assert.equal(live.counts.realtime, 1, 'the dev counter counts the one window question');
});

test('GET /v1/stats/quality: the cloudflare source also reflects the breakdown job (last sync and last error)', async () => {
  const { env, team } = await routeSetup();
  const t1 = Date.now() - 3600e3;
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'done', 1, 9, ?, NULL)", day(-1), t1);
  let r = await get(env, team.owner, '/v1/stats/quality');
  assert.equal(r.status, 200);
  let cf = r.json.sources.find((s) => s.id === 'cloudflare');
  assert.equal(cf.connected, true);
  assert.equal(cf.lastSync, new Date(t1).toISOString());
  assert.equal(cf.lastError, null);
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa_dims', ?, 'failed', 0, 0, ?, ?)", day(-2), t1 + 60e3, `${MSG_DIMS_NONE} ${TOKEN}`);
  r = await get(env, team.owner, '/v1/stats/quality');
  cf = r.json.sources.find((s) => s.id === 'cloudflare');
  assert.match(cf.lastError, /Cloudflare|breakdown/i);
  assertNoSecret(JSON.stringify(r.json), 'the quality answer');
});
