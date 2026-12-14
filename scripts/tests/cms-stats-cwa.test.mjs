// CMS Worker stats, Part C Task C3: Cloudflare Web Analytics (visits, page views, Core Web Vitals p75) saved by the cron,
// and GET /v1/stats/speed. Migration 0017, the GraphQL questions (site tag and exact UTC day bounds), sampled = 1,
// vitalStatus thresholds, an idempotent day, one older day per run up to 30, forward-gap refill, a day Cloudflare will
// not answer ('lost', no zeros), plain failure sentences, the routes (shape, roles, gaps null, connected-but-empty) and
// the rule that no token or site tag reaches a response, a log line or a stored error. A fake Cloudflare only.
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
import { runCron, JOBS, failureText } from '../../cms-worker/src/stats/cron.js';
import {
  withCwaJobs, cwaSiteTag, cwaConnected, latestDay, floorDay, dayBounds, vitalStatus, storeDay, vitalsOf, pageloadsOf,
  BACKFILL_DAYS, MSG_REFUSED, MSG_NO_TAG, PAGELOAD_QUERY,
} from '../../cms-worker/src/stats/cwa.js';
import { ACCOUNT } from '../../cms-worker/test/fake-ae.mjs';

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

// ---------------- a fake Cloudflare GraphQL ----------------

function fakeCf() {
  const c = {
    calls: [], status: 200, errors: null, accounts: undefined, version: 1,
    // per day: { visits, pageviews, lcp (us), inp (us), cls } or null = no group; hooks to change an answer by day
    day: (d) => ({ visits: 40 * c.version, pageviews: 90, lcp: 2_400_000, inp: 180_000, cls: 0.05 }),
    failDay: {}, // day -> { status } | { errors }
    noVitals: false, vitalsErrors: null, dropToken: false,
  };
  c.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    const { start } = body.variables;
    c.calls.push({ url: String(url), auth: init.headers?.Authorization, query: body.query, vars: body.variables });
    const d = start.slice(0, 10);
    const f = c.failDay[d];
    if (c.status !== 200) return new Response('{"errors":[{"message":"nope"}]}', { status: c.status });
    if (f?.status) return new Response('{"errors":[{"message":"bad"}]}', { status: f.status });
    const isVitals = body.query.includes('rumWebVitalsEventsAdaptiveGroups');
    if (f?.errors && !isVitals) return Response.json({ data: null, errors: f.errors });
    if (isVitals && c.vitalsErrors) return Response.json({ data: null, errors: c.vitalsErrors });
    if (c.errors) return Response.json({ data: null, errors: c.errors });
    const accounts = c.accounts !== undefined ? c.accounts : [{}];
    if (!accounts.length) return Response.json({ data: { viewer: { accounts } } });
    const x = c.day(d);
    const acc = {};
    if (isVitals) acc.vitals = x && !c.noVitals ? [{ quantiles: { largestContentfulPaintP75: x.lcp, interactionToNextPaintP75: x.inp, cumulativeLayoutShiftP75: x.cls } }] : [];
    else acc.pages = x ? [{ count: x.pageviews, sum: { visits: x.visits } }] : [];
    return Response.json({ data: { viewer: { accounts: [acc] } } });
  };
  return c;
}

const CATEGORIES = [{ name: 'Education', slug: 'educational', labels: [] }];

function setup({ cf: cfOpt = {}, extra = {}, tag = SITE_TAG, token = TOKEN } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga' }] })],
    ['data/search.json', '[]'],
  ]);
  const cf = Object.assign(fakeCf(), cfOpt);
  const env = makeEnv({
    GITHUB: new FakeGitHub({ files }), CLOUDFLARE: cf, CF_ACCOUNT_ID: ACCOUNT, STATS_DATASET: 'mayobe_hits',
    ...(token ? { CF_API_TOKEN: token } : {}), ...(tag ? { CWA_SITE_TAG: tag } : {}), ...extra,
  });
  return { env, cf };
}

