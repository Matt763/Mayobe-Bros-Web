// CMS Worker stats (Task A6): migration 0014, the 15-minute cron (lease, order, failures, subrequest budget), the
// Analytics Engine SQL client (whitelisted query builder, parsing, errors) and the Cloudflare GraphQL client.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../cms-worker/src/index.js';
import { makeEnv } from '../../cms-worker/test/helpers.mjs';
import { fakeAe, point, ACCOUNT, parse } from '../../cms-worker/test/fake-ae.mjs';
import { aeQuery, aeSelect, sqlString, COLUMNS, isRefusedValue } from '../../cms-worker/src/stats/ae.js';
import { cfGraphql, accountRequestsToday, subrequestBudget, cfFetchText, countedDb, SUBREQUEST_MAX, BOOKKEEPING } from '../../cms-worker/src/stats/cf.js';
import { runCron, JOBS, eatDay, eatHour, utcDay, recordJob, LOCK_MS, engageDayOf, failureText } from '../../cms-worker/src/stats/cron.js';
import { ghFetch, resetTokenCache } from '../../cms-worker/src/github.js';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { generateKeyPairSync } from 'node:crypto';
import { withRollupJobs } from '../../cms-worker/src/stats/rollup.js';

const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const SQL_0014 = fs.readFileSync(new URL('0014_stats.sql', MIGRATIONS), 'utf8');
const TOKEN = 'cf-test-token-abcdefghijklmnop0123456789';
const NOW = Date.parse('2026-12-13T06:00:00Z'); // 09:00 in Dar es Salaam

const env0 = (over = {}) => makeEnv({ CLOUDFLARE: fakeAe([]), CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, STATS_DATASET: 'mayobe_hits', ...over });
const jobs = (env) => env.DB.prepare('SELECT * FROM st_jobs ORDER BY job, day').all().then((r) => r.results);
const ctx = { waitUntil() {}, passThroughOnException() {} };

// ---------------- migration ----------------

test('cms stats: migration 0014 applies after 0001-0013 and again without harm', () => {
  const db = new DatabaseSync(':memory:');
  const names = fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();
  assert.ok(names.includes('0014_stats.sql'));
  assert.ok(names.indexOf('0014_stats.sql') === names.indexOf('0013_login_update.sql') + 1);
  for (const n of names) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  db.exec(SQL_0014); // a second time
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name LIKE 'st\\_%' ESCAPE '\\' ORDER BY name").all();
  assert.deepEqual(tables.map((t) => t.name), [
    'st_budget', 'st_cwa_day', 'st_cwa_dim_day', 'st_dim_day', 'st_engage_day', 'st_event_day', 'st_gsc_inspect', 'st_gsc_page_day', 'st_gsc_query_day', 'st_hour', 'st_jobs', 'st_lock', 'st_page_day',
    'st_page_src_day', 'st_quality_day', 'st_rate_log',
  ]);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const pk = (t) => db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const expect = {
    st_page_day: [['day', 'path', 'section', 'views', 'views_est', 'visitors', 'entries'], ['day', 'path']],
    st_dim_day: [['day', 'dim', 'key', 'views', 'views_est', 'visitors'], ['day', 'dim', 'key']],
    st_page_src_day: [['day', 'path', 'channel', 'views'], ['day', 'path', 'channel']],
    st_event_day: [['day', 'kind', 'key', 'n', 'n_est'], ['day', 'kind', 'key']],
    st_engage_day: [['day', 'kind', 'slug', 'n'], ['day', 'kind', 'slug']],
    st_hour: [['day', 'hour', 'views', 'views_est', 'rate_max'], ['day', 'hour']],
    st_quality_day: [['day', 'accepted', 'bot_ua', 'flood', 'bad_body', 'unknown_event', 'capped', 'dnt', 'consent_accept'], ['day']],
    st_jobs: [['job', 'day', 'status', 'tries', 'rows', 'at', 'error'], ['job', 'day']],
    st_rate_log: [['at', 'utc_day', 'rate', 'reason', 'commit_oid'], []],
    st_budget: [['utc_day', 'counter', 'account', 'at'], ['utc_day']],
    st_lock: [['name', 'until'], ['name']],
  };
  for (const [t, [c, k]] of Object.entries(expect)) {
    assert.deepEqual(cols(t), c, t);
    assert.deepEqual(pk(t), k, t);
  }
  for (const t of tables) {
    if (t.name === 'st_rate_log') continue; // an append-only log without a key
    assert.match(t.sql, /WITHOUT ROWID/, t.name);
  }
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'st\\_%' ESCAPE '\\' ORDER BY name").all().map((r) => r.name);
  for (const i of ['st_dim_day_dim', 'st_engage_day_slug', 'st_event_day_kind', 'st_jobs_status', 'st_page_day_path', 'st_page_day_section', 'st_page_src_day_path', 'st_rate_log_day']) {
    assert.ok(idx.includes(i), i);
  }
  // checks
  assert.throws(() => db.exec("INSERT INTO st_jobs (job, day, status, at) VALUES ('rollup', '2026-12-12', 'skipped', 1)"));
  assert.throws(() => db.exec("INSERT INTO st_dim_day (day, dim, key) VALUES ('2026-12-12', 'ip', 'x')"));
  assert.throws(() => db.exec("INSERT INTO st_hour (day, hour) VALUES ('2026-12-12', 24)"));
  assert.throws(() => db.exec("INSERT INTO st_rate_log (at, utc_day, rate, reason) VALUES (1, '2026-12-12', 3, 'x')"));
  db.exec("INSERT INTO st_dim_day (day, dim, key, views) VALUES ('2026-12-12', 'country', 'TZ', 5)");
  assert.throws(() => db.exec("INSERT INTO st_dim_day (day, dim, key) VALUES ('2026-12-12', 'country', 'TZ')"));
  // a rollup query by section and day uses the index
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT SUM(views) FROM st_page_day WHERE section = 'results/csee' AND day BETWEEN '2026-11-01' AND '2026-11-30'").all();
  assert.match(JSON.stringify(plan), /st_page_day_section/);
});

