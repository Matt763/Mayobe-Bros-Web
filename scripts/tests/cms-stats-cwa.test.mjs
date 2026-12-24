// CMS Worker stats, Part C Task C3: Cloudflare Web Analytics (visits, page views, Core Web Vitals p75) saved by the cron,
// and GET /v1/stats/speed. Migration 0017, the GraphQL questions (site tag and exact UTC day bounds), sampled = 1,
// vitalStatus thresholds, an idempotent day, one older day per run up to 60, forward-gap refill, a day Cloudflare will
// not answer ('lost', no zeros), an empty day between busy days is a gap in Cloudflare's data (NULL, never 0), plain
// failure sentences, the routes (shape, roles, gaps null, connected-but-empty) and the rule that no token or site tag
// reaches a response, a log line or a stored error. A fake Cloudflare only.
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
import * as CWA from '../../cms-worker/src/stats/cwa.js'; // new exports are read as CWA.X so a missing one fails an assertion, not the import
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
    interval: 10, // avg sampleInterval of the page-load group; null = the field is left out of the answer
    failDay: {}, // day -> { status } | { errors }
    failNth: null, // { n, status } | { n, throw }: the n-th request (1 = first) of the run fails that way
    noVitals: false, vitalsErrors: null, dropToken: false,
  };
  c.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    const { start, end } = body.variables;
    c.calls.push({ url: String(url), auth: init.headers?.Authorization, query: body.query, vars: body.variables });
    const d = start.slice(0, 10);
    const isVitals = body.query.includes('rumWebVitalsEventsAdaptiveGroups');
    if (c.failNth && c.calls.length === c.failNth.n) {
      if (c.failNth.throw) throw new TypeError('network down');
      return new Response('{"errors":[{"message":"unavailable"}]}', { status: c.failNth.status });
    }
    const f = c.failDay[d];
    if (c.status !== 200) return new Response('{"errors":[{"message":"nope"}]}', { status: c.status });
    if (f?.status) return new Response('{"errors":[{"message":"bad"}]}', { status: f.status });
    if (f?.errors && !isVitals) return Response.json({ data: null, errors: f.errors });
    if (isVitals && c.vitalsErrors) return Response.json({ data: null, errors: c.vitalsErrors });
    if (c.errors) return Response.json({ data: null, errors: c.errors });
    const accounts = c.accounts !== undefined ? c.accounts : [{}];
    if (!accounts.length) return Response.json({ data: { viewer: { accounts } } });
    const acc = {};
    if (isVitals) {
      const x = c.day(d);
      acc.vitals = x && !c.noVitals ? [{ quantiles: { largestContentfulPaintP75: x.lcp, interactionToNextPaintP75: x.inp, cumulativeLayoutShiftP75: x.cls } }] : [];
    } else {
      // a question over several days (the probe) holds events when any of its days has some
      const span = Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS);
      let x = null;
      for (let i = 0; i < span && !x; i++) x = c.day(addDays(d, i));
      acc.pages = x ? [{ count: x.pageviews, sum: { visits: x.visits }, ...(c.interval === null ? {} : { avg: { sampleInterval: c.interval } }) }] : [];
    }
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
  assert.deepEqual(info.map((c) => c.name), ['day', 'visits', 'pageviews', 'lcp_p75', 'inp_p75', 'cls_p75', 'sampled', 'sample_interval']);
  assert.deepEqual(info.filter((c) => c.pk).map((c) => c.name), ['day']);
  for (const n of ['visits', 'pageviews', 'lcp_p75', 'inp_p75', 'cls_p75', 'sample_interval']) assert.equal(info.find((c) => c.name === n).notnull, 0, n);
  db.exec("INSERT INTO st_cwa_day (day) VALUES ('2026-12-01')");
  const r = db.prepare('SELECT * FROM st_cwa_day').get();
  assert.equal(r.lcp_p75, null);
  assert.equal(r.visits, null); // no events recorded is not 0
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
  assert.equal(latestDay(Date.parse('2026-12-13T02:59:00Z')), '2026-12-11'); // the day just ended is given 3 hours for late beacons
  assert.equal(latestDay(Date.parse('2026-12-13T03:00:00Z')), '2026-12-12');
  assert.equal(floorDay(NOW), addDays(TARGET, -(BACKFILL_DAYS - 1)));
  assert.deepEqual(dayBounds('2026-12-31'), { start: '2026-12-31T00:00:00Z', end: '2027-01-01T00:00:00Z' });
});