const only = (...names) => withCwaJobs(JOBS).filter((j) => names.includes(j.name));
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;
const count = async (env, table) => (await all(env, `SELECT COUNT(*) AS n FROM ${table}`))[0].n;
const jobRow = async (env, day) => (await all(env, "SELECT * FROM st_jobs WHERE job = 'cwa' AND day = ?", day))[0];
const dayRow = async (env, day) => (await all(env, 'SELECT * FROM st_cwa_day WHERE day = ?', day))[0];
const runAt = (env, now) => runCron(env, ctx, now, only('cwa'));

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

// ---------------- migration, pure helpers ----------------

test('cwa: migration 0017 applies after 0016, twice, with nullable vitals', () => {
  const db = new DatabaseSync(':memory:');
  const names = fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();
  assert.equal(names.indexOf('0017_stats_cwa.sql'), names.indexOf('0016_stats_external.sql') + 1);
  for (const n of names) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  db.exec(fs.readFileSync(new URL('0017_stats_cwa.sql', MIGRATIONS), 'utf8'));
  const info = db.prepare('PRAGMA table_info(st_cwa_day)').all();
  assert.deepEqual(info.map((c) => c.name), ['day', 'visits', 'pageviews', 'lcp_p75', 'inp_p75', 'cls_p75', 'sampled']);
  assert.deepEqual(info.filter((c) => c.pk).map((c) => c.name), ['day']);
  for (const n of ['lcp_p75', 'inp_p75', 'cls_p75']) assert.equal(info.find((c) => c.name === n).notnull, 0, n);
  db.exec("INSERT INTO st_cwa_day (day, visits, pageviews) VALUES ('2026-12-01', 1, 2)");
  const r = db.prepare('SELECT * FROM st_cwa_day').get();
  assert.equal(r.lcp_p75, null);
  assert.equal(r.sampled, 1);
});

test('vitalStatus: the thresholds, exactly at and just over each, and null in = null out', () => {
  assert.equal(vitalStatus('lcp', 2500), 'good');
  assert.equal(vitalStatus('lcp', 2501), 'needs-work');
  assert.equal(vitalStatus('lcp', 4000), 'needs-work');
  assert.equal(vitalStatus('lcp', 4001), 'poor');
  assert.equal(vitalStatus('lcp', 2400), 'good');
  assert.equal(vitalStatus('inp', 200), 'good');
  assert.equal(vitalStatus('inp', 201), 'needs-work');
  assert.equal(vitalStatus('inp', 500), 'needs-work');
  assert.equal(vitalStatus('inp', 600), 'poor');
  assert.equal(vitalStatus('cls', 0.1), 'good');
  assert.equal(vitalStatus('cls', 0.11), 'needs-work');
  assert.equal(vitalStatus('cls', 0.25), 'needs-work');
  assert.equal(vitalStatus('cls', 0.26), 'poor');
  assert.equal(vitalStatus('cls', 0), 'good');
  for (const m of ['lcp', 'inp', 'cls']) {
    assert.equal(vitalStatus(m, null), null);
    assert.equal(vitalStatus(m, undefined), null);
    assert.equal(vitalStatus(m, NaN), null);
    assert.equal(vitalStatus(m, -1), null);
  }
  assert.equal(vitalStatus('fcp', 100), null);
});