test('cms stats: no stats table can hold a visitor hash, an address or a user agent', () => {
  assert.doesNotMatch(SQL_0014.replace(/--.*$/gm, ''), /\b(hash|ip|user_agent|ua|visitor_id|blob)\b/i);
});

// ---------------- time helpers ----------------

test('cms stats: Dar es Salaam days and hours turn at 21:00 UTC', () => {
  assert.equal(eatDay(Date.parse('2026-12-12T20:59:59.999Z')), '2026-12-12');
  assert.equal(eatDay(Date.parse('2026-12-12T21:00:00.000Z')), '2026-12-13');
  assert.equal(eatHour(Date.parse('2026-12-12T21:00:00.000Z')), 0);
  assert.equal(utcDay(Date.parse('2026-12-12T21:00:00.000Z')), '2026-12-12');
  assert.equal(engageDayOf(Date.parse('2026-12-12T22:00:00Z')), '2026-12-12'); // 01:00 on the 13th in Dar es Salaam
});

// ---------------- cron ----------------

test('cms stats: runCron with the lease held by another run does nothing', async () => {
  const env = env0();
  await env.DB.prepare("INSERT INTO st_lock (name, until) VALUES ('cron', ?)").bind(NOW + 5 * 60e3).run();
  let ran = 0;
  const list = [{ name: 'a', cost: 1, run: async () => { ran++; } }];
  assert.deepEqual(await runCron(env, ctx, NOW, list), { locked: true });
  assert.equal(ran, 0);
  assert.deepEqual(await jobs(env), []);
  const lock = await env.DB.prepare("SELECT until FROM st_lock WHERE name = 'cron'").first();
  assert.equal(lock.until, NOW + 5 * 60e3, 'the other run keeps its lease');
});

test('cms stats: an expired lease is taken over; a finished run gives the lease back', async () => {
  const env = env0();
  await env.DB.prepare("INSERT INTO st_lock (name, until) VALUES ('cron', ?)").bind(NOW - 1).run();
  let seen = null;
  const list = [{
    name: 'a',
    cost: 1,
    run: async (e) => { seen = (await e.DB.prepare("SELECT until FROM st_lock WHERE name = 'cron'").first()).until; },
  }];
  const r = await runCron(env, ctx, NOW, list);
  assert.deepEqual(r.ran, ['a']);
  assert.equal(seen, NOW + LOCK_MS, 'held for 10 minutes while running');
  assert.equal(await env.DB.prepare("SELECT 1 FROM st_lock WHERE name = 'cron'").first(), null);
  // and a second run right after works
  assert.deepEqual((await runCron(env, ctx, NOW + 1000, list)).ran, ['a']);
});

test('cms stats: two runs started together: only one runs the jobs', async () => {
  const env = env0();
  let ran = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const list = [{ name: 'a', cost: 1, run: async () => { ran++; await gate; } }];
  const first = runCron(env, ctx, NOW, list);
  await new Promise((r) => setImmediate(r));
  const second = await runCron(env, ctx, NOW + 60e3, list);
  release();
  await first;
  assert.deepEqual(second, { locked: true });
  assert.equal(ran, 1);
});

