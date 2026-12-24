// CMS Worker stats (Task A7): the nightly rollup from Analytics Engine (fake) into D1, and the engage figures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv } from '../../cms-worker/test/helpers.mjs';
import { fakeAe, point, ACCOUNT, parse } from '../../cms-worker/test/fake-ae.mjs';
import { runCron, JOBS, recordJob } from '../../cms-worker/src/stats/cron.js';
import { subrequestBudget } from '../../cms-worker/src/stats/cf.js';
import {
  rollupDay, rollupPending, engageDay, engageNight, engageCatchup, engageCatchupList, sectionOf, lastFinalDay,
  withRollupJobs, ROLLUP_JOB, ENGAGE_CATCHUP_JOB, DAY_QUERIES, DAY_COST, PATH_KEEP, RARE_TERMS, ENGAGE_KINDS, FLAG_SETS,
  reopenDay, INPUT_MAX, DIM_KEEP, PAGE_LIMIT, ENGAGE_COST,
} from '../../cms-worker/src/stats/rollup.js';

const TOKEN = 'cf-test-token-abcdefghijklmnop0123456789';
const ETOKEN = 'engage-admin-token-0123456789abcdefghij';
const EORIGIN = 'https://engage.example.com';
const D = '2026-12-12';
const NOW = Date.parse('2026-12-13T06:00:00Z'); // 09:00 on the 13th in Dar es Salaam
const DAY_MS = 86_400_000;
const ctx = { waitUntil() {}, passThroughOnException() {} };

// A stand-in for the engage Worker's admin route. answers: day -> body (or a status number); default an empty day.
function fakeEngage(answers = {}) {
  return {
    calls: [],
    answers,
    async fetch(url, init) {
      const u = new URL(url);
      this.calls.push({ day: u.searchParams.get('day'), auth: new Headers(init.headers).get('Authorization') });
      if (u.pathname !== '/v1/admin/stats-day') return new Response('{}', { status: 404 });
      const day = u.searchParams.get('day');
      const a = typeof this.answers === 'function' ? this.answers(day) : this.answers[day];
      if (typeof a === 'number') return new Response(JSON.stringify({ error: `boom ${ETOKEN}` }), { status: a });
      const body = a ?? { comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } };
      return Response.json({ source: 'engage', day, tz: 'Africa/Dar_es_Salaam', ...body });
    },
  };
}