test('cwa: the site tag must be 32 hex characters; the placeholder is not connected; the days are UTC yesterday and 30 days', () => {
  assert.equal(cwaSiteTag({ CWA_SITE_TAG: SITE_TAG }), SITE_TAG);
  assert.equal(cwaSiteTag({ CWA_SITE_TAG: 'FILL-IN-web-analytics-site-tag' }), null);
  assert.equal(cwaSiteTag({}), null);
  assert.equal(cwaConnected({ CWA_SITE_TAG: SITE_TAG, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN }), true);
  assert.equal(cwaConnected({ CWA_SITE_TAG: SITE_TAG, CF_ACCOUNT_ID: ACCOUNT }), false);
  assert.equal(cwaConnected({ CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN }), false);
  assert.equal(cwaConnected({ CWA_SITE_TAG: SITE_TAG, CF_ACCOUNT_ID: 'FILL-IN-cloudflare-account-id', CF_API_TOKEN: TOKEN }), false);
  assert.equal(latestDay(NOW), TARGET);
  assert.equal(latestDay(Date.parse('2026-12-13T00:30:00Z')), '2026-12-11'); // the day just ended is given an hour first
  assert.equal(latestDay(Date.parse('2026-12-13T01:00:00Z')), '2026-12-12');
  assert.equal(floorDay(NOW), addDays(TARGET, -(BACKFILL_DAYS - 1)));
  assert.deepEqual(dayBounds('2026-12-31'), { start: '2026-12-31T00:00:00Z', end: '2027-01-01T00:00:00Z' });
});

test('vitalsOf and pageloadsOf: microseconds to ms, negative or missing = null (never 0), no group = no page loads', () => {
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { largestContentfulPaintP75: 2_345_678, interactionToNextPaintP75: 199_900, cumulativeLayoutShiftP75: 0.0512 } }] }), { lcp: 2345.7, inp: 199.9, cls: 0.0512 });
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { largestContentfulPaintP75: -1, interactionToNextPaintP75: -1, cumulativeLayoutShiftP75: -1 } }] }), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({ vitals: [] }), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({}), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { cumulativeLayoutShiftP75: 0 } }] }), { lcp: null, inp: null, cls: 0 }); // a real 0 score is kept
  assert.deepEqual(pageloadsOf({ pages: [{ count: 90, sum: { visits: 40 } }] }), { visits: 40, pageviews: 90 });
  assert.deepEqual(pageloadsOf({ pages: [] }), { visits: 0, pageviews: 0 });
});

// ---------------- the day job ----------------

test('cwa job: not connected (no site tag, no token, placeholder) = not due, no request', async () => {
  for (const o of [{ tag: null }, { token: null }, { tag: 'FILL-IN-web-analytics-site-tag' }]) {
    const { env, cf } = setup(o);
    const r = await runAt(env, NOW);
    assert.deepEqual(r.ran, []);
    assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [['cwa', 'not_due']]);
    assert.equal(cf.calls.length, 0);
    assert.equal(await count(env, 'st_jobs'), 0);
  }
});

test('cwa job: asks for yesterday (UTC) with the site tag and the exact day bounds; stores sampled = 1; within the budget', async () => {
  const { env, cf } = setup();
  const r = await runAt(env, NOW);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.ran, ['cwa']);
  assert.ok(r.subrequests <= 40);
  assert.equal(cf.calls.length, 2); // page loads, then vitals
  for (const c of cf.calls) {
    assert.ok(c.url.endsWith('/graphql'));
    assert.equal(c.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(c.vars, { accountTag: ACCOUNT, siteTag: SITE_TAG, start: '2026-12-12T00:00:00Z', end: '2026-12-13T00:00:00Z' });
    assert.match(c.query, /siteTag: \$siteTag, datetime_geq: \$start, datetime_lt: \$end/);
  }
  assert.match(cf.calls[0].query, /rumPageloadEventsAdaptiveGroups/);
  assert.match(cf.calls[1].query, /rumWebVitalsEventsAdaptiveGroups/);
  const row = { ...(await dayRow(env, TARGET)) };
  assert.deepEqual(row, { day: TARGET, visits: 40, pageviews: 90, lcp_p75: 2400, inp_p75: 180, cls_p75: 0.05, sampled: 1 });
  const job = await jobRow(env, TARGET);
  assert.equal(job.status, 'done');
  assert.equal(job.error, null);
});