test('cms stats: a job that throws is recorded as failed with its message, and the next job still runs', async () => {
  const env = env0();
  const order = [];
  const list = [
    { name: 'guard', cost: 1, dayOf: utcDay, run: async () => { order.push('guard'); throw Object.assign(new Error('ae_failed'), { reason: 'status 500' }); } },
    { name: 'rollup', cost: 1, run: async () => { order.push('rollup'); return { rows: 12 }; } },
    { name: 'engage', cost: 1, run: async () => { order.push('engage'); throw new Error(`boom with ${TOKEN} inside`); } },
    { name: 'last', cost: 1, run: async () => { order.push('last'); } },
  ];
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let r;
  try {
    r = await runCron(env, ctx, NOW, list);
  } finally {
    console.error = orig;
  }
  assert.deepEqual(order, ['guard', 'rollup', 'engage', 'last']);
  assert.deepEqual(r.ran, ['rollup', 'last']);
  assert.deepEqual(r.failed.map((f) => f.name), ['guard', 'engage']);
  const rows = await jobs(env);
  const by = Object.fromEntries(rows.map((x) => [x.job, x]));
  assert.equal(by.guard.status, 'failed');
  assert.equal(by.guard.error, 'ae_failed (status 500)');
  assert.equal(by.guard.day, '2026-12-13'); // the UTC day
  assert.equal(by.rollup.status, 'done');
  assert.equal(by.rollup.rows, 12);
  assert.equal(by.rollup.error, null);
  assert.equal(by.engage.status, 'failed');
  assert.equal(by.engage.error, 'boom with [secret] inside');
  for (const l of logged) assert.ok(!l.includes(TOKEN), 'the token is never logged');
  assert.ok(logged.some((l) => l.includes('guard') && l.includes('ae_failed')), 'a failure is logged, not swallowed');
  // a second failure counts a try and keeps the old rows; a success clears the error
  await recordJob(env, 'rollup', by.rollup.day, 'failed', { error: 'x', at: NOW + 1 });
  await recordJob(env, 'guard', '2026-12-13', 'done', { rows: 1, at: NOW + 2 });
  const again = Object.fromEntries((await jobs(env)).map((x) => [x.job, x]));
  assert.equal(again.rollup.tries, 2);
  assert.equal(again.rollup.rows, 12);
  assert.equal(again.guard.status, 'done');
  assert.equal(again.guard.error, null);
  assert.equal(again.guard.tries, 2);
});

test('cms stats: the default jobs run in the order guard, rollup, engage; unbuilt ones are skipped', async () => {
  assert.deepEqual(JOBS.slice(0, 3).map((j) => j.name), ['guard', 'rollup', 'engage']);
  // as index.js runs them (Task A8 wiring): withRollupJobs(JOBS), with the engage Worker's origin and token set
  const EORIGIN = 'https://engage.example.com';
  const ae = fakeAe([]);
  const engage = {
    fetch: async (url) => {
      const day = new URL(url).searchParams.get('day');
      return Response.json({ source: 'engage', day, tz: 'Africa/Dar_es_Salaam', comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } });
    },
  };
  const CLOUDFLARE = { fetch: (url, init) => (String(url).startsWith(EORIGIN) ? engage.fetch(url, init) : ae.fetch(url, init)) };
  // the guard reads the live content/stats-rate.json from GitHub (Task A8 fix round)
  const GITHUB = new FakeGitHub({ files: new Map([['content/stats-rate.json', '{ "rate": 1, "set": "2026-12-09", "reason": "start" }\n'], ['site.config.json', '{"stats":{"budget":50000}}']]) });
  resetTokenCache();
  const GH = { GITHUB, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const env = env0({ CLOUDFLARE, ENGAGE_ORIGIN: EORIGIN, ENGAGE_ADMIN_TOKEN: 'engage-admin-token-0123456789abcdef', ...GH });
  const list = withRollupJobs(JOBS);
  const r = await runCron(env, ctx, NOW, list);
  for (const j of list) {
    if (typeof j.run !== 'function') assert.ok(r.skipped.some((s) => s.name === j.name && s.why === 'not_built'), j.name);
  }
  assert.deepEqual(r.failed, []);
  assert.equal(r.ran[0], 'guard');
});

test('cms stats: the engage job is due once a day, from 01:00 Dar es Salaam, until it is done', async () => {
  const engage = JOBS.find((j) => j.name === 'engage');
  const env = env0();
  const at0030 = Date.parse('2026-12-12T21:30:00Z'); // 00:30 on the 13th, EAT
  const at0115 = Date.parse('2026-12-12T22:15:00Z'); // 01:15
  assert.equal(await engage.due(env, at0030), false);
  assert.equal(await engage.due(env, at0115), true);
  let calls = 0;
  const list = [{ ...engage, run: async (e, now) => { calls++; return { rows: 3, day: engageDayOf(now) }; } }];
  await runCron(env, ctx, at0115, list);
  await runCron(env, ctx, at0115 + 15 * 60e3, list);
  assert.equal(calls, 1);
  const row = (await jobs(env)).find((x) => x.job === 'engage');
  assert.equal(row.day, '2026-12-12');
  assert.equal(row.status, 'done');
  // failed is retried
  const env2 = env0();
  let n = 0;
  const flaky = [{ ...engage, run: async () => { n++; if (n === 1) throw new Error('engage_failed'); return { rows: 1 }; } }];
  await runCron(env2, ctx, at0115, flaky);
  await runCron(env2, ctx, at0115 + 15 * 60e3, flaky);
  await runCron(env2, ctx, at0115 + 30 * 60e3, flaky);
  assert.equal(n, 2);
  const row2 = (await jobs(env2)).find((x) => x.job === 'engage');
  assert.equal(row2.status, 'done');
  assert.equal(row2.tries, 2);
});