function setup(points = [], { engage = fakeEngage(), ...over } = {}) {
  const ae = fakeAe(points);
  const CLOUDFLARE = { fetch: (url, init) => (String(url).startsWith(EORIGIN) ? engage.fetch(url, init) : ae.fetch(url, init)) };
  const env = makeEnv({ CLOUDFLARE, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, STATS_DATASET: 'mayobe_hits', ENGAGE_ORIGIN: EORIGIN, ENGAGE_ADMIN_TOKEN: ETOKEN, ...over });
  return { env, ae, engage };
}
const all = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).all().then((r) => r.results.map((x) => ({ ...x })));
const pageRow = (env, path, day = D) => env.DB.prepare('SELECT * FROM st_page_day WHERE day = ? AND path = ?').bind(day, path).first();
const v = (f) => point({ kind: 'v', day: D, ...f });
const dump = async (env) => {
  const out = {};
  for (const t of ['st_page_day', 'st_dim_day', 'st_page_src_day', 'st_event_day', 'st_hour', 'st_quality_day']) out[t] = await all(env, `SELECT * FROM ${t} ORDER BY 1, 2, 3`);
  return out;
};
const jobRow = (env, job, day) => env.DB.prepare('SELECT * FROM st_jobs WHERE job = ? AND day = ?').bind(job, day).first();
const day = (offset) => new Date(Date.parse(`${D}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);
const many = (k, f) => Array.from({ length: k }, (_, i) => f(i));

// ---------------- rollupDay ----------------

test('rollup: two exact views and four sampled points give views 2, views_est 16', async () => {
  const { env } = setup([
    v({ path: '/post/educational/a/', visitor: 'h1', group: 'g1' }),
    v({ path: '/post/educational/a/', visitor: 'h2', group: 'g2' }),
    ...many(4, (i) => v({ path: '/post/educational/a/', visitor: `s${i}`, group: `t${i}`, rate: 4, hour: 5 })),
  ]);
  const r = await rollupDay(env, D, { at: NOW });
  assert.ok(r.rows > 0);
  const p = await pageRow(env, '/post/educational/a/');
  assert.equal(p.views, 2);
  assert.equal(p.views_est, 16);
  assert.equal(p.visitors, 2); // sampled points never add visitors
  assert.equal(p.section, 'post/educational');
  const h5 = await env.DB.prepare('SELECT * FROM st_hour WHERE day = ? AND hour = 5').bind(D).first();
  assert.equal(h5.views_est, 16);
  assert.equal(h5.rate_max, 4);
  const h0 = await env.DB.prepare('SELECT * FROM st_hour WHERE day = ? AND hour = 0').bind(D).first();
  assert.equal(h0.views, 2);
  assert.equal(h0.rate_max, 1);
  assert.equal((await jobRow(env, 'rollup', D)).status, 'done');
});

test('rollup: a visitor on three paths counts once site-wide; Do Not Track views are views, never visitors', async () => {
  const { env } = setup([
    v({ path: '/', visitor: 'h1', group: 'g1', country: 'TZ' }),
    v({ path: '/a/', visitor: 'h1', group: 'g1', country: 'TZ' }),
    v({ path: '/b/', visitor: 'h1', group: 'g1', country: 'TZ' }),
    v({ path: '/b/', flags: 'dnt', country: 'TZ' }),
    v({ path: '/b/', flags: 'land,dnt', country: 'KE' }),
    v({ path: '/b/', flags: 'nosalt', country: 'KE' }),
  ]);
  await rollupDay(env, D, { at: NOW });
  const site = await env.DB.prepare("SELECT n FROM st_event_day WHERE day = ? AND kind = 'site' AND key = 'visitors'").bind(D).first();
  assert.equal(site.n, 1);
  const b = await pageRow(env, '/b/');
  assert.equal(b.views, 4);
  assert.equal(b.visitors, 1);
  assert.equal(b.entries, 0); // entries count viewers with a hash only (the landing here was Do Not Track)
  assert.equal((await pageRow(env, '/')).section, 'home');
  const tz = await env.DB.prepare("SELECT * FROM st_dim_day WHERE day = ? AND dim = 'country' AND key = 'TZ'").bind(D).first();
  assert.deepEqual([tz.views, tz.visitors], [4, 1]);
  const ke = await env.DB.prepare("SELECT * FROM st_dim_day WHERE day = ? AND dim = 'country' AND key = 'KE'").bind(D).first();
  assert.deepEqual([ke.views, ke.visitors], [2, 0]);
  const q = await env.DB.prepare('SELECT * FROM st_quality_day WHERE day = ?').bind(D).first();
  assert.equal(q.dnt, 2);
  assert.equal(q.accepted, 6);
});

test('rollup: 210 views of one path from one group give 200 views and capped 10', async () => {
  const { env } = setup([
    ...many(210, () => v({ path: '/results/csee/', visitor: 'h1', group: 'g1' })),
    ...many(5, () => v({ path: '/results/csee/', flags: 'dnt' })), // anonymous: outside the cap
  ]);
  await rollupDay(env, D, { at: NOW });
  const p = await pageRow(env, '/results/csee/');
  assert.equal(p.views, 205);
  assert.equal(p.visitors, 1);
  const q = await env.DB.prepare('SELECT capped FROM st_quality_day WHERE day = ?').bind(D).first();
  assert.equal(q.capped, 10);
});

test('rollup: 600 paths keep 500 rows plus (other pages) per section summing to the rest', async () => {
  const pts = [];
  const sections = ['post/educational', 'results/csee', 'category/jobs'];
  let total = 0;
  for (let i = 0; i < 600; i++) {
    const s = sections[i % 3];
    const k = i < 100 ? 3 : i < 500 ? 2 : 1; // the first 100 paths are clearly the most read, the last 100 the least
    for (let j = 0; j < k; j++) pts.push(v({ path: `/${s}/p${i}/`, visitor: `h${i}-${j}`, group: `g${i}-${j}` }));
    total += k;
  }
  const { env } = setup(pts);
  await rollupDay(env, D, { at: NOW });
  const rows = await all(env, 'SELECT * FROM st_page_day WHERE day = ?', D);
  const own = rows.filter((r) => r.path.startsWith('/'));
  const other = rows.filter((r) => r.path.startsWith('(other pages)'));
  assert.equal(own.length, PATH_KEEP);
  assert.equal(other.length, 3);
  for (const o of other) {
    assert.equal(o.path, `(other pages) ${o.section}`);
    assert.equal(o.visitors, 0); // visitors are never summed over paths
  }
  assert.equal(rows.reduce((s, r) => s + r.views, 0), total);
  // the 500 most read are the ones kept; the rest sum per section
  for (let i = 0; i < 500; i++) assert.ok(own.some((r) => r.path === `/${sections[i % 3]}/p${i}/`), `p${i}`);
  assert.deepEqual(other.map((o) => [o.section, o.views]).sort(), [['category/jobs', 34], ['post/educational', 33], ['results/csee', 33]]);
});

test('rollup: a term searched by one visitor goes to (rare terms), by two it stays; terms never reach the log', async () => {
  const e = (f) => point({ kind: 'e', day: D, event: 'search', ...f });
  const { env } = setup([
    e({ event_key: 'necta results', visitor: 'h1' }),
    e({ event_key: 'necta results', visitor: 'h2' }),
    e({ event_key: 'secret lonely term', visitor: 'h3' }),
    e({ event_key: 'secret lonely term', visitor: 'h3' }),
    e({ event_key: 'anon term', flags: 'dnt' }),
    e({ event_key: 'anon term', flags: 'dnt' }),
    point({ kind: 'e', day: D, event: 'pdf_open', event_key: 'abcdef0123456789' }),
  ]);
  const logs = [];
  const orig = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = (...a) => logs.push(a.join(' '));
  try {
    await rollupDay(env, D, { at: NOW });
  } finally {
    [console.log, console.warn, console.error] = orig;
  }
  const ev = await all(env, "SELECT kind, key, n FROM st_event_day WHERE day = ? AND kind IN ('search', 'pdf_open') ORDER BY kind, key", D);
  assert.deepEqual(ev, [
    { kind: 'pdf_open', key: 'abcdef0123456789', n: 1 },
    { kind: 'search', key: RARE_TERMS, n: 4 },
    { kind: 'search', key: 'necta results', n: 2 },
  ]);
  const everything = JSON.stringify(await dump(env)) + logs.join('\n');
  assert.doesNotMatch(everything, /lonely|anon term/);
});

test('rollup: running a day twice gives the same rows; a rerun after late data updates it', async () => {
  const { env, ae } = setup([
    v({ path: '/a/', visitor: 'h1', group: 'g1', channel: 'search', country: 'TZ' }),
    v({ path: '/a/', visitor: 'h2', group: 'g2', channel: 'whatsapp', country: 'TZ', flags: 'land' }),
    point({ kind: 'x', day: D, event: 'bot_ua' }),
  ]);
  await rollupDay(env, D, { at: NOW });
  const one = await dump(env);
  await rollupDay(env, D, { at: NOW + 1 });
  assert.deepEqual(await dump(env), one);
  assert.equal((await jobRow(env, 'rollup', D)).tries, 2);
  ae.rows.push(v({ path: '/a/', visitor: 'h3', group: 'g3', channel: 'search', country: 'KE' }));
  await rollupDay(env, D, { at: NOW + 2 });
  assert.equal((await pageRow(env, '/a/')).views, 3);
  const src = await all(env, 'SELECT channel, views FROM st_page_src_day WHERE day = ? ORDER BY channel', D);
  assert.deepEqual(src, [{ channel: 'search', views: 2 }, { channel: 'whatsapp', views: 1 }]);
});

test('rollup: the day comes from blob1, not the timestamp; the day ends at 21:00 UTC', async () => {
  const { env } = setup([
    point({ kind: 'v', day: D, path: '/last/', visitor: 'h1', group: 'g1', timestamp: Date.parse('2026-12-12T20:59:59Z'), hour: 23 }),
    point({ kind: 'v', day: '2026-12-13', path: '/next/', visitor: 'h2', group: 'g2', timestamp: Date.parse('2026-12-12T21:00:00Z') }),
    point({ kind: 'v', day: '2026-12-11', path: '/early/', visitor: 'h3', group: 'g3', timestamp: Date.parse('2026-12-11T22:00:00Z') }), // inside the 12th by its time
    point({ kind: 'v', day: D, path: '/late-write/', visitor: 'h4', group: 'g4', timestamp: Date.parse('2026-12-12T21:20:00Z') }), // written just after midnight
  ]);
  await rollupDay(env, D, { at: NOW });
  const paths = (await all(env, 'SELECT path FROM st_page_day WHERE day = ? ORDER BY path', D)).map((r) => r.path);
  assert.deepEqual(paths, ['/last/', '/late-write/']);
  // rollupPending: 00:10 in Dar es Salaam is too early for the 12th; 00:31 is not
  assert.equal(lastFinalDay(Date.parse('2026-12-12T21:10:00Z')), '2026-12-11');
  assert.equal(lastFinalDay(Date.parse('2026-12-12T21:31:00Z')), D);
  assert.equal(lastFinalDay(Date.parse('2026-12-12T20:59:59Z')), '2026-12-11');
});

test('rollup: st_quality_day has the set-aside counts per reason; set-aside points are in no total', async () => {
  const x = (reason, k = 1) => many(k, () => point({ kind: 'x', day: D, event: reason, path: '/a/' }));
  const { env } = setup([
    ...x('bot_ua', 3), ...x('flood', 2), ...x('bad_body'), ...x('unknown_event', 4),
    v({ path: '/a/', visitor: 'h1', group: 'g1', flags: 'land,ca' }),
    v({ path: '/a/', visitor: 'h1', group: 'g1', flags: 'ca' }),
    point({ kind: 'e', day: D, event: 'results_centre', event_key: 'csee-2025', visitor: 'h1' }),
  ]);
  await rollupDay(env, D, { at: NOW });
  const q = await env.DB.prepare('SELECT * FROM st_quality_day WHERE day = ?').bind(D).first();
  assert.deepEqual({ ...q }, { day: D, accepted: 3, bot_ua: 3, flood: 2, bad_body: 1, unknown_event: 4, capped: 0, dnt: 0, consent_accept: 2 });
  assert.equal((await pageRow(env, '/a/')).views, 2);
  const hours = await all(env, 'SELECT SUM(views) AS s FROM st_hour WHERE day = ?', D);
  assert.equal(hours[0].s, 2);
});

test('rollup: 404 views go to st_event_day notfound, not to the pages', async () => {
  const { env } = setup([
    v({ path: '/gone/', visitor: 'h1', group: 'g1', flags: '404' }),
    v({ path: '/gone/', visitor: 'h2', group: 'g2', flags: '404,land' }),
    v({ path: '/gone/', flags: '404,dnt', rate: 2 }),
    v({ path: '/here/', visitor: 'h1', group: 'g1' }),
  ]);
  await rollupDay(env, D, { at: NOW });
  assert.equal(await pageRow(env, '/gone/'), null);
  const nf = await env.DB.prepare("SELECT n, n_est FROM st_event_day WHERE day = ? AND kind = 'notfound' AND key = '/gone/'").bind(D).first();
  assert.deepEqual({ ...nf }, { n: 2, n_est: 2 });
});

test('rollup: top 5 sources per page; dimensions; landing pages', async () => {
  const chans = ['search', 'whatsapp', 'facebook', 'direct', 'email', 'x'];
  const pts = [];
  chans.forEach((c, i) => { for (let j = 0; j <= i; j++) pts.push(v({ path: '/a/', channel: c, visitor: `h${c}${j}`, group: `g${c}${j}`, browser: 'chrome', flags: j === 0 ? 'land' : '' })); });
  const { env } = setup(pts);
  await rollupDay(env, D, { at: NOW });
  const src = await all(env, 'SELECT channel FROM st_page_src_day WHERE day = ? AND path = ? ORDER BY views DESC', D, '/a/');
  assert.deepEqual(src.map((r) => r.channel), ['x', 'email', 'direct', 'facebook', 'whatsapp']);
  const br = await env.DB.prepare("SELECT views, visitors FROM st_dim_day WHERE day = ? AND dim = 'browser' AND key = 'chrome'").bind(D).first();
  assert.deepEqual({ ...br }, { views: 21, visitors: 21 });
  const land = await env.DB.prepare("SELECT views, visitors FROM st_dim_day WHERE day = ? AND dim = 'landing' AND key = '/a/'").bind(D).first();
  assert.deepEqual({ ...land }, { views: 6, visitors: 6 });
  assert.equal((await pageRow(env, '/a/')).entries, 6);
});

test('rollup: a day without any point writes no row (a gap, not a zero), but is done', async () => {
  const { env } = setup([point({ kind: 'v', day: '2026-12-11', path: '/a/', visitor: 'h', group: 'g' })]);
  const r = await rollupDay(env, D, { at: NOW });
  assert.equal(r.rows, 0);
  assert.deepEqual(await dump(env), { st_page_day: [], st_dim_day: [], st_page_src_day: [], st_event_day: [], st_hour: [], st_quality_day: [] });
  assert.equal((await jobRow(env, 'rollup', D)).status, 'done');
});

test('rollup: one day is DAY_QUERIES Analytics Engine questions and one D1 batch, each parsed by the fake', async () => {
  const { env, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  let batches = 0;
  const db = env.DB;
  env.DB = { prepare: (s) => db.prepare(s), batch: (l) => { batches++; return db.batch(l); } };
  await rollupDay(env, D, { at: NOW });
  assert.equal(ae.queries.length, DAY_QUERIES);
  assert.equal(batches, 1);
  for (const q of ae.queries) {
    parse(q);
    assert.match(q, /blob1 = '2026-12-12'/);
    assert.match(q, /timestamp >= toDateTime\(\d+\) AND timestamp < toDateTime\(\d+\)/);
  }
  assert.ok(FLAG_SETS.named.includes('') && FLAG_SETS.anon.length === 12 && FLAG_SETS.notfound.length === 16);
});

test('rollup: an Analytics Engine failure writes no rows, records failed without the token, and the next run retries', async () => {
  const { env, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  const at = Date.parse('2026-12-13T03:00:00Z'); // 06:00 on the 13th; the 12th is the newest final day
  // one day done already, the rest of the window done too, so only the 12th is pending
  for (let i = 1; i < 85; i++) await recordJob(env, 'rollup', new Date(Date.parse(`${D}T00:00:00Z`) - i * DAY_MS).toISOString().slice(0, 10), 'done', { at });
  const realFetch = ae.fetch.bind(ae);
  let n = 0;
  ae.fetch = async (url, init) => {
    n++;
    if (n === 3) return new Response(`error near ${TOKEN}`, { status: 500 }); // the third question of the day fails
    return realFetch(url, init);
  };
  const r = await rollupPending(env, at);
  assert.equal(r.days[0].day, D);
  assert.ok(r.days[0].error);
  const job = await jobRow(env, 'rollup', D);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /^ae_failed \(status 500\)/);
  assert.doesNotMatch(job.error, new RegExp(TOKEN));
  assert.match(job.error, /\[secret\]/);
  assert.equal((await dump(env)).st_page_day.length, 0);
  assert.deepEqual((await rollupPending(env, at + 15 * 60e3)).days, []); // a failed day waits an hour before its next try
  const r2 = await rollupPending(env, at + 61 * 60e3);
  assert.deepEqual(r2.days, [{ day: D, rows: r2.rows }]);
  const job2 = await jobRow(env, 'rollup', D);
  assert.equal(job2.status, 'done');
  assert.equal(job2.error, null);
  assert.equal(job2.tries, 2);
  assert.equal((await pageRow(env, '/a/')).views, 1);
});

test('rollup: a failure never leaves half a day: the batch is all or nothing', async () => {
  const { env } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  await rollupDay(env, D, { at: NOW });
  const before = await dump(env);
  const db = env.DB;
  env.DB = { prepare: (s) => db.prepare(s), batch: (l) => db.batch([...l, db.prepare('INSERT INTO st_hour (day, hour) VALUES (?, 99)').bind(D)]) };
  await assert.rejects(rollupDay(env, D, { at: NOW }));
  env.DB = db;
  assert.deepEqual(await dump(env), before);
});

test('rollup: pending days newest first, at most 3 per run; the rest wait for the next run', async () => {
  const { env } = setup([]);
  const r1 = await rollupPending(env, NOW);
  assert.deepEqual(r1.days.map((d) => d.day), [D, day(-1), day(-2)]); // yesterday first
  const r2 = await rollupPending(env, NOW + 15 * 60e3);
  assert.deepEqual(r2.days.map((d) => d.day), [day(-3), day(-4), day(-5)]);
  assert.equal((await jobRow(env, 'rollup', D)).error, 'no points received'); // a gap, said so
});

test('rollup: a failed day older than 90 days becomes lost; one 90 days old stays failed', async () => {
  const { env } = setup([]);
  const old91 = new Date(NOW + 3 * 3600e3 - 91 * DAY_MS).toISOString().slice(0, 10);
  const old90 = new Date(NOW + 3 * 3600e3 - 90 * DAY_MS).toISOString().slice(0, 10);
  await recordJob(env, 'rollup', old91, 'failed', { error: 'ae_failed (timeout)', at: NOW - 80 * DAY_MS });
  await recordJob(env, 'rollup', old90, 'failed', { error: 'ae_failed (timeout)', at: NOW - 80 * DAY_MS });
  const r = await rollupPending(env, NOW);
  assert.equal(r.lost, 1);
  assert.equal((await jobRow(env, 'rollup', old91)).status, 'lost');
  assert.equal((await jobRow(env, 'rollup', old90)).status, 'failed');
  assert.ok(!r.days.some((d) => d.day === old91 || d.day === old90)); // outside the 85-day window: never retried
});

test('rollup: stops with budget before a day that does not fit, never mid-day', async () => {
  const { env, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  const budget = subrequestBudget(40, 2);
  budget.used = 40 - 2 - DAY_COST; // room for the pending read and less than one day + a failure record
  const db = env.DB;
  env.DB = { prepare: (s) => { const st = db.prepare(s); const wrap = (x) => ({ _inner: x, bind: (...a) => wrap(x.bind(...a)), first: () => { budget.spend(); return x.first(); }, all: () => { budget.spend(); return x.all(); }, run: () => { budget.spend(); return x.run(); } }); return wrap(st); }, batch: (l) => { budget.spend(); return db.batch(l.map((s) => s._inner ?? s)); } };
  env.STATS_SUBREQ = budget;
  const r = await rollupPending(env, NOW);
  assert.equal(r.waiting, 'budget');
  assert.deepEqual(r.days, []);
  assert.equal(ae.queries.length, 0);
  // through the cron: the rollup job declares its full cost, so a run without room skips it as 'budget'
  const { env: env2 } = setup([]);
  const hog = { name: 'hog', cost: 1, run: async (e) => { e.STATS_SUBREQ.spend(20); } };
  const out = await runCron(env2, ctx, NOW, [hog, ROLLUP_JOB]);
  assert.deepEqual(out.skipped, [{ name: 'rollup', why: 'budget' }]);
  assert.ok(out.subrequests <= 40);
});

test('rollup: through the cron, every run stays inside the 40-call budget with the engage jobs', async () => {
  const at = Date.parse('2026-12-12T22:15:00Z'); // 01:15 on the 13th
  const { env, engage } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  const jobs = withRollupJobs(JOBS).filter((j) => j.name !== 'guard');
  assert.deepEqual(jobs.map((j) => j.name).slice(0, 3), ['rollup', 'engage', 'engage_catchup']);
  const out = await runCron(env, ctx, at, jobs);
  assert.ok(out.subrequests <= 40, String(out.subrequests));
  assert.deepEqual(out.failed, []);
  assert.ok(out.ran.includes('rollup') && out.ran.includes('engage'));
  assert.ok(engage.calls.length <= 3);
  assert.ok(out.skipped.some((s) => s.name === 'engage_catchup')); // the route was called in this run already
});

test('rollup: sections of paths', () => {
  assert.equal(sectionOf('/'), 'home');
  assert.equal(sectionOf('/post/educational/some-post/'), 'post/educational');
  assert.equal(sectionOf('/post/page/2/'), 'pages');
  assert.equal(sectionOf('/category/jobs/page/2/'), 'category/jobs');
  assert.equal(sectionOf('/results/csee/s0107/2025/'), 'results/csee');
  assert.equal(sectionOf('/past-papers/csee/physics/2019/'), 'past-papers/csee');
  assert.equal(sectionOf('/about/'), 'pages');
  assert.equal(sectionOf('/post/'), 'pages');
});

// ---------------- engage ----------------

test('engage: one call per day; snapshot kinds are labelled standing; reads stay when an old day comes back empty', async () => {
  const engage = fakeEngage({
    [D]: {
      comments: [{ slug: 'a-post', n: 2 }],
      reactions: [{ slug: 'a-post', type: 'like', n: 3 }, { slug: 'a-post', type: 'sad', n: 1 }],
      signups: { confirmed: 4, unsubscribed: 1 },
      reads: { utcDay: D, rows: [{ slug: 'a-post', n: 7 }] },
    },
  });
  const { env } = setup([], { engage });
  await engageDay(env, D, { at: NOW });
  assert.equal(engage.calls.length, 1);
  assert.equal(engage.calls[0].auth, `Bearer ${ETOKEN}`);
  const rows = await all(env, 'SELECT kind, slug, n FROM st_engage_day WHERE day = ? ORDER BY kind, slug', D);
  assert.deepEqual(rows, [
    { kind: 'comment', slug: 'a-post', n: 2 },
    { kind: 'read', slug: 'a-post', n: 7 },
    { kind: 'standing:reaction:like', slug: 'a-post', n: 3 },
    { kind: 'standing:reaction:sad', slug: 'a-post', n: 1 },
    { kind: 'standing:signup', slug: '', n: 4 },
    { kind: 'standing:unsubscribe', slug: '', n: 1 },
  ]);
  assert.equal(ENGAGE_KINDS.reaction('like'), 'standing:reaction:like');
  assert.equal((await jobRow(env, 'engage', D)).status, 'done');
  // 61 days later post_reads is gone: the answer has no reads; the stored reads stay, the rest is replaced
  engage.answers[D] = { comments: [{ slug: 'a-post', n: 3 }], reactions: [], signups: { confirmed: 4, unsubscribed: 0 }, reads: { utcDay: D, rows: [] } };
  await engageDay(env, D, { at: NOW + 61 * DAY_MS });
  const after = await all(env, 'SELECT kind, slug, n FROM st_engage_day WHERE day = ? ORDER BY kind, slug', D);
  assert.deepEqual(after, [
    { kind: 'comment', slug: 'a-post', n: 3 },
    { kind: 'read', slug: 'a-post', n: 7 },
    { kind: 'standing:signup', slug: '', n: 4 },
    { kind: 'standing:unsubscribe', slug: '', n: 0 },
  ]);
  // a non-empty reads answer replaces the stored reads
  engage.answers[D].reads.rows = [{ slug: 'b-post', n: 1 }];
  await engageDay(env, D, { at: NOW });
  assert.deepEqual(await all(env, "SELECT slug, n FROM st_engage_day WHERE day = ? AND kind = 'read'", D), [{ slug: 'b-post', n: 1 }]);
});

test('engage: a malformed answer, a bad status or a missing setting writes nothing; errors carry no token', async () => {
  for (const answer of [
    { comments: [{ slug: 'Bad Slug', n: 1 }], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: D, rows: [] } },
    { comments: [], reactions: [{ slug: 'a', type: 'love', n: 1 }], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: D, rows: [] } },
    { comments: [], reactions: [], signups: { confirmed: -1, unsubscribed: 0 }, reads: { utcDay: D, rows: [] } },
    401,
  ]) {
    const { env } = setup([], { engage: fakeEngage({ [D]: answer }) });
    const e = await engageDay(env, D, { at: NOW }).catch((x) => x);
    assert.equal(e.message, 'engage_failed');
    assert.doesNotMatch(JSON.stringify({ m: e.message, r: e.reason, d: e.detail }), new RegExp(ETOKEN));
    assert.deepEqual(await all(env, 'SELECT * FROM st_engage_day'), []);
  }
  const { env } = setup([], { ENGAGE_ADMIN_TOKEN: '' });
  await assert.rejects(engageDay(env, D), (e) => e.reason === 'not_configured');
  const { env: env2 } = setup([], { ENGAGE_ORIGIN: 'http://engage.example.com' });
  await assert.rejects(engageDay(env2, D), (e) => e.reason === 'not_configured');
});

// The engage Worker as a SERVICE BINDING (env.ENGAGE): the rollup must prefer it over the public workers.dev address, because a Worker
// fetching another Worker of its own account over workers.dev can be refused at Cloudflare's edge as a 404 (error 1042) that the engage
// Worker never sees: the cron then logged "engage_failed (status 404)" while the engage Worker's own log was empty.
test('engage: the service binding env.ENGAGE is used instead of the public address, and the address is the fallback', async () => {
  const bound = fakeEngage();
  const wrongHost = fakeEngage(); // what the address would reach: it must stay unused while a binding exists
  const { env } = setup([], { ENGAGE: bound, engage: wrongHost });
  await engageDay(env, D, { at: NOW });
  assert.equal(bound.calls.length, 1);
  assert.equal(bound.calls[0].day, D);
  assert.equal(bound.calls[0].auth, `Bearer ${ETOKEN}`);
  assert.equal(wrongHost.calls.length, 0);
  // no binding: the address, exactly as before
  const { env: env2, engage: viaAddress } = setup([]);
  await engageDay(env2, D, { at: NOW });
  assert.equal(viaAddress.calls.length, 1);
});

test('engage: a call through the binding is still counted on the cron run budget', async () => {
  const bound = fakeEngage();
  const { env } = setup([], { ENGAGE: bound });
  const at = Date.parse(`${D}T22:15:00Z`);
  const jobs = withRollupJobs(JOBS).filter((j) => j.name === 'engage');
  const withCall = await runCron(env, ctx, at, jobs);
  assert.deepEqual(withCall.failed, []);
  assert.equal(bound.calls.length, 3); // yesterday and the two days before it
  const none = setup([], { ENGAGE: bound, ENGAGE_ADMIN_TOKEN: '' });
  const before = bound.calls.length;
  const out = await runCron(none.env, ctx, at, jobs);
  assert.equal(out.failed[0].name, 'engage');
  assert.equal(bound.calls.length, before); // not configured: nothing sent
  assert.ok(withCall.subrequests >= 3 + 3, `3 route calls and the D1 work count: ${withCall.subrequests}`);
});

test('engage: a refusal says who answered, in fixed words (never the body), so a 404 is no guessing game', async () => {
  const answer = (status, body) => ({ calls: [], fetch: async () => new Response(body, { status }) });
  const cases = [
    // the engage Worker's own last route: an old deploy without stats-day says exactly this to an authenticated call
    [404, JSON.stringify({ error: 'Not found.' }), /has no stats-day route: deploy worker\//],
    // Cloudflare's edge refusing a same-account workers.dev fetch, a wrong host, a different site: not the engage Worker's JSON
    [404, 'error code: 1042', /the answer is not from the engage Worker/],
    [404, '<!doctype html><title>There is nothing here yet</title>', /the answer is not from the engage Worker/],
    [401, JSON.stringify({ error: 'Unauthorized.' }), /answered by the engage Worker/],
    [500, JSON.stringify({ error: `boom ${ETOKEN}` }), /answered by the engage Worker/],
  ];
  for (const [status, body, expected] of cases) {
    const { env } = setup([], { ENGAGE: answer(status, body) });
    const e = await engageDay(env, D, { at: NOW }).catch((x) => x);
    assert.equal(e.message, 'engage_failed');
    assert.equal(e.reason, `status ${status}`);
    assert.match(e.detail, expected);
    assert.doesNotMatch(JSON.stringify({ m: e.message, r: e.reason, d: e.detail }), new RegExp(ETOKEN));
    assert.deepEqual(await all(env, 'SELECT * FROM st_engage_day'), []);
  }
  // what lands in st_jobs for the cron's retry: the status AND who answered
  const { env } = setup([], { ENGAGE: answer(404, JSON.stringify({ error: 'Not found.' })) });
  const at = Date.parse(`${D}T22:15:00Z`);
  const jobs = withRollupJobs(JOBS).filter((j) => j.name === 'engage');
  const out = await runCron(env, ctx, at, jobs);
  assert.equal(out.failed[0].name, 'engage');
  const row = await jobRow(env, 'engage', D);
  assert.equal(row.status, 'failed');
  assert.equal(row.error, 'engage_failed (status 404): the engage Worker has no stats-day route: deploy worker/');
});

test('engage: every night the last 3 finished days are rolled again, so a late approval shows', async () => {
  let comments = 1;
  const engage = fakeEngage((d) => ({ comments: d === day(-1) ? [{ slug: 'a-post', n: comments }] : [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: d, rows: [] } }));
  const { env } = setup([], { engage });
  const jobs = withRollupJobs(JOBS).filter((j) => j.name.startsWith('engage'));
  const night1 = Date.parse(`${D}T22:15:00Z`); // 01:15 on the 13th: yesterday is the 12th
  await runCron(env, ctx, night1, jobs);
  assert.deepEqual(engage.calls.map((c) => c.day), [D, day(-1), day(-2)]);
  // the same night: nothing more for the nightly job; the catch-up waits for the next run, then fills missing days
  await runCron(env, ctx, night1 + 15 * 60e3, jobs);
  assert.deepEqual(engage.calls.slice(3).map((c) => c.day), [day(-3), day(-4), day(-5)]);
  // a comment written on the 11th is approved on the 13th
  comments = 2;
  const night2 = night1 + DAY_MS;
  const before = engage.calls.length;
  await runCron(env, ctx, night2, jobs);
  assert.deepEqual(engage.calls.slice(before).map((c) => c.day), [day(1), D, day(-1)]); // yesterday, then two re-rolls
  assert.equal((await env.DB.prepare("SELECT n FROM st_engage_day WHERE day = ? AND kind = 'comment'").bind(day(-1)).first()).n, 2);
  assert.equal((await jobRow(env, 'engage', day(-1))).tries, 2);
});

test('engage: one failing day is recorded failed and the other days still roll; a failed yesterday is retried', async () => {
  const engage = fakeEngage({ [day(-1)]: 500 });
  const { env } = setup([], { engage });
  const at = Date.parse(`${D}T22:15:00Z`);
  const r = await engageNight(env, at);
  assert.equal(r.day, D);
  const bad = await jobRow(env, 'engage', day(-1));
  assert.equal(bad.status, 'failed');
  assert.doesNotMatch(bad.error, new RegExp(ETOKEN));
  assert.equal((await jobRow(env, 'engage', day(-2))).status, 'done');
  // yesterday fails: thrown after the other days had their turn, so the cron records it and retries
  const engage2 = fakeEngage({ [D]: 503 });
  const { env: env2 } = setup([], { engage: engage2 });
  const jobs = withRollupJobs(JOBS).filter((j) => j.name === 'engage');
  const out = await runCron(env2, ctx, at, jobs);
  assert.equal(out.failed[0].name, 'engage');
  assert.equal((await jobRow(env2, 'engage', D)).status, 'failed');
  assert.equal((await jobRow(env2, 'engage', day(-1))).status, 'done');
  engage2.answers = {};
  await runCron(env2, ctx, at + 15 * 60e3, jobs);
  const y = await jobRow(env2, 'engage', D);
  assert.equal(y.status, 'done');
  assert.equal(y.tries, 2);
});

test('engage: catch-up rolls at most 3 missing days per run, newest first, never in a run that called the route', async () => {
  const { env, engage } = setup([]);
  const at = Date.parse(`${D}T23:00:00Z`); // 02:00 on the 13th
  assert.deepEqual(await engageCatchupList(env, at), []); // yesterday not done yet: the nightly job owns it
  await recordJob(env, 'engage', D, 'done', { at: at - 60e3 });
  const list = await engageCatchupList(env, at);
  assert.deepEqual(list, [day(-1), day(-2), day(-3)]);
  const r = await engageCatchup(env, at);
  assert.equal(r.days.length, 3);
  assert.equal(engage.calls.length, 3);
  assert.deepEqual(await engageCatchupList(env, at), []); // same run (rows written at `at`)
  assert.deepEqual(await engageCatchupList(env, at + 15 * 60e3), [day(-4), day(-5), day(-6)]);
  assert.equal(ENGAGE_CATCHUP_JOB.name, 'engage_catchup');
  assert.equal(await ENGAGE_CATCHUP_JOB.due(env, Date.parse(`${D}T21:30:00Z`)), false); // 00:30: before 01:00
});

// ---------------- fix round 1: newest first, the give-up rule, smaller answers ----------------

test('rollup: one poisoned day never blocks nine good ones; it gives up after 3 tries and is skipped', async () => {
  const days = Array.from({ length: 10 }, (_, i) => day(-i)); // the 12th back to the 3rd
  const poison = day(-4);
  const { env, ae } = setup(days.map((d) => point({ kind: 'v', day: d, path: '/a/', visitor: 'h', group: 'g' })));
  const real = ae.fetch.bind(ae);
  let poisoned = 0;
  ae.fetch = async (url, init) => {
    if (String(init.body).includes(`'${poison}'`)) { poisoned++; return new Response('boom', { status: 500 }); }
    return real(url, init);
  };
  const runs = [0, 15, 30, 45, 60, 135, 600, 1200].map((m) => NOW + m * 60e3);
  for (const at of runs) await rollupPending(env, at);
  for (const d of days) {
    if (d === poison) continue;
    assert.equal((await jobRow(env, 'rollup', d)).status, 'done', d);
    assert.equal((await pageRow(env, '/a/', d)).views, 1, d);
  }
  const p = await jobRow(env, 'rollup', poison);
  assert.equal(p.status, 'gave_up');
  assert.equal(p.tries, 3);
  assert.match(p.error, /^gave up after 3 tries: ae_failed \(status 500\)/);
  assert.equal(poisoned, 3); // one question per try, then never again
  await rollupPending(env, NOW + 2 * DAY_MS);
  assert.equal(poisoned, 3);
  assert.equal((await dump(env)).st_page_day.filter((r) => r.day === poison).length, 0); // a gap, never zero
});

test('rollup: an interrupted attempt (attempt row, no result) counts as a failed try; reopenDay brings a day back', async () => {
  const { env } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  await env.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'failed', 1, 0, ?, 'started')").bind(D, NOW - 2 * 3600e3).run(); // a run killed while working on the 12th
  await rollupPending(env, NOW);
  const r = await jobRow(env, 'rollup', D);
  assert.equal(r.status, 'done');
  assert.equal(r.tries, 2);
  // three interrupted tries: gave up, with the reason, and skipped
  const { env: env2, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  for (let i = 1; i < 85; i++) await recordJob(env2, 'rollup', day(-i), 'done', { at: NOW });
  await env2.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'failed', 3, 0, ?, 'started')").bind(D, NOW - 9 * 3600e3).run();
  const out = await rollupPending(env2, NOW);
  assert.deepEqual(out.gaveUp, [D]);
  assert.deepEqual(out.days, []);
  assert.equal(ae.queries.length, 0);
  const g = await jobRow(env2, 'rollup', D);
  assert.equal(g.status, 'gave_up');
  assert.match(g.error, /interrupted/);
  assert.equal(await reopenDay(env2, D), true);
  assert.equal(await reopenDay(env2, D), false); // only a gave_up or lost day
  await rollupPending(env2, NOW + 60e3);
  assert.equal((await jobRow(env2, 'rollup', D)).status, 'done');
  assert.equal((await pageRow(env2, '/a/')).views, 1);
});

test('rollup: the attempt row is written before any Analytics Engine question', async () => {
  const { env, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  let seen = null;
  const real = ae.fetch.bind(ae);
  ae.fetch = async (url, init) => {
    seen ??= { ...(await jobRow(env, 'rollup', D)) };
    return real(url, init);
  };
  await rollupDay(env, D, { at: NOW });
  assert.equal(seen.status, 'failed');
  assert.equal(seen.error, 'started');
  assert.equal(seen.tries, 1);
  const done = await jobRow(env, 'rollup', D);
  assert.deepEqual([done.status, done.tries, done.error], ['done', 1, null]);
});

test('rollup: past the input ceiling the day is stored from what was read and marked trimmed', async () => {
  const long = 'x'.repeat(180);
  const pts = many(1500, (i) => v({ path: `/post/educational/${long}${i}/`, visitor: `h${i}`, group: `g${i}`, country: 'TZ' }));
  const { env, ae } = setup(pts);
  const r = await rollupDay(env, D, { at: NOW });
  assert.equal(r.trimmed, true);
  assert.ok(r.bytes > INPUT_MAX);
  assert.ok(ae.queries.length < DAY_QUERIES); // the rest was not asked
  const job = await jobRow(env, 'rollup', D);
  assert.equal(job.status, 'done');
  assert.equal(job.error, 'trimmed (answers over 300 KB after pages)');
  const rows = await all(env, 'SELECT * FROM st_page_day WHERE day = ?', D);
  assert.equal(rows.reduce((s, x) => s + x.views, 0), 1500);
  assert.ok(await env.DB.prepare('SELECT 1 FROM st_quality_day WHERE day = ?').bind(D).first());
  assert.equal((await dump(env)).st_dim_day.length, 0);
});

test('rollup: answers are limited to what is kept (pages: a slim tail for the sections)', async () => {
  const { env, ae } = setup([v({ path: '/a/', visitor: 'h', group: 'g' })]);
  await rollupDay(env, D, { at: NOW });
  const limits = ae.queries.map((q) => Number((/LIMIT (\d+)/.exec(q) || [])[1] || 0));
  assert.ok(Math.max(...limits) <= PAGE_LIMIT);
  assert.ok(PAGE_LIMIT <= 3 * PATH_KEEP);
  for (const q of ae.queries) if (/blob(\d+) AS k/.test(q)) assert.match(q, new RegExp(`LIMIT ${DIM_KEEP * 2} `));
  assert.ok(!ae.queries.some((q) => /blob2 AS path/.test(q) && /blob12 AS country/.test(q))); // no path x dimension answer
});

test('rollup: a distinct-visitor figure is set, never added, even if an answer repeats a key', async () => {
  const { env, ae } = setup([
    v({ path: '/a/', visitor: 'h1', group: 'g1', country: 'TZ' }),
    v({ path: '/a/', visitor: 'h2', group: 'g2', country: 'TZ' }),
    v({ path: '/a/', visitor: 'h3', group: 'g3', country: 'TZ', flags: 'land' }),
  ]);
  const real = ae.fetch.bind(ae);
  ae.fetch = async (url, init) => {
    const res = await real(url, init);
    if (!String(init.body).includes('COUNT(DISTINCT')) return res;
    const body = await res.json();
    body.data = body.data.flatMap((r) => [r, r]); // the same grouped row twice
    return Response.json(body);
  };
  await rollupDay(env, D, { at: NOW });
  assert.equal((await pageRow(env, '/a/')).visitors, 3);
  const tz = await env.DB.prepare("SELECT visitors FROM st_dim_day WHERE day = ? AND dim = 'country' AND key = 'TZ'").bind(D).first();
  assert.equal(tz.visitors, 3);
  const land = await env.DB.prepare("SELECT visitors FROM st_dim_day WHERE day = ? AND dim = 'landing' AND key = '/a/'").bind(D).first();
  assert.equal(land.visitors, 1);
  const site = await env.DB.prepare("SELECT n FROM st_event_day WHERE day = ? AND kind = 'site'").bind(D).first();
  assert.equal(site.n, 3);
});

test('rollup: the jobs declare their real costs for the shared 40-call budget', () => {
  const by = Object.fromEntries(withRollupJobs(JOBS).map((j) => [j.name, j]));
  assert.equal(DAY_COST, DAY_QUERIES + 2);
  assert.equal(by.rollup.cost, DAY_COST + 2);
  assert.equal(ENGAGE_COST, 4);
  assert.ok(by.engage.cost >= ENGAGE_COST);
  assert.equal(typeof by.engage.due, 'function'); // A6's due is kept
});

test('rollup: within ONE run, the day after a failed day is still rolled and stored', async () => {
  const { env, ae } = setup([D, day(-1), day(-2)].map((d) => point({ kind: 'v', day: d, path: '/a/', visitor: 'h', group: 'g' })));
  const real = ae.fetch.bind(ae);
  ae.fetch = async (url, init) => (String(init.body).includes(`'${D}'`) ? new Response('boom', { status: 500 }) : real(url, init));
  const out = await rollupPending(env, NOW); // a single run: D (newest) fails first
  assert.deepEqual(out.days.map((x) => x.day), [D, day(-1), day(-2)]);
  assert.ok(out.days[0].error);
  assert.equal((await jobRow(env, 'rollup', D)).status, 'failed');
  for (const d of [day(-1), day(-2)]) {
    assert.equal((await jobRow(env, 'rollup', d)).status, 'done', d);
    assert.equal((await pageRow(env, '/a/', d)).views, 1, d);
  }
});

test('rollup: real readers of the day are the visitors behind the first person signal, not views and not repeat signals', async () => {
  const { env } = setup([
    v({ path: '/a/', visitor: 'h1', group: 'g' }), v({ path: '/a/', visitor: 'h2', group: 'g' }), v({ path: '/a/', visitor: 'h3', group: 'g' }),
    point({ kind: 'e', day: D, event: 'alive', event_key: '1', visitor: 'h1', group: 'g' }),
    point({ kind: 'e', day: D, event: 'alive', event_key: '1', visitor: 'h1', group: 'g' }),
    point({ kind: 'e', day: D, event: 'alive', event_key: '2', visitor: 'h1', group: 'g' }),
    point({ kind: 'e', day: D, event: 'alive', event_key: '1', visitor: 'h2', group: 'g' }),
    point({ kind: 'x', day: D, event: 'bot_ua', rate: 50 }),
  ]);
  await rollupDay(env, D, { at: NOW });
  assert.deepEqual(await all(env, "SELECT n FROM st_event_day WHERE day = ? AND kind = 'site' AND key = 'people'", D), [{ n: 2 }]);
  assert.deepEqual(await all(env, 'SELECT bot_ua FROM st_quality_day WHERE day = ?', D), [{ bot_ua: 50 }], 'a sampled robot point stands for 50');
});