test('cwa job: a day written twice gives the same rows (idempotent), never doubled', async () => {
  const { env, cf } = setup();
  await runAt(env, NOW);
  cf.version = 3;
  await storeDay({ ...env, STATS_SUBREQ: undefined }, TARGET, NOW + 1000);
  assert.equal(await count(env, 'st_cwa_day'), 1);
  assert.equal((await dayRow(env, TARGET)).visits, 120);
  await storeDay({ ...env, STATS_SUBREQ: undefined }, TARGET, NOW + 2000);
  assert.equal(await count(env, 'st_cwa_day'), 1);
  assert.equal((await all(env, "SELECT COUNT(*) AS n FROM st_jobs WHERE job = 'cwa'"))[0].n, 1);
});

test('cwa job: after the newest day, ONE older day per run, newest first, and it stops at 30 days', async () => {
  const { env, cf } = setup();
  const t = NOW;
  const days = [];
  for (let i = 0; i < BACKFILL_DAYS + 3; i++) {
    cf.calls.length = 0;
    const now = t + i * 20 * 60e3; // later runs the same UTC day
    const r = await runAt(env, now);
    if (!r.ran.length) break;
    days.push(cf.calls[0].vars.start.slice(0, 10));
  }
  assert.equal(days.length, BACKFILL_DAYS);
  assert.deepEqual(days.slice(0, 3), [TARGET, addDays(TARGET, -1), addDays(TARGET, -2)]);
  assert.equal(days[BACKFILL_DAYS - 1], floorDay(NOW));
  assert.equal(await count(env, 'st_cwa_day'), BACKFILL_DAYS);
  // a day later the new target is added, the oldest is not asked again
  const next = await runAt(env, NOW + DAY_MS);
  assert.deepEqual(next.ran, ['cwa']);
  assert.ok(await dayRow(env, addDays(TARGET, 1)));
  assert.equal(await dayRow(env, addDays(floorDay(NOW), -1)), undefined);
});

test('cwa job: a day missed in an outage is refilled before older days are backfilled', async () => {
  const { env, cf } = setup();
  for (let i = 0; i < 4; i++) await runAt(env, NOW + i * 20 * 60e3); // TARGET, -1, -2, -3
  // two days pass with the job down: the new target is TARGET+3; TARGET+1 and TARGET+2 were never fetched
  cf.calls.length = 0;
  const later = NOW + 3 * DAY_MS + 20 * 60e3;
  const asked = [];
  for (let i = 0; i < 3; i++) {
    cf.calls.length = 0;
    await runAt(env, later + i * 20 * 60e3);
    asked.push(cf.calls[0].vars.start.slice(0, 10));
  }
  assert.deepEqual(asked, [addDays(TARGET, 3), addDays(TARGET, 2), addDays(TARGET, 1)]);
});

test('cwa job: a day Cloudflare will not answer (400) is lost, not retried, never stored as zeros, and does not block older days', async () => {
  const { env, cf } = setup();
  const old = floorDay(NOW);
  cf.failDay[old] = { status: 400 };
  for (let i = 0; i < BACKFILL_DAYS + 1; i++) await runAt(env, NOW + i * 20 * 60e3);
  const j = await jobRow(env, old);
  assert.equal(j.status, 'lost');
  assert.equal(await dayRow(env, old), undefined);
  assert.equal(await count(env, 'st_cwa_day'), BACKFILL_DAYS - 1);
  const asks = cf.calls.filter((c) => c.vars.start.startsWith(old)).length;
  assert.equal(asks, 1);
  // a "too old" answer inside a 200 is lost too
  const b = setup();
  b.cf.failDay[floorDay(NOW)] = { errors: [{ message: 'query time range is older than the retention period' }] };
  for (let i = 0; i < BACKFILL_DAYS + 1; i++) await runAt(b.env, NOW + i * 20 * 60e3);
  assert.equal((await jobRow(b.env, floorDay(NOW))).status, 'lost');
});