test('cms stats: one budget counts fetches AND D1 calls, at most 40; a job that does not fit waits, one that hits the cap is recorded', async () => {
  const ae = fakeAe([point({ kind: 'v', day: '2026-12-12', path: '/' })]);
  const env = env0({ CLOUDFLARE: ae });
  const sql = aeSelect(env, { select: [{ agg: 'n', as: 'n' }], where: [{ col: 'kind', value: 'v' }] });
  let fetches = 0;
  let reads = 0;
  const list = [
    {
      name: 'greedy',
      cost: 1,
      run: async (e) => {
        for (let i = 0; i < 30; i++) { await aeQuery(e, sql); fetches++; }
        for (let i = 0; i < 30; i++) { await e.DB.prepare('SELECT 1 AS x').first(); reads++; }
      },
    },
    { name: 'after', cost: 1, run: async () => {} },
  ];
  const warned = [];
  const orig = [console.error, console.warn];
  console.error = () => {};
  console.warn = (...a) => warned.push(a.join(' '));
  let r;
  try {
    r = await runCron(env, ctx, NOW, list);
  } finally {
    [console.error, console.warn] = orig;
  }
  // the lease took 1; jobs may reach 40 - 2 kept for bookkeeping = 38 in all, so greedy got 37 calls
  assert.equal(fetches, 30);
  assert.equal(reads, 7);
  assert.equal(ae.calls, 30);
  assert.equal(r.subrequests, SUBREQUEST_MAX, 'lease + 37 job calls + the failed row + giving the lease back = 40');
  assert.equal(SUBREQUEST_MAX, 40);
  assert.equal(BOOKKEEPING, 2);
  assert.deepEqual(r.failed.map((f) => f.name), ['greedy']);
  assert.match(r.failed[0].error, /^budget \(38\+1>38\)$/);
  assert.deepEqual(r.skipped, [{ name: 'after', why: 'budget' }]);
  assert.ok(warned.some((w) => w.includes('after') && w.includes('next run')), 'a job that waits is logged');
  const rows = await jobs(env);
  assert.equal(rows.find((x) => x.job === 'greedy').status, 'failed');
  assert.equal(rows.find((x) => x.job === 'greedy').error, 'budget (38+1>38)');
  assert.equal(rows.find((x) => x.job === 'after'), undefined, 'a waiting job is not recorded as failed');
  assert.equal(await env.DB.prepare('SELECT 1 FROM st_lock').first(), null, 'the lease was given back within the cap');

  // a D1 batch is one call
  const env3 = env0();
  let leftAfter = null;
  const r3 = await runCron(env3, ctx, NOW, [{
    name: 'batcher',
    cost: 1,
    run: async (e) => {
      const before = e.STATS_SUBREQ.left();
      await e.DB.batch([1, 2, 3, 4, 5].map((i) => e.DB.prepare("INSERT INTO st_hour (day, hour, views) VALUES ('2026-12-12', ?, 1)").bind(i)));
      leftAfter = before - e.STATS_SUBREQ.left();
      return { rows: 5 };
    },
  }]);
  assert.equal(leftAfter, 1);
  assert.equal((await env3.DB.prepare('SELECT COUNT(*) AS n FROM st_hour').first()).n, 5);
  assert.equal(r3.subrequests, 4, 'lease + batch + done row + giving the lease back');

  // costs: a job needing more than is left waits, one that fits runs
  const env2 = env0({ CLOUDFLARE: fakeAe([]) });
  const ran = [];
  console.warn = () => {};
  let r2;
  try {
    r2 = await runCron(env2, ctx, NOW, [
      { name: 'thirty', cost: 30, run: async (e) => { for (let i = 0; i < 30; i++) await aeQuery(e, sql); ran.push('thirty'); } },
      { name: 'seven', cost: 7, run: async () => ran.push('seven') },
      { name: 'six', cost: 6, run: async (e) => { assert.equal(e.STATS_SUBREQ.left(), 6); ran.push('six'); } },
    ]);
  } finally {
    console.warn = orig[1];
  }
  // lease 1 + 30 + done row 1 = 32 used; 40 - 2 - 32 = 6 left for jobs
  assert.deepEqual(ran, ['thirty', 'six']);
  assert.deepEqual(r2.skipped, [{ name: 'seven', why: 'budget' }]);
  const r4 = await runCron(env2, ctx, NOW + 15 * 60e3, [{ name: 'seven', cost: 7, run: async () => {} }]);
  assert.deepEqual(r4.ran, ['seven'], 'a fresh run has a fresh budget');
});