test('vitalsOf and pageloadsOf: microseconds to ms, negative or missing = null (never 0), no group = no page loads', () => {
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { largestContentfulPaintP75: 2_345_678, interactionToNextPaintP75: 199_900, cumulativeLayoutShiftP75: 0.0512 } }] }), { lcp: 2345.7, inp: 199.9, cls: 0.0512 });
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { largestContentfulPaintP75: -1, interactionToNextPaintP75: -1, cumulativeLayoutShiftP75: -1 } }] }), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({ vitals: [] }), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({}), { lcp: null, inp: null, cls: null });
  assert.deepEqual(vitalsOf({ vitals: [{ quantiles: { cumulativeLayoutShiftP75: 0 } }] }), { lcp: null, inp: null, cls: 0 }); // a real 0 score is kept
  assert.deepEqual(pageloadsOf({ pages: [{ count: 90, sum: { visits: 40 }, avg: { sampleInterval: 10 } }] }), { visits: 40, pageviews: 90, empty: false, interval: 10 });
  assert.deepEqual(pageloadsOf({ pages: [{ count: 90, sum: { visits: 40 } }] }).interval, null);
  assert.deepEqual(pageloadsOf({ pages: [] }), { visits: 0, pageviews: 0, empty: true, interval: null });
  assert.equal(pageloadsOf({ pages: [{ count: 0, sum: { visits: 0 } }] }).empty, true);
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

test('cwa job: the declared cost is the real number of calls of a normal run (4 plus the lease)', async () => {
  const { env } = setup();
  const r = await runAt(env, NOW);
  assert.equal(r.subrequests, CWA.CWA_COST + 2); // the lease is taken and given back
  assert.equal(CWA.CWA_COST, 4);
  assert.equal(JOBS.find((j) => j.name === 'cwa').cost, CWA.CWA_COST); // cron.js repeats the number
  assert.equal(only('cwa')[0].cost, CWA.CWA_COST);
});