test('cwa job: 403 and 401 are recorded failed with a plain sentence, no rows, and wait an hour; the token is never in it', async () => {
  for (const status of [403, 401]) {
    const { env, cf } = setup();
    cf.status = status;
    const con = captureConsole();
    let r;
    try {
      r = await runAt(env, NOW);
    } finally {
      con.restore();
    }
    assert.deepEqual(r.failed, [{ name: 'cwa', error: MSG_REFUSED }]);
    assert.equal(await count(env, 'st_cwa_day'), 0);
    const j = await jobRow(env, TARGET);
    assert.equal(j.status, 'failed');
    assert.equal(j.error, MSG_REFUSED);
    assertNoSecret(j.error + con.lines.join('\n'), 'failure');
    cf.status = 200;
    cf.calls.length = 0;
    assert.deepEqual((await runAt(env, NOW + 10 * 60e3)).skipped.map((s) => s.name), ['cwa']); // waits an hour
    assert.equal(cf.calls.length, 0);
    assert.deepEqual((await runAt(env, NOW + 61 * 60e3)).ran, ['cwa']);
  }
});

test('cwa job: GraphQL errors name the problem plainly: not authorised, site tag not found, no account, anything else', async () => {
  const cases = [
    [[{ message: 'does not have access to the path', extensions: { code: 'authz' } }], MSG_REFUSED],
    [[{ message: `siteTag ${SITE_TAG} not found` }], MSG_NO_TAG],
    [[{ message: 'something odd about timeouts' }], 'Cloudflare could not answer the Web Analytics question'],
  ];
  for (const [errors, want] of cases) {
    const { env, cf } = setup();
    cf.errors = errors;
    const con = captureConsole();
    let r;
    try {
      r = await runAt(env, NOW);
    } finally {
      con.restore();
    }
    assert.deepEqual(r.failed, [{ name: 'cwa', error: want }]);
    assertNoSecret((await jobRow(env, TARGET)).error + con.lines.join('\n'), 'error');
    assert.equal(await count(env, 'st_cwa_day'), 0);
  }
  const { env, cf } = setup();
  cf.accounts = []; // a token with no access to the account gets no account back
  assert.deepEqual((await runAt(env, NOW)).failed, [{ name: 'cwa', error: MSG_REFUSED }]);
  // the 400 on the NEWEST day with the site tag named
  const b = setup();
  b.cf.fetch = async () => new Response(`{"errors":[{"message":"unknown siteTag ${SITE_TAG}"}]}`, { status: 400 });
  const rb = await runAt(b.env, NOW);
  assert.equal(rb.failed[0].error, MSG_NO_TAG);
});

test('cwa job: a vitals question that fails on its own leaves the vitals NULL and says so; the visits are kept', async () => {
  const { env, cf } = setup();
  cf.vitalsErrors = [{ message: 'unknown field "interactionToNextPaintP75"' }];
  const r = await runAt(env, NOW);
  assert.deepEqual(r.failed, []);
  const row = { ...(await dayRow(env, TARGET)) };
  assert.deepEqual(row, { day: TARGET, visits: 40, pageviews: 90, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1 });
  const j = await jobRow(env, TARGET);
  assert.equal(j.status, 'done');
  assert.equal(j.error, 'Page speed numbers were not available for this day');
  // but a refusal on the vitals question is not hidden
  const b = setup();
  b.cf.vitalsErrors = [{ message: 'not authorized', extensions: { code: 'authz' } }];
  assert.equal((await runAt(b.env, NOW)).failed[0].error, MSG_REFUSED);
  assert.equal(await count(b.env, 'st_cwa_day'), 0); // nothing half written
});