test('cms stats: GitHub requests and counted D1 calls stop at the cap', async () => {
  const b = subrequestBudget(2, 0);
  const env = { STATS_SUBREQ: b, GITHUB: { fetch: async () => new Response('{}') } };
  await ghFetch(env, 'https://api.github.com/x', {});
  await ghFetch(env, 'https://api.github.com/x', {});
  assert.throws(() => ghFetch(env, 'https://api.github.com/x', {}), /budget/);
  assert.equal(b.used, 2);
  await ghFetch({ GITHUB: { fetch: async () => new Response('{}') } }, 'https://api.github.com/x', {}); // outside a run
  const b2 = subrequestBudget(3, 1);
  const db = countedDb(makeEnv().DB, (n) => b2.spend(n));
  await db.prepare('SELECT 1').first();
  await db.prepare('SELECT 1').all();
  assert.throws(() => db.prepare('SELECT 1').run(), /budget/);
  b2.spendBookkeeping();
  assert.equal(b2.used, 3);
  assert.throws(() => b2.spendBookkeeping(), /budget/);
});

test('cms stats: the Worker exports scheduled(), which runs the cron on the scheduled time', async () => {
  assert.equal(typeof worker.scheduled, 'function');
  const env = env0();
  const pending = [];
  await worker.scheduled({ scheduledTime: NOW, cron: '*/15 * * * *' }, env, { waitUntil: (p) => pending.push(p) });
  assert.equal(pending.length, 1);
  const r = await pending[0];
  assert.ok(Array.isArray(r.ran) && Array.isArray(r.skipped));
  assert.equal(await env.DB.prepare('SELECT 1 FROM st_lock').first(), null);
});

// ---------------- AE SQL builder ----------------

test('cms stats: aeSelect writes one whitelisted SELECT and counts with SUM(_sample_interval)', () => {
  const env = env0();
  const sql = aeSelect(env, {
    select: [{ col: 'path' }, { agg: 'n', as: 'views' }, { agg: 'weighted', as: 'views_est' }, { agg: 'distinct', col: 'visitor', as: 'visitors' }, { agg: 'max', col: 'rate', as: 'rate_max' }],
    where: [{ col: 'kind', value: 'v' }, { col: 'day', value: '2026-12-12' }, { col: 'visitor', op: '!=', value: '' }, { col: 'rate', op: '>', value: 1 }],
    since: Date.parse('2026-12-11T00:00:00Z'),
    until: Date.parse('2026-12-14T00:00:00Z'),
    groupBy: true,
    orderBy: [{ by: 'views', dir: 'DESC' }],
    limit: 600,
  });
  assert.equal(sql,
    "SELECT blob2 AS path, SUM(_sample_interval) AS views, SUM(_sample_interval * double1) AS views_est, COUNT(DISTINCT blob15) AS visitors, MAX(double1) AS rate_max " +
    "FROM mayobe_hits WHERE index1 = 'v' AND blob1 = '2026-12-12' AND blob15 != '' AND double1 > 1 " +
    'AND timestamp >= toDateTime(1796947200) AND timestamp < toDateTime(1797206400) GROUP BY blob2 ORDER BY views DESC LIMIT 600 FORMAT JSON');
  assert.ok(parse(sql), 'the fake understands what the builder writes');
  assert.equal(COLUMNS.visitor, 'blob15');
  assert.equal(COLUMNS.rate, 'double1');
  assert.equal(COLUMNS.hour, 'double2');
  assert.equal(COLUMNS.kind, 'index1');
});