test('cwa job: sampled follows the sample interval: above 1 is sampled, 1 is not, a missing field is assumed sampled', async () => {
  for (const [interval, sampled, stored] of [[10, 1, 10], [1, 0, 1], [null, 1, null]]) {
    const { env, cf } = setup();
    cf.interval = interval;
    await runAt(env, NOW);
    const r = await dayRow(env, TARGET);
    assert.equal(r.sampled, sampled, `interval ${interval}`);
    assert.equal(r.sample_interval, stored, `interval ${interval}`);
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
    assert.match(c.query, /siteTag: \$siteTag, bot: 0, datetime_geq: \$start, datetime_lt: \$end/);
  }
  assert.match(cf.calls[0].query, /rumPageloadEventsAdaptiveGroups/);
  assert.match(cf.calls[0].query, /avg \{ sampleInterval \}/);
  for (const c of cf.calls) assert.match(c.query, /bot: 0/); // real visitors only (the dashboard's own bot setting is unverified)
  assert.match(cf.calls[1].query, /rumWebVitalsEventsAdaptiveGroups/);
  const row = { ...(await dayRow(env, TARGET)) };
  assert.deepEqual(row, { day: TARGET, visits: 40, pageviews: 90, lcp_p75: 2400, inp_p75: 180, cls_p75: 0.05, sampled: 1, sample_interval: 10 });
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

test('cwa job: after the newest day, ONE older day per run, newest first, and it stops at 60 days', async () => {
  const { env, cf } = setup();
  const t = NOW;
  const days = [];
  for (let i = 0; i < BACKFILL_DAYS + 3; i++) {
    cf.calls.length = 0;
    const now = t + i * 15 * 60e3; // later runs the same UTC day (the cron's own cadence: 60 runs take 15 hours)
    const r = await runAt(env, now);
    if (!r.ran.length) break;
    days.push(cf.calls[0].vars.start.slice(0, 10));
  }
  assert.equal(days.length, 60);
  assert.equal(CWA.BACKFILL_DAYS, 60);
  assert.equal(floorDay(NOW), '2026-10-14');
  assert.deepEqual(days.slice(0, 3), [TARGET, addDays(TARGET, -1), addDays(TARGET, -2)]);
  assert.equal(days[BACKFILL_DAYS - 1], floorDay(NOW));
  assert.equal(await count(env, 'st_cwa_day'), 60);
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

test('cwa job: a vitals question the dataset refuses or does not know leaves the vitals NULL and says so; the visits are kept', async () => {
  for (const errors of [[{ message: 'unknown field "interactionToNextPaintP75"' }], [{ message: 'not authorized', extensions: { code: 'authz' } }]]) {
    const { env, cf } = setup();
    cf.vitalsErrors = errors;
    const r = await runAt(env, NOW);
    assert.deepEqual(r.failed, []);
    const row = { ...(await dayRow(env, TARGET)) };
    assert.deepEqual(row, { day: TARGET, visits: 40, pageviews: 90, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1, sample_interval: 10 });
    const j = await jobRow(env, TARGET);
    assert.equal(j.status, 'done');
    assert.equal(j.error, 'Page speed numbers were not available for this day');
  }
});

test('cwa job: a vitals question that fails for a moment (503, 429, network) is not stored: nothing is written and the day is retried', async () => {
  for (const failNth of [{ n: 2, status: 503 }, { n: 2, status: 429 }, { n: 2, throw: true }, { n: 2, status: 401 }]) {
    const { env, cf } = setup();
    cf.failNth = failNth;
    const r = await runAt(env, NOW);
    assert.equal(r.failed.length, 1, JSON.stringify(failNth));
    assert.equal(await count(env, 'st_cwa_day'), 0, 'nothing half written');
    const j = await jobRow(env, TARGET);
    assert.equal(j.status, 'failed');
    assert.equal(j.tries, 0, 'a failure that is not about the day does not count');
    cf.failNth = null;
    assert.deepEqual((await runAt(env, NOW + 61 * 60e3)).ran, ['cwa']);
    const row = await dayRow(env, TARGET);
    assert.equal(row.lcp_p75, 2400, 'the retry stored the speed numbers');
  }
});

test('cwa job: a day whose vitals are all "no data" stores NULL vitals (never 0), the visits are kept', async () => {
  const { env, cf } = setup();
  cf.day = (d) => ({ visits: 5, pageviews: 7, lcp: -1, inp: -1, cls: -1 });
  await runAt(env, NOW);
  assert.deepEqual({ ...(await dayRow(env, TARGET)) }, { day: TARGET, visits: 5, pageviews: 7, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1, sample_interval: 10 });
});

test('cwa job: an empty day for a tag that has never shown an event is a wrong or empty tag: failed, nothing written, the plain sentence', async () => {
  const { env, cf } = setup();
  cf.day = () => null; // not one event on any day
  const r = await runAt(env, NOW);
  assert.deepEqual(r.failed, [{ name: 'cwa', error: CWA.MSG_NO_TAG }]);
  assert.equal(CWA.MSG_NO_TAG, 'The Web Analytics site tag was not found or has no data yet');
  assert.equal(await count(env, 'st_cwa_day'), 0);
  const j = await jobRow(env, TARGET);
  assert.equal(j.status, 'failed');
  assert.equal(j.tries, 0);
  assert.equal(cf.calls.length, 2); // the day, then ONE wider probe (7 days); the vitals question is not asked
  assert.deepEqual([cf.calls[1].vars.start, cf.calls[1].vars.end], ['2026-12-06T00:00:00Z', '2026-12-13T00:00:00Z']);
  assert.ok(!JSON.stringify(j).includes(SITE_TAG));
});

test('cwa job: an empty day where the probe finds events in the week is a real 0; the vitals are NULL', async () => {
  const { env, cf } = setup();
  cf.day = (d) => (d === '2026-12-10' ? { visits: 3, pageviews: 4, lcp: 2_000_000, inp: 100_000, cls: 0.01 } : null);
  const r = await runAt(env, NOW);
  assert.deepEqual(r.failed, []);
  assert.deepEqual({ ...(await dayRow(env, TARGET)) }, { day: TARGET, visits: 0, pageviews: 0, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1, sample_interval: null });
  assert.equal((await jobRow(env, TARGET)).status, 'done');
});

test('cwa job: an empty day after a day with events was saved needs no probe: the tag is proven, 0 is real', async () => {
  const { env, cf } = setup();
  await runAt(env, NOW); // TARGET, with events
  cf.day = () => null;
  cf.calls.length = 0;
  const r = await runAt(env, NOW + 20 * 60e3); // the day before
  assert.deepEqual(r.failed, []);
  assert.equal(cf.calls.length, 1); // no probe, no vitals question
  assert.equal((await dayRow(env, addDays(TARGET, -1))).visits, 0);
});

test('cwa job: an empty day when the budget is too short for the check is saved as NULL (no events recorded), not 0', async () => {
  const { env, cf } = setup();
  cf.day = () => null;
  const tight = { ...env, STATS_SUBREQ: { left: () => 2, spend() {} } };
  await storeDay(tight, TARGET, NOW);
  const r = await dayRow(env, TARGET);
  assert.equal(r.visits, null);
  assert.equal(r.pageviews, null);
  assert.equal((await jobRow(env, TARGET)).error, CWA.MSG_NO_EVENTS);
});

// ---------------- an empty day between busy days is a gap in Cloudflare's data ----------------

// A fake Cloudflare with a fixed visits-per-day table: a day not in the table answers with NOTHING (an empty list).
const withVisits = (cf, table) => {
  cf.day = (d) => (table[d] === undefined ? null : { visits: table[d], pageviews: table[d] * 2, lcp: 2_400_000, inp: 180_000, cls: 0.05 });
};
const noBudget = (env) => ({ ...env, STATS_SUBREQ: undefined }); // storeDay straight, in any order, with no run budget
const plain = async (env, d) => ({ ...(await dayRow(env, d)) });
const NULL_DAY = (d) => ({ day: d, visits: null, pageviews: null, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1, sample_interval: null });
const REAL_ZERO = (d) => ({ day: d, visits: 0, pageviews: 0, lcp_p75: null, inp_p75: null, cls_p75: null, sampled: 1, sample_interval: null });

test('cwa gap: 490 / empty / 554 replayed in the cron\'s order (newest first) saves the empty day as NULL, never 0', async () => {
  const { env, cf } = setup();
  const [a, b, c] = [addDays(TARGET, -2), addDays(TARGET, -1), TARGET]; // 490, empty, 554
  withVisits(cf, { [a]: 490, [c]: 554 });
  const r1 = await runAt(env, NOW); // the newest day: 554
  const r2 = await runAt(env, NOW + 15 * 60e3); // the empty day: the day AFTER it is saved with 554
  cf.calls.length = 0;
  const r3 = await runAt(env, NOW + 30 * 60e3); // the oldest: 490
  assert.deepEqual([r1.failed, r2.failed, r3.failed], [[], [], []]);
  assert.deepEqual(await plain(env, b), NULL_DAY(b));
  assert.equal((await dayRow(env, a)).visits, 490);
  assert.equal((await dayRow(env, c)).visits, 554);
  const j = await jobRow(env, b);
  assert.equal(j.status, 'done');
  assert.equal(j.error, CWA.MSG_NO_EVENTS);
  // the empty day cost the plan read, ONE Cloudflare question, ONE D1 read of its neighbours and the batch: the normal 4
  assert.equal(r2.subrequests, CWA.CWA_COST + 2);
});

test('cwa gap: the other direction: the day BEFORE it is saved with 490 and the day after is not yet saved: NULL, no probe, no vitals question', async () => {
  const { env, cf } = setup();
  const [a, b] = [addDays(TARGET, -2), addDays(TARGET, -1)];
  withVisits(cf, { [a]: 490 });
  await storeDay(noBudget(env), a, NOW);
  cf.calls.length = 0;
  await storeDay(noBudget(env), b, NOW);
  assert.equal(cf.calls.length, 1, 'the day itself only: no probe of the week, no vitals');
  assert.deepEqual(await plain(env, b), NULL_DAY(b));
  assert.equal((await jobRow(env, b)).error, CWA.MSG_NO_EVENTS);
});

test('cwa gap: 20 / empty is a real 0 (a quiet period: the neighbour is below 50); 49 is a 0 and 50 is the line', async () => {
  for (const [side, visits, want] of [['before', 20, 'zero'], ['after', 20, 'zero'], ['before', 49, 'zero'], ['after', 49, 'zero'], ['before', 50, 'null'], ['after', 50, 'null']]) {
    const { env, cf } = setup();
    const empty = addDays(TARGET, -1);
    const busy = side === 'before' ? addDays(empty, -1) : addDays(empty, 1);
    withVisits(cf, { [busy]: visits });
    await storeDay(noBudget(env), busy, NOW);
    cf.calls.length = 0;
    await storeDay(noBudget(env), empty, NOW);
    assert.deepEqual(await plain(env, empty), want === 'zero' ? REAL_ZERO(empty) : NULL_DAY(empty), `${side} ${visits}`);
    assert.equal(cf.calls.length, 1, 'a saved day with visits proves the tag: no probe');
  }
});

test('cwa gap: an empty day with NO saved neighbour is as before: proven by any saved day with visits it is a real 0, with none it asks the week', async () => {
  // proven by a day far away (a week and more): no probe
  const a = setup();
  const empty = addDays(TARGET, -1);
  const far = addDays(empty, -10);
  withVisits(a.cf, { [far]: 500 });
  await storeDay(noBudget(a.env), far, NOW);
  a.cf.calls.length = 0;
  await storeDay(noBudget(a.env), empty, NOW);
  assert.deepEqual(await plain(a.env, empty), REAL_ZERO(empty));
  assert.equal(a.cf.calls.length, 1);
  // nothing saved, the week before the day holds events: the probe proves the tag, a real 0 (the existing rule)
  const b = setup();
  withVisits(b.cf, { [addDays(empty, -3)]: 500 });
  await storeDay(noBudget(b.env), empty, NOW);
  assert.deepEqual(await plain(b.env, empty), REAL_ZERO(empty));
  assert.equal(b.cf.calls.length, 2);
  // a neighbour 3 days away (not adjacent) with 500 visits says nothing about this day: it is a real 0
  const c = setup();
  const near = addDays(empty, -2);
  withVisits(c.cf, { [near]: 500 });
  await storeDay(noBudget(c.env), near, NOW);
  await storeDay(noBudget(c.env), empty, NOW);
  assert.deepEqual(await plain(c.env, empty), REAL_ZERO(empty));
});

test('cwa gap: a saved neighbour that is itself a gap is looked through (up to 3 days), a real 0 in between ends the look', async () => {
  const { env, cf } = setup();
  const d = (n) => addDays(TARGET, n);
  withVisits(cf, { [d(0)]: 554, [d(-3)]: 490 }); // d(-1) and d(-2) are empty between them
  for (const day of [d(0), d(-1), d(-2), d(-3)]) await storeDay(noBudget(env), day, NOW); // newest first, like the cron
  assert.deepEqual(await plain(env, d(-1)), NULL_DAY(d(-1)));
  assert.deepEqual(await plain(env, d(-2)), NULL_DAY(d(-2))); // its next day is a gap too: looked through to 554, and 490 is next to it
  assert.equal((await dayRow(env, d(-3))).visits, 490);
  // a real 0 saved next to the empty day stops the look: it is a quiet stretch, not a gap
  const q = setup();
  const e = addDays(TARGET, -4);
  withVisits(q.cf, { [addDays(e, 2)]: 554 });
  await ins(q.env, 'INSERT INTO st_cwa_day (day, visits, pageviews, sampled) VALUES (?, 0, 0, 1)', addDays(e, 1)); // a real quiet day
  await ins(q.env, 'INSERT INTO st_cwa_day (day, visits, pageviews, sampled) VALUES (?, 554, 1108, 1)', addDays(e, 2));
  await storeDay(noBudget(q.env), e, NOW);
  assert.equal((await dayRow(q.env, e)).visits, 0);
});

test('gapNextTo: both sides, the 50 line, unsaved days, NULL neighbours looked through up to the reach', () => {
  const row = (day, visits) => ({ day, visits });
  const D = '2026-12-10';
  assert.equal(CWA.gapNextTo([], D), false);
  assert.equal(CWA.gapNextTo([row('2026-12-09', 490)], D), true); // before
  assert.equal(CWA.gapNextTo([row('2026-12-11', 554)], D), true); // after
  assert.equal(CWA.gapNextTo([row('2026-12-09', 49), row('2026-12-11', 20)], D), false);
  assert.equal(CWA.gapNextTo([row('2026-12-09', 50)], D), true);
  assert.equal(CWA.gapNextTo([row('2026-12-08', 490)], D), false, 'two days away with the day between not saved: nothing known');
  assert.equal(CWA.gapNextTo([row('2026-12-09', null), row('2026-12-08', 490)], D), true, 'a NULL neighbour is looked through');
  assert.equal(CWA.gapNextTo([row('2026-12-09', null), row('2026-12-08', 0), row('2026-12-07', 490)], D), false, 'a real 0 ends the look');
  assert.equal(CWA.gapNextTo([row('2026-12-11', null), row('2026-12-12', null), row('2026-12-13', 554)], D), true, 'reach 3 days');
  assert.equal(CWA.gapNextTo([row('2026-12-11', null), row('2026-12-12', null), row('2026-12-13', null), row('2026-12-14', 554)], D), false, 'beyond the reach');
  assert.equal(CWA.GAP_NEIGHBOUR_VISITS, 50);
  assert.equal(CWA.GAP_REACH, 3);
});

test('cwa gap: a gap day is stored like the other NULL days: not in the totals, not a gap of the route, named by the no-events note', async () => {
  const { env, cf, team } = await routeSetup();
  const d = (n) => addDays(latestDay(Date.now()), n);
  withVisits(cf, { [d(0)]: 554, [d(-2)]: 490 });
  for (const n of [0, -1, -2]) await storeDay(noBudget(env), d(n), Date.now() + 1000 * -n);
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  const row = r.json.days.find((x) => x.day === d(-1));
  assert.deepEqual([row.visits, row.pageviews, row.sampled], [null, null, true]);
  assert.deepEqual(r.json.gaps, []);
  assert.deepEqual(r.json.totals, { visits: 554 + 490, pageviews: 2 * (554 + 490) });
  const n = r.json.notes.find((x) => x.id === 'no-events');
  assert.match(n.text, /not counted as 0/);
});

test('cwa gap: the one-off repair of the four old false zeros only touches a 0 that has a neighbour with 50 or more visits', () => {
  const db = new DatabaseSync(':memory:');
  for (const n of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  const day = db.prepare('INSERT INTO st_cwa_day (day, visits, pageviews, sampled) VALUES (?, ?, ?, 1)');
  const job = db.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'done', 1, 1, 1, NULL)");
  const rows = [
    ['2026-11-14', 0, 0], ['2026-11-15', 0, 0], ['2026-11-16', 20, 40], // 0 next to a 20: a quiet period, stays 0
    ['2026-11-19', 90, 180], ['2026-11-20', 0, 0], ['2026-11-21', 80, 160], // between two busy days: repaired
    ['2026-12-05', 490, 980], ['2026-12-06', 0, 0], ['2026-12-07', 0, 0], ['2026-12-08', 0, 0], ['2026-12-09', 554, 1108], // 06 and 08 are next to a busy day; 07 is not (the one-day rule): stays
    ['2026-12-10', null, null], ['2026-12-11', 0, 0], // a NULL neighbour is no evidence: stays
  ];
  for (const [d, v, p] of rows) { day.run(d, v, p); job.run(d); }
  const REPAIR = `UPDATE st_jobs SET error = 'No page loads were recorded for this day'
 WHERE job = 'cwa' AND status = 'done' AND error IS NULL AND day IN (
   SELECT d.day FROM st_cwa_day d
   WHERE d.visits = 0 AND d.pageviews = 0
     AND (COALESCE((SELECT n.visits FROM st_cwa_day n WHERE n.day = date(d.day, '-1 day')), 0) >= 50
       OR COALESCE((SELECT n.visits FROM st_cwa_day n WHERE n.day = date(d.day, '+1 day')), 0) >= 50));
UPDATE st_cwa_day SET visits = NULL, pageviews = NULL
 WHERE visits = 0 AND pageviews = 0
   AND (COALESCE((SELECT n.visits FROM st_cwa_day n WHERE n.day = date(st_cwa_day.day, '-1 day')), 0) >= 50
     OR COALESCE((SELECT n.visits FROM st_cwa_day n WHERE n.day = date(st_cwa_day.day, '+1 day')), 0) >= 50);`;
  db.exec(REPAIR);
  const nulls = db.prepare('SELECT day FROM st_cwa_day WHERE visits IS NULL AND day <> ? ORDER BY day').all('2026-12-10').map((r) => r.day);
  assert.deepEqual(nulls, ['2026-11-20', '2026-12-06', '2026-12-08']);
  assert.deepEqual(db.prepare('SELECT day FROM st_cwa_day WHERE visits = 0 ORDER BY day').all().map((r) => r.day), ['2026-11-14', '2026-11-15', '2026-12-07', '2026-12-11']);
  assert.deepEqual(db.prepare("SELECT day FROM st_jobs WHERE error IS NOT NULL ORDER BY day").all().map((r) => r.day), ['2026-11-20', '2026-12-06', '2026-12-08']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM st_cwa_day WHERE visits >= 50').get().n, 4, 'real days are never touched');
  // run it a second time: nothing changes (it only looks at days that are still 0)
  const before = JSON.stringify(db.prepare('SELECT * FROM st_cwa_day ORDER BY day').all());
  db.exec(REPAIR);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM st_cwa_day ORDER BY day').all()), before);
});

test('cwa job: an older day Cloudflare refuses (400, inside the window) is given up after 6 tries and stops pausing the job', async () => {
  const { env, cf } = setup();
  await runAt(env, NOW);
  const old = addDays(TARGET, -1);
  cf.failDay[old] = { status: 400 };
  let t = NOW + 20 * 60e3;
  for (let i = 0; i < 6; i++) {
    assert.equal((await jobRow(env, old))?.status ?? 'none', i === 0 ? 'none' : 'failed', `before try ${i + 1}`);
    await runAt(env, t);
    t += 61 * 60e3;
  }
  const j = await jobRow(env, old);
  assert.equal(j.status, 'gave_up');
  assert.equal(j.tries, 6);
  cf.calls.length = 0;
  const r = await runAt(env, t);
  assert.deepEqual(r.ran, ['cwa']);
  assert.equal(cf.calls[0].vars.start.slice(0, 10), addDays(TARGET, -2));
});

test('cwa job: failures that are not about the day (403, 500, timeout, schema error) never count toward giving up', async () => {
  const modes = [
    (cf) => { cf.status = 403; },
    (cf) => { cf.status = 500; },
    (cf) => { cf.failNth = { n: cf.calls.length + 1, throw: true }; },
    (cf) => { cf.errors = [{ message: 'unknown field "sum"' }]; },
  ];
  for (const set of modes) {
    const { env, cf } = setup();
    await runAt(env, NOW);
    const old = addDays(TARGET, -1);
    let t = NOW + 20 * 60e3;
    for (let i = 0; i < 8; i++) {
      cf.status = 200; cf.errors = null; cf.failNth = null;
      set(cf);
      await runAt(env, t);
      t += 61 * 60e3;
    }
    const j = await jobRow(env, old);
    assert.equal(j.status, 'failed', set.toString());
    assert.equal(j.tries, 0, set.toString());
    // when it works again the same day is the one fetched
    cf.status = 200; cf.errors = null; cf.failNth = null;
    cf.calls.length = 0;
    assert.deepEqual((await runAt(env, t)).ran, ['cwa']);
    assert.equal(cf.calls[0].vars.start.slice(0, 10), old);
    assert.equal((await jobRow(env, old)).status, 'done');
  }
});

test('cwa job: a 400 on a day inside the safe window is a plain failure that is retried; on an old day it is lost; a lost day is settled', async () => {
  const { env, cf } = setup();
  const near = addDays(TARGET, -1);
  cf.failDay[near] = { status: 400 };
  cf.failDay[floorDay(NOW)] = { status: 400 };
  await runAt(env, NOW);
  await runAt(env, NOW + 20 * 60e3);
  const j = await jobRow(env, near);
  assert.equal(j.status, 'failed');
  assert.equal(j.error, 'Cloudflare answered 400');
  assert.equal(CWA.SAFE_DAYS, 28);
  // run on through the window: the old day is lost once, then never asked again, and the rest is filled in
  cf.failDay[near] = undefined;
  let t = NOW + 90 * 60e3;
  for (let i = 0; i < BACKFILL_DAYS + 10; i++) { // the cron's cadence (15 minutes): the whole window is done before 03:00 UTC
    await runAt(env, t);
    t += 15 * 60e3;
  }
  assert.ok(t < Date.parse('2026-12-14T03:00:00Z'), 'the same UTC target all through the test');
  const old = await jobRow(env, floorDay(NOW));
  assert.equal(old.status, 'lost');
  assert.equal(old.error, CWA.MSG_LOST);
  assert.equal(cf.calls.filter((c) => c.vars.start.startsWith(floorDay(NOW))).length, 1);
  assert.equal(await count(env, 'st_cwa_day'), BACKFILL_DAYS - 1);
});

test('cwa job: the newest day failing again and again does not stop older days once it is given up (only counted failures)', async () => {
  const { env, cf } = setup();
  cf.failDay[TARGET] = { status: 400 };
  let t = NOW;
  for (let i = 0; i < 8; i++) {
    await runAt(env, t);
    t += 61 * 60e3;
  }
  assert.equal((await jobRow(env, TARGET)).status, 'gave_up');
  assert.ok(await dayRow(env, addDays(TARGET, -1)), 'an older day was fetched');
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
  assert.equal(j.sampled, true); // the sampled dataset
  assert.deepEqual(j.range, { from: day(-3), to: day(0) });
  assert.equal(j.since, day(-3));
  assert.deepEqual(j.gaps, [day(-1)]);
  assert.deepEqual(j.states, [{ day: day(-1), state: 'pending' }]);
  assert.equal(j.clamped, null);
  assert.deepEqual(j.days.map((d) => d.day), [day(-3), day(-2), day(-1), day(0)]);
  assert.deepEqual(j.days[2], { day: day(-1), visits: null, pageviews: null, sampled: null, sampleInterval: null, lcp: null, inp: null, cls: null }); // a gap is never 0
  assert.deepEqual(j.days[3], { day: day(0), visits: 5, pageviews: 6, sampled: true, sampleInterval: null, lcp: 3000, inp: null, cls: 0.1 }); // NULL stays null
  assert.deepEqual(j.totals, { visits: 35, pageviews: 76 });
  assert.deepEqual(j.latest.lcp, { value: 3000, status: 'needs-work', day: day(0) });
  assert.deepEqual(j.latest.inp, { value: 250, status: 'needs-work', day: day(-2) }); // the newest day that HAS an inp
  assert.deepEqual(j.latest.cls, { value: 0.1, status: 'good', day: day(0) });
  assert.deepEqual(j.median.lcp, { value: 3000, status: 'needs-work', days: 3 });
  assert.deepEqual(j.median.inp, { value: 200, status: 'good', days: 2 }); // (150 + 250) / 2
  assert.equal(j.note, undefined);
  const n = j.notes.find((x) => x.id === 'p75');
  assert.match(n.text, /75th percentile of one day/);
  assert.match(n.text, /median/);
  assert.equal(j.state, 'ok');
  assert.equal(j.lastError, null);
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

// ---------------- the route says what is going on (fix round 1) ----------------

test('GET /v1/stats/speed: connected but the job fails with nothing saved says so, in a fixed sentence (state failing)', async () => {
  const { env, team, cf } = await routeSetup();
  cf.status = 403;
  await runAt(env, NOW);
  const r = await get(env, team.owner, '/v1/stats/speed?range=month');
  assert.equal(r.status, 200);
  assert.equal(r.json.connected, true);
  assert.equal(r.json.state, 'failing');
  assert.equal(r.json.lastError, MSG_REFUSED);
  assert.equal(r.json.totals, null);
  assert.deepEqual(r.json.days, []);
  assertNoSecret(JSON.stringify(r.json), 'the answer');
  // nothing saved and nothing failed: no error, state empty
  const e = await routeSetup();
  const r2 = await get(e.env, e.team.owner, '/v1/stats/speed?range=month');
  assert.equal(r2.json.state, 'empty');
  assert.equal(r2.json.lastError, null);
});

test('GET /v1/stats/speed: with data and a newer failure the data stays and the failure is named; a later success clears it', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(-2), { lcp: 2000 });
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'failed', 0, 0, ?, ?)", day(0), Date.now() + 1000, MSG_REFUSED);
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(r.json.state, 'failing');
  assert.equal(r.json.lastError, MSG_REFUSED);
  assert.equal(r.json.days.length, 3);
  await cwaDone(env, day(0), { lcp: 2000 }); // the day is done now
  const r2 = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(r2.json.state, 'ok');
  assert.equal(r2.json.lastError, null);
});

test('GET /v1/stats/speed: range=today says plainly that the newest day is yesterday (UTC); the notes are a stable list', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(0), { lcp: 2000 });
  const t = await get(env, team.owner, '/v1/stats/speed?range=today');
  assert.equal(t.json.asked, 'today');
  assert.deepEqual(t.json.range, { from: day(0), to: day(0) });
  const n = t.json.notes.find((x) => x.id === 'today');
  assert.match(n.text, /not available yet/);
  assert.match(n.text, /yesterday/);
  assert.ok(t.json.notes.some((x) => x.id === 'p75'));
  const w = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(w.json.asked, 'week');
  assert.ok(!w.json.notes.some((x) => x.id === 'today'));
  for (const x of w.json.notes) assert.deepEqual(Object.keys(x).sort(), ['id', 'text']);
});

test('GET /v1/stats/speed: sampled days carry their interval and a note; a no-events day is null visits, not 0, and not in the totals', async () => {
  const { env, team } = await routeSetup();
  await cwaDone(env, day(-1), { visits: 10, pageviews: 20, lcp: 2000 });
  await ins(env, 'UPDATE st_cwa_day SET sample_interval = 10, sampled = 1 WHERE day = ?', day(-1));
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'done', 1, 1, ?, ?)", day(0), Date.now(), CWA.MSG_NO_EVENTS);
  await ins(env, 'INSERT INTO st_cwa_day (day, sampled) VALUES (?, 1)', day(0));
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(r.json.days[0].sampleInterval, 10);
  assert.deepEqual([r.json.days[1].visits, r.json.days[1].pageviews], [null, null]);
  assert.deepEqual(r.json.totals, { visits: 10, pageviews: 20 });
  assert.deepEqual(r.json.gaps, []);
  assert.ok(r.json.notes.some((x) => x.id === 'sampled'));
  assert.ok(r.json.notes.some((x) => x.id === 'no-events'));
});

test('GET /v1/stats/speed: an old failure followed by a newer success is not shown as failing', async () => {
  const { env, team } = await routeSetup();
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, 'failed', 0, 0, ?, ?)", day(-1), Date.now() - 5000, MSG_REFUSED);
  await cwaDone(env, day(0), { lcp: 2000 }); // done now, after the failure
  const r = await get(env, team.owner, '/v1/stats/speed?range=week');
  assert.equal(r.json.state, 'ok');
  assert.equal(r.json.lastError, null);
});

test('GET /v1/stats/speed: page views from phones and tablets, only for the days whose devices were saved', async () => {
  const { env, team } = await routeSetup();
  for (const n of [-2, -1, 0]) await cwaDone(env, day(n), { visits: 61656, pageviews: 61832 });
  const dev = (d, key, views) => env.DB.prepare("INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) VALUES (?, 'device', ?, NULL, ?)").bind(d, key, views).run();
  await dev(day(-2), 'desktop', 14507); await dev(day(-2), 'mobile', 1775); await dev(day(-2), 'tablet', 30);
  await dev(day(-1), '(other)', 470); // Cloudflare gave no split that day
  await dev(day(0), 'desktop', 12); // split saved, no phone: a real 0
  const j = (await get(env, team.owner, '/v1/stats/speed?range=week')).json;
  assert.deepEqual(j.phones, { pageviews: 1805, days: 2, series: [{ day: day(-2), pageviews: 1805 }, { day: day(-1), pageviews: null }, { day: day(0), pageviews: 0 }] });
  await env.DB.prepare('DELETE FROM st_cwa_dim_day').run();
  assert.equal((await get(env, team.owner, '/v1/stats/speed?range=week')).json.phones, null);
});