test('cwa job: a day with no vitals data stores NULL (never 0); no page loads at all stores 0 visits and NULL vitals', async () => {
  const { env, cf } = setup();
  cf.day = (d) => ({ visits: 5, pageviews: 7, lcp: -1, inp: -1, cls: -1 });
  await runAt(env, NOW);
  assert.deepEqual({ ...(await dayRow(env, TARGET)) }, { day: TARGET, visits: 5, pageviews: 7, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1 });
  const b = setup();
  b.cf.day = () => null;
  await runAt(b.env, NOW);
  assert.deepEqual({ ...(await dayRow(b.env, TARGET)) }, { day: TARGET, visits: 0, pageviews: 0, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1 });
});

test('cwa job: an older day that keeps failing is given up after 6 tries and stops pausing the job', async () => {
  const { env, cf } = setup();
  await runAt(env, NOW);
  const old = addDays(TARGET, -1);
  cf.failDay[old] = { status: 500 };
  let t = NOW + 20 * 60e3;
  for (let i = 0; i < 6; i++) {
    await runAt(env, t);
    t += 61 * 60e3;
  }
  assert.equal((await jobRow(env, old)).status, 'gave_up');
  cf.calls.length = 0;
  const r = await runAt(env, t);
  assert.deepEqual(r.ran, ['cwa']);
  assert.equal(cf.calls[0].vars.start.slice(0, 10), addDays(TARGET, -2));
});

// ---------------- routes ----------------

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
const ins = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const cwaDone = async (env, d, v = {}) => {
  await ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at) VALUES ('cwa', ?, 'done', 1, 1, ?)", d, Date.now());
  await ins(env, 'INSERT OR REPLACE INTO st_cwa_day (day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled) VALUES (?, ?, ?, ?, ?, ?, 1)',
    d, v.visits ?? 10, v.pageviews ?? 20, v.lcp ?? null, v.inp ?? null, v.cls ?? null);
};

async function routeSetup(opts) {
  const s = setup(opts);
  s.team = {
    owner: await ready(s.env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
    admin: await ready(s.env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(s.env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
  return s;
}

test('GET /v1/stats/speed: shape, daily values, latest and median with status words, gaps are null never 0', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(-3), { visits: 10, pageviews: 30, lcp: 2000, inp: 150, cls: 0.02 });
  await cwaDone(env, day(-2), { visits: 20, pageviews: 40, lcp: 4500, inp: 250, cls: 0.3 });
  // day(-1) never fetched: a gap
  await cwaDone(env, day(0), { visits: 5, pageviews: 6, lcp: 3000, inp: null, cls: 0.1 });
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const j = r.json;
  assert.equal(j.source, 'cloudflare-web-analytics');
  assert.equal(j.connected, true);
  assert.equal(j.tz, 'UTC');
  assert.equal(j.sampled, true);
  assert.deepEqual(j.range, { from: day(-3), to: day(0) });
  assert.equal(j.since, day(-3));
  assert.deepEqual(j.gaps, [day(-1)]);
  assert.deepEqual(j.states, [{ day: day(-1), state: 'pending' }]);
  assert.equal(j.clamped, null);
  assert.deepEqual(j.days.map((d) => d.day), [day(-3), day(-2), day(-1), day(0)]);
  assert.deepEqual(j.days[2], { day: day(-1), visits: null, pageviews: null, sampled: null, lcp: null, inp: null, cls: null }); // a gap is never 0
  assert.deepEqual(j.days[3], { day: day(0), visits: 5, pageviews: 6, sampled: true, lcp: 3000, inp: null, cls: 0.1 }); // NULL stays null
  assert.deepEqual(j.totals, { visits: 35, pageviews: 76 });
  assert.deepEqual(j.latest.lcp, { value: 3000, status: 'needs-work', day: day(0) });
  assert.deepEqual(j.latest.inp, { value: 250, status: 'needs-work', day: day(-2) }); // the newest day that HAS an inp
  assert.deepEqual(j.latest.cls, { value: 0.1, status: 'good', day: day(0) });
  assert.deepEqual(j.median.lcp, { value: 3000, status: 'needs-work', days: 3 });
  assert.deepEqual(j.median.inp, { value: 200, status: 'good', days: 2 }); // (150 + 250) / 2
  assert.match(j.note, /75th percentile of one day/);
  assert.equal(j.vitalsNote, null);
});

test('GET /v1/stats/speed: roles, bad query, no token', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(0), { lcp: 2000 });
  assert.equal((await get(env, team.admin, '/v1/stats/speed?range=month')).status, 200);
  assert.equal((await get(env, team.owner, '/v1/stats/speed')).status, 200);
  for (const bad of ['range=decade', 'x=1', 'range=week&range=month']) assert.equal((await get(env, team.owner, `/v1/stats/speed?${bad}`)).status, 400, bad);
  const p = await get(env, team.pub, '/v1/stats/speed?range=week');
  assert.equal(p.status, 403);
  assert.equal(p.json.error, 'stats_forbidden');
  assert.equal((await get(env, null, '/v1/stats/speed')).status, 401);
});