test('cms stats: hostile input never reaches a query: the SQL sent holds no quote or backslash from any value', async () => {
  const env = env0();
  const ok = { select: [{ agg: 'n', as: 'n' }], where: [{ col: 'kind', value: 'v' }] };
  // the shape of the query: closed whitelist
  const badShape = [
    { ...ok, select: [{ col: 'blob2; DROP TABLE x' }] },
    { ...ok, select: [{ col: 'path', as: 'p FROM x --' }] },
    { ...ok, select: [{ col: 'path', as: 'blob1' }] },
    { ...ok, select: [{ agg: 'n', as: 'timestamp' }] },
    { ...ok, select: [{ agg: 'n', as: 'select' }] },
    { ...ok, select: [{ agg: 'SUM(1)', as: 'n' }] },
    { ...ok, select: [{ agg: 'max', col: 'path', as: 'm' }] },
    { ...ok, where: [{ col: 'path', op: 'OR 1=1 --', value: '/' }] },
    { ...ok, where: [{ col: '1=1 OR blob1', value: '/' }] },
    { ...ok, where: [{ col: 'day', value: "2026-12-12' OR '1'='1" }] },
    { ...ok, where: [{ col: 'kind', value: 'z' }] },
    { ...ok, where: [{ col: 'rate', value: '1 OR 1=1' }] },
    { ...ok, where: [] },
    { ...ok, orderBy: [{ by: 'n; DROP', dir: 'DESC' }] },
    { ...ok, orderBy: [{ by: 'n', dir: 'DESC, (SELECT 1)' }] },
    { ...ok, limit: '10; --' },
    { ...ok, limit: 1e9 },
    { ...ok, since: '0 OR 1=1' },
    { select: [{ col: 'path' }, { agg: 'n', as: 'n' }], where: ok.where },
    { ...ok, select: [{ agg: 'n', as: 'n' }, { agg: 'weighted', as: 'n' }] },
    { ...ok, select: [{ col: 'constructor' }] },
    { ...ok, where: [{ col: '__proto__', value: 'x' }] },
  ];
  for (const q of badShape) assert.throws(() => aeSelect(env, q), /ae_bad_query/, JSON.stringify(q));
  assert.throws(() => aeSelect({ ...env, STATS_DATASET: 'mayobe_hits; DROP' }, ok), /ae_bad_query/);

  // values: refused with a typed error (the caller skips the value), whatever the column
  const hostile = [
    "' OR 1=1 --",
    "\\' ; DROP TABLE x",
    "a\\'b",
    "a''b",
    'a"b',
    'a’b', 'a‘b', 'a“b', 'a”b', 'aʼb', 'a＇b',
    'a;b', 'a#b', 'a--b', 'a/*b', 'a*/b',
    'a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u007fb',
    'x'.repeat(201),
    "necta' UNION SELECT blob15 FROM mayobe_hits --",
  ];
  const sent = [];
  const ae = fakeAe([]);
  const spy = { fetch: (url, init) => { sent.push(String(init.body)); return ae.fetch(url, init); } };
  const e2 = env0({ CLOUDFLARE: spy });
  for (const col of ['path', 'ref', 'event_key', 'utm_campaign', 'city', 'channel']) {
    for (const v of hostile) {
      let err = null;
      try {
        await aeQuery(e2, aeSelect(e2, { ...ok, where: [{ col, value: v }] }));
      } catch (x) {
        err = x;
      }
      assert.ok(err && isRefusedValue(err) && err.message === 'ae_value_refused', `${col}: ${JSON.stringify(v)}`);
    }
  }
  assert.equal(sent.length, 0, 'no refused value led to a request');
  assert.throws(() => sqlString("it's"), (e) => isRefusedValue(e));
  assert.throws(() => sqlString(null), (e) => isRefusedValue(e));
  assert.throws(() => sqlString('/a%27b', 'path'), (e) => isRefusedValue(e), 'a percent-encoded path is skipped');
  assert.throws(() => sqlString('/a b', 'path'), (e) => isRefusedValue(e));

  // accepted values go out exactly as given, between plain quotes, and the whole SQL has no backslash or double quote
  const good = [
    ['path', '/post/educational/results/necta-csee-results-2025/'],
    ['path', '/'],
    ['ref', '(app) com.whatsapp'],
    ['event_key', 'matokeo ya kidato cha nne'],
    ['event_key', 'csee-2024'],
    ['event_key', 'kiswahili: sarufi, insha?'],
    ['city', 'Dar es Salaam'],
    ['city', 'Zürich'],
    ['utm_campaign', 'blog_move'],
  ];
  for (const [col, v] of good) {
    await aeQuery(e2, aeSelect(e2, { ...ok, where: [{ col, value: v }, { col: 'visitor', op: '!=', value: '' }] }));
    const s = sent.at(-1);
    assert.ok(s.includes(` = '${v}'`), s);
    assert.doesNotMatch(s, /[\\"‘’;#]|--|\/\*/, s);
    assert.equal((s.match(/'/g) || []).length, 4, 'two plain literals, nothing else quoted');
  }

  // aeQuery refuses SQL that is not one plain SELECT, before any request
  const before = sent.length;
  for (const s of [
    'DELETE FROM mayobe_hits',
    "SELECT 1 FROM mayobe_hits WHERE blob1 = '' ; SELECT 2",
    'SELECT 1 FROM mayobe_hits -- x',
    'SELECT 1 /* x */ FROM mayobe_hits',
    "SELECT 1 FROM mayobe_hits WHERE blob1 = 'open",
    "SELECT 1 FROM mayobe_hits WHERE blob2 = 'a\\' OR 1=1 OR blob2 = ''",
    'SELECT 1 FROM mayobe_hits WHERE blob2 = "a"',
    "SELECT 1 FROM mayobe_hits WHERE blob2 = 'a\u0000'",
    ' SELECT 1',
    42,
  ]) await assert.rejects(aeQuery(e2, s), /ae_bad_query/, String(s));
  assert.equal(sent.length, before);
});

test('cms stats: aeQuery posts the SQL with the token and returns rows with numbers as numbers', async () => {
  const day = '2026-12-12';
  const ae = fakeAe([
    point({ kind: 'v', day, path: '/', visitor: 'h1', hour: 9 }),
    point({ kind: 'v', day, path: '/', visitor: 'h2', hour: 9 }),
    point({ kind: 'v', day, path: '/post/a/', visitor: 'h1', hour: 10 }),
    point({ kind: 'v', day, path: '/post/a/', rate: 4, hour: 22 }),
    point({ kind: 'v', day, path: '/post/a/', rate: 4, hour: 22 }),
    point({ kind: 'v', day: '2026-12-11', path: '/', visitor: 'h9' }),
    point({ kind: 'x', day, path: '/', event: 'bot_ua' }),
    point({ kind: 'v', day, path: '/', visitor: 'h3', sample: 3 }), // AE's own sampling: stands for 3 points
  ]);
  const env = env0({ CLOUDFLARE: ae });
  const rows = await aeQuery(env, aeSelect(env, {
    select: [{ col: 'path' }, { agg: 'n', as: 'n' }, { agg: 'weighted', as: 'est' }, { agg: 'distinct', col: 'visitor', as: 'visitors' }],
    where: [{ col: 'kind', value: 'v' }, { col: 'day', value: day }],
    groupBy: true,
    orderBy: [{ by: 'n', dir: 'DESC' }],
  }));
  assert.deepEqual(rows, [
    { path: '/', n: 5, est: 5, visitors: 3 },
    { path: '/post/a/', n: 3, est: 9, visitors: 2 },
  ]);
  assert.equal(ae.auth, `Bearer ${TOKEN}`);
  assert.equal(ae.queries.length, 1);
  // an empty dataset: [] for grouped queries, one row of zeros for a plain total
  const none = fakeAe([]);
  const e2 = env0({ CLOUDFLARE: none });
  assert.deepEqual(await aeQuery(e2, aeSelect(e2, { select: [{ col: 'path' }, { agg: 'n', as: 'n' }], where: [{ col: 'kind', value: 'v' }], groupBy: true })), []);
  assert.deepEqual(await aeQuery(e2, aeSelect(e2, { select: [{ agg: 'n', as: 'n' }], where: [{ col: 'kind', value: 'v' }] })), [{ n: 0 }]);
  // time window
  const since = Date.parse('2026-12-12T00:00:00Z');
  const inWindow = await aeQuery(env, aeSelect(env, { select: [{ agg: 'n', as: 'n' }], where: [{ col: 'kind', value: 'v' }], since, until: since + 86_400_000 }));
  // hour 0 in Dar es Salaam is 21:30 UTC the day before: the two hour-0 view points fall outside the UTC day
  assert.equal(inWindow[0].n, 5, 'view points whose timestamp falls on the UTC day 2026-12-12');
});

test('cms stats: aeQuery errors carry a fixed id and never the token', async () => {
  const sql = "SELECT SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' FORMAT JSON";
  for (const [fail, reason] of [[500, 'status 500'], [401, 'status 401'], [422, 'status 422'], ['network', 'network'], ['bad_json', 'bad_json'], ['timeout', 'timeout']]) {
    const ae = fakeAe([]);
    ae.fail = fail;
    const env = env0({ CLOUDFLARE: ae, CF_TIMEOUT_MS: 30 });
    const e = await aeQuery(env, sql).then(() => null, (x) => x);
    assert.ok(e, String(fail));
    assert.equal(e.message, 'ae_failed');
    assert.equal(e.reason, reason);
    assert.ok(!JSON.stringify({ m: e.message, r: e.reason, s: String(e.stack) }).includes(TOKEN));
  }
  // not configured: no request at all
  for (const over of [{ CF_API_TOKEN: undefined }, { CF_ACCOUNT_ID: undefined }, { CF_ACCOUNT_ID: '../../user' }, { CF_API_TOKEN: 'a b' }]) {
    const ae = fakeAe([]);
    const e = await aeQuery(env0({ CLOUDFLARE: ae, ...over }), sql).then(() => null, (x) => x);
    assert.equal(e.message, 'ae_failed');
    assert.equal(e.reason, 'not_configured');
    assert.equal(ae.calls, 0);
  }
  // an unknown dataset is a refusal of the API, not an empty answer
  const ae = fakeAe([], { dataset: 'other' });
  await assert.rejects(aeQuery(env0({ CLOUDFLARE: ae }), sql), (e) => e.message === 'ae_failed' && e.reason === 'status 422');
});

test('cms stats: the request goes to the account SQL endpoint with a 10 s timeout and a counted subrequest', async () => {
  const seen = [];
  const b = subrequestBudget(3, 0);
  const env = { CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, STATS_SUBREQ: b, CLOUDFLARE: { fetch: async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ meta: [], data: [] }), { status: 200 }); } } };
  await aeQuery(env, "SELECT SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' FORMAT JSON");
  assert.equal(seen[0].url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/analytics_engine/sql`);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.ok(seen[0].init.signal instanceof AbortSignal);
  assert.equal(b.used, 1);
  b.used = 3;
  await assert.rejects(cfFetchText(env, 'https://api.cloudflare.com/x', {}, 'ae_failed'), /budget/);
  assert.equal(seen.length, 1, 'counted before it is sent: no budget, no request');

  // the timeout covers the body too
  const stall = {
    CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, CF_TIMEOUT_MS: 30,
    CLOUDFLARE: { fetch: async () => new Response(new ReadableStream({ start() {} }), { status: 200 }) },
  };
  const t0 = Date.now();
  const e = await aeQuery(stall, "SELECT SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' FORMAT JSON").then(() => null, (x) => x);
  assert.equal(e.message, 'ae_failed');
  assert.equal(e.reason, 'timeout');
  assert.ok(Date.now() - t0 < 2000);

  // a non-200 keeps a short, masked hint of why
  const four = { CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, CLOUDFLARE: { fetch: async () => new Response(`unknown column blob99\n ${'x'.repeat(400)}`, { status: 422 }) } };
  const e4 = await aeQuery(four, "SELECT SUM(_sample_interval) AS n FROM mayobe_hits WHERE index1 = 'v' FORMAT JSON").then(() => null, (x) => x);
  assert.equal(e4.reason, 'status 422');
  assert.ok(e4.detail.startsWith('unknown column blob99'));
  assert.ok(e4.detail.length <= 200 && !/\n/.test(e4.detail));
  assert.match(failureText(e4, four), /^ae_failed \(status 422\): unknown column blob99/);
  assert.equal(failureText(Object.assign(new Error('ae_failed'), { reason: 'status 400', detail: `bad ${TOKEN}` }), { CF_API_TOKEN: TOKEN }), 'ae_failed (status 400): bad [secret]');
});

test('cms stats: accountRequestsToday asks for the UTC day of the account and sums the requests', async () => {
  const ae = fakeAe([], { accountRequests: 61234 });
  const env = env0({ CLOUDFLARE: ae });
  assert.equal(await accountRequestsToday(env, '2026-12-13'), 61234);
  const body = ae.graphql[0];
  assert.deepEqual(body.variables, { accountTag: ACCOUNT, start: '2026-12-13T00:00:00Z', end: '2026-12-14T00:00:00Z' });
  assert.match(body.query, /workersInvocationsAdaptive/);
  assert.match(body.query, /sum \{ requests \}/);
  assert.equal(ae.auth, `Bearer ${TOKEN}`);
  // several groups are added up; no account = 0
  const many = { CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, CLOUDFLARE: { fetch: async () => new Response(JSON.stringify({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 2 } }, { sum: { requests: 3 } }] }] } } })) } };
  assert.equal(await accountRequestsToday(many, '2026-12-13'), 5);
  const empty = { ...many, CLOUDFLARE: { fetch: async () => new Response(JSON.stringify({ data: { viewer: { accounts: [] } } })) } };
  assert.equal(await accountRequestsToday(empty, '2026-12-13'), 0);
  await assert.rejects(accountRequestsToday(env, '2026-13-45'), (e) => e.message === 'cf_failed' && e.reason === 'bad_day');
  await assert.rejects(accountRequestsToday(env, "2026-12-13' }"), /cf_failed/);
});

test('cms stats: cfGraphql fails with cf_failed on a non-200, GraphQL errors or a bad body', async () => {
  const mk = (res) => ({ CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN, CLOUDFLARE: { fetch: async () => res() } });
  const cases = [
    [() => new Response('x', { status: 403 }), 'status 403'],
    [() => new Response(JSON.stringify({ data: null, errors: [{ message: `bad token ${TOKEN}` }] })), 'graphql'],
    [() => new Response('<html>'), 'bad_json'],
    [() => new Response(JSON.stringify({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 'many' } }] }] } } })), 'bad_number'],
  ];
  for (const [res, reason] of cases) {
    const e = await accountRequestsToday(mk(res), '2026-12-13').then(() => null, (x) => x);
    assert.equal(e.message, 'cf_failed');
    assert.equal(e.reason, reason);
    assert.ok(!String(e.stack).includes(TOKEN));
  }
  const e = await cfGraphql({ CF_ACCOUNT_ID: ACCOUNT }, '{ viewer { zones { x } } }').then(() => null, (x) => x);
  assert.equal(e.reason, 'not_configured');
});

// ---------------- config ----------------

test('cms stats: wrangler.jsonc has the 15-minute cron, the stats vars and names the secrets only in a comment', () => {
  const src = fs.readFileSync(new URL('../../cms-worker/wrangler.jsonc', import.meta.url), 'utf8');
  const jsonc = src.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
  const cfg = JSON.parse(jsonc);
  assert.deepEqual(cfg.triggers, { crons: ['*/15 * * * *'] });
  assert.equal(cfg.vars.STATS_DATASET, 'mayobe_hits');
  assert.equal(cfg.vars.ENGAGE_ORIGIN, 'https://mayobe-engage.mattmclean763.workers.dev');
  assert.ok('CF_ACCOUNT_ID' in cfg.vars);
  assert.ok(!('CF_API_TOKEN' in cfg.vars) && !('ENGAGE_ADMIN_TOKEN' in cfg.vars));
  assert.match(src, /\/\/\s+CF_API_TOKEN/);
  assert.match(src, /\/\/\s+ENGAGE_ADMIN_TOKEN/);
});