test('GET /v1/stats/speed: not connected is said plainly, with nothing invented and no request made', async () => {
  for (const o of [{ tag: null }, { token: null }, { tag: 'FILL-IN-web-analytics-site-tag' }]) {
    const { env, team, cf } = await routeSetup(o);
    const r = await get(env, team.owner, '/v1/stats/speed?range=week');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { source: 'cloudflare-web-analytics', connected: false, tz: 'UTC' });
    assert.equal(cf.calls.length, 0);
  }
});

test('GET /v1/stats/speed: connected but nothing saved yet is an empty answer with no numbers', async () => {
  const { env, team } = await routeSetup();
  const r = await get(env, team.owner, '/v1/stats/speed?range=month');
  assert.equal(r.status, 200);
  assert.equal(r.json.connected, true);
  assert.equal(r.json.since, null);
  assert.deepEqual(r.json.days, []);
  assert.deepEqual(r.json.gaps, []);
  assert.equal(r.json.totals, null);
  assert.deepEqual(r.json.latest, { lcp: null, inp: null, cls: null });
  assert.deepEqual(r.json.median, { lcp: null, inp: null, cls: null });
});

test('GET /v1/stats/speed: ranges choose their days; "all" starts at the first saved day; the rows guard never reads more than a row a day', async () => {
  const { env, team } = await routeSetup();
  for (let i = 0; i < 40; i++) await cwaDone(env, day(-i), { visits: 1, lcp: 1000 + i });
  const w = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(w.json.days.length, 7);
  assert.deepEqual(w.json.range, { from: day(-6), to: day(0) });
  const t = await get(env, team.owner, '/v1/stats/speed?range=today');
  assert.equal(t.json.days.length, 1);
  const a = await get(env, team.owner, '/v1/stats/speed?range=all');
  assert.equal(a.json.days.length, 40);
  assert.equal(a.json.range.from, day(-39));
  assert.equal(a.json.clamped, null);
  assert.deepEqual(a.json.gaps, []);
  assert.equal(a.json.totals.visits, 40);
  // a range that starts before the first saved day is not full of gaps
  const m = await get(env, team.owner, '/v1/stats/speed?range=year');
  assert.deepEqual(m.json.gaps, []);
  assert.equal(m.json.range.from, day(-39));
});

test('GET /v1/stats/speed: a day failed or lost is a gap with its state; the vitals note of a day is passed on', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(-2), { lcp: 2000 });
  await cwaDone(env, day(0), { lcp: 2000 });
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'failed', 1, 0, ?, 'x')", day(-1), Date.now());
  await ins(env, "UPDATE st_jobs SET error = 'Page speed numbers were not available for this day' WHERE job = 'cwa' AND day = ?", day(0));
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.deepEqual(r.json.gaps, [day(-1)]);
  assert.deepEqual(r.json.states, [{ day: day(-1), state: 'failed' }]);
  assert.equal(r.json.vitalsNote, 'Page speed numbers were not available for this day');
});

test('the quality route names Cloudflare as connected only when it is, with its last sync', async () => {
  const on = await routeSetup();
  await cwaDone(on.env, day(0), {});
  const a = await get(on.env, on.team.owner, '/v1/stats/quality?range=week');
  const s = a.json.sources.find((x) => x.id === 'cloudflare');
  assert.equal(s.connected, true);
  assert.ok(s.lastSync);
  const off = await routeSetup({ tag: null });
  const b = await get(off.env, off.team.owner, '/v1/stats/quality?range=week');
  assert.equal(b.json.sources.find((x) => x.id === 'cloudflare').connected, false);
});

// ---------------- secrets ----------------

test('no token or site tag reaches a response, a log line or a stored error (success and every failure)', async () => {
  const con = captureConsole();
  const seen = [];
  try {
    const { env, team, cf } = await routeSetup();
    await runAt(env, NOW);
    const modes = [{ status: 403 }, { status: 400 }, { status: 500 }, { errors: [{ message: `bad ${TOKEN} ${SITE_TAG}` }] }];
    for (let i = 0; i < modes.length; i++) {
      cf.status = modes[i].status ?? 200;
      cf.errors = modes[i].errors ?? null;
      await runAt(env, NOW + DAY_MS * (2 + 3 * i)); // a new newest day: the cron records the failure
      await runAt(env, NOW + 2 * 3600e3 * (i + 1)); // the newest day is done: an older day fails (its own log line)
      cf.status = 200;
      cf.errors = null;
    }
    const q = await get(env, team.owner, '/v1/stats/quality?range=month');
    seen.push(JSON.stringify(q.json));
    for (const range of ['week', 'month', 'all']) seen.push(JSON.stringify((await get(env, team.owner, `/v1/stats/speed?range=${range}`)).json));
    seen.push(JSON.stringify(await all(env, 'SELECT * FROM st_jobs')));
    assert.equal(failureText(new Error(`x ${SITE_TAG} y`), { CWA_SITE_TAG: SITE_TAG }).includes(SITE_TAG), false);
  } finally {
    con.restore();
  }
  assertNoSecret(seen.join('\n'), 'a response or the database');
  assertNoSecret(con.lines.join('\n'), 'a log line');
});

test('the query text is one fixed document with variables only (the site tag is never pasted into it)', () => {
  assert.ok(!PAGELOAD_QUERY.includes(SITE_TAG));
  assert.match(PAGELOAD_QUERY, /\$siteTag: string!/);
});

// ---------------- the dev server's seed and control ----------------

test('dev: seedCwa makes UTC days with one gap and one day without speed; cwaControls empties, seeds and disconnects', async () => {
  const { seedCwa, devControl, cwaControls } = await import('../../cms-worker/dev.mjs');
  const db = new DatabaseSync(':memory:');
  for (const n of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  seedCwa(db, NOW);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_day').get().n, 44); // 45 days, one gap
  assert.equal(db.prepare('SELECT MAX(day) AS d FROM st_cwa_day').get().d, TARGET);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_day WHERE lcp_p75 IS NULL').get().n, 1);
  const env = { CWA_SITE_TAG: SITE_TAG };
  const cwa = cwaControls(db, env, () => NOW);
  assert.equal((await devControl(null, 'POST', '/__dev/cwa', { connected: false }, null, null, null, null, null, cwa)).json.connected, false);
  assert.equal(cwaConnected({ ...env, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN }), false);
  await devControl(null, 'POST', '/__dev/cwa', { connected: true, data: 'empty' }, null, null, null, null, null, cwa);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_day').get().n, 0);
  assert.equal(env.CWA_SITE_TAG, SITE_TAG);
  await devControl(null, 'POST', '/__dev/cwa', { data: 'full' }, null, null, null, null, null, cwa);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_day').get().n, 44);
  assert.equal((await devControl(null, 'POST', '/__dev/cwa', { data: 'bogus' }, null, null, null, null, null, cwa)).status, 400);
});
