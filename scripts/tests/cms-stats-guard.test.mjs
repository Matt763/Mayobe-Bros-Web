// CMS Worker stats (Task A8): the budget guard. decideRate's ladder (70% / 85% / 95% of the counter's share, or the
// account at 85,000), never raising the rate during a UTC day, back to 1 at the first run of a new UTC day; runGuard's
// guarded system commit of content/stats-rate.json (alone, at most 4 a UTC day), its fail-safe on a failed reading or
// commit; and the cron wiring (guard first, then rollup, engage, engage_catchup; one failure never stops the next).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import worker from '../../cms-worker/src/index.js';
import { makeEnv } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { fakeAe, point, ACCOUNT } from '../../cms-worker/test/fake-ae.mjs';
import { decideRate, runGuard, resetGuardCache, shareOf, accountOffOf, ACCOUNT_OFF, DEFAULT_SHARE, MAX_COMMITS_PER_DAY } from '../../cms-worker/src/stats/guard.js';
import { guardChange, guardSystemChange, STATS_RATE_PATH } from '../../cms-worker/src/guards.js';
import { systemCommit, SYSTEM_TRAILER } from '../../cms-worker/src/publish.js';
import { runCron, JOBS } from '../../cms-worker/src/stats/cron.js';
import { withRollupJobs } from '../../cms-worker/src/stats/rollup.js';
import { withGscJobs } from '../../cms-worker/src/stats/gsc.js';
import { withCwaJobs } from '../../cms-worker/src/stats/cwa.js';
import { withCwaDimsJobs } from '../../cms-worker/src/stats/cwa-dims.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { statsSetting } from '../../scripts/lib/render.mjs';

const TOKEN = 'cf-test-token-abcdefghijklmnop0123456789';
const EORIGIN = 'https://engage.example.com';
const ETOKEN = 'engage-admin-token-0123456789abcdef';
const ctx = { waitUntil() {}, passThroughOnException() {} };
const AT = (iso) => Date.parse(iso);
const NOON = AT('2026-12-13T12:00:00Z');
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
// the real settings with a fixed share, so the steps below (35,000 and 42,500) do not move when the owner changes the share
const REAL_CONFIG = fs.readFileSync(new URL('../../site.config.json', import.meta.url), 'utf8').replace(/"budget": \d+/, '"budget": 50000');
// a fixed starting file: the real one is rewritten all day by the guard itself, so a test must never start from it
const RATE_TEXT = '{ "rate": 1, "set": "2026-12-09", "reason": "start" }\n';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const enc = (o) => b64(JSON.stringify(o));
const all = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).all().then((r) => r.results.map((x) => ({ ...x })));

// counter = AE points since 00:00 UTC (a point with sample n counts n), account = the GraphQL answer.
function setup({ counter = 0, account = 0, config = REAL_CONFIG, cf = null, live = null, ...over } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetGuardCache();
  const day = new Date((over.now ?? NOON)).toISOString().slice(0, 10);
  const rows = counter ? [point({ kind: 'v', day, path: '/', sample: counter, timestamp: AT(`${day}T00:30:00Z`) })] : [];
  const ae = fakeAe(rows, { accountRequests: account });
  const fake = new FakeGitHub({ files: new Map([
    ['content/categories.json', '[]'],
    ['site.config.json', config],
    ['content/stats-rate.json', live ? `${JSON.stringify(live)}\n` : RATE_TEXT],
    ['data/search.json', '[]'],
  ]) });
  const env = makeEnv({
    CLOUDFLARE: cf ? cf(ae) : ae,
    CF_ACCOUNT_ID: ACCOUNT,
    CF_API_TOKEN: TOKEN,
    STATS_DATASET: 'mayobe_hits',
    GITHUB: fake,
    GH_APP_ID: '123456',
    GH_INSTALLATION_ID: '987',
    GH_APP_KEY: PEM,
    ...over,
  });
  return { env, ae, fake };
}
const rateLog = (env) => all(env, 'SELECT utc_day, rate, reason, commit_oid FROM st_rate_log ORDER BY at, rowid');
const committed = (env, at, rate, oid = 'f'.repeat(40)) =>
  env.DB.prepare('INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, ?, ?, ?)')
    .bind(at, new Date(at).toISOString().slice(0, 10), rate, 'seeded', oid).run();
const decodeAdd = (a) => Buffer.from(a.contents, 'base64').toString('utf8');

// ---------------- decideRate (Step 1 cases, verbatim) ----------------

test('guard: decideRate gives 1 at 34,999, 2 at 35,000, 4 at 42,500 and above', () => {
  const base = { account: 1000, share: 50000, current: 1, utcHour: 12 };
  assert.equal(decideRate({ ...base, counter: 34999 }).rate, 1);
  assert.equal(decideRate({ ...base, counter: 35000 }).rate, 2);
  assert.equal(decideRate({ ...base, counter: 42500 }).rate, 4);
  assert.equal(decideRate({ ...base, counter: 47500 }).rate, 4);
  assert.match(decideRate({ ...base, counter: 35000 }).reason, /70%/);
  assert.match(decideRate({ ...base, counter: 42500 }).reason, /85%/);
  assert.match(decideRate({ ...base, counter: 47500 }).reason, /85%/);
});

test('guard: decideRate gives 0 when the account is at 85,000 and the counter at 1,000', () => {
  const r = decideRate({ counter: 1000, account: 85000, share: 50000, current: 1, utcHour: 12 });
  assert.equal(r.rate, 0);
  assert.match(r.reason, /85,000/);
  assert.equal(decideRate({ counter: 1000, account: 84999, share: 50000, current: 1, utcHour: 12 }).rate, 1);
});

test('guard: decideRate never raises the rate later in the same UTC day (current 4, counter 20,000 stays 4)', () => {
  const r = decideRate({ counter: 20000, account: 30000, share: 50000, current: 4, utcHour: 15 });
  assert.equal(r.rate, 4);
  assert.equal(decideRate({ counter: 0, account: 0, share: 50000, current: 0, utcHour: 23 }).rate, 0);
  assert.equal(decideRate({ counter: 42500, account: 0, share: 50000, current: 2, utcHour: 15 }).rate, 4); // lowering is fine
  assert.equal(decideRate({ counter: 20000, account: 0, share: 50000, current: 4, utcHour: 0, sameDay: true }).rate, 4);
});

test('guard: decideRate at the first run after 00:00 UTC with current 2 gives 1', () => {
  const r = decideRate({ counter: 10, account: 40, share: 50000, current: 2, utcHour: 0 });
  assert.equal(r.rate, 1);
  assert.match(r.reason, /new UTC day/);
  // a new day follows the usage, not yesterday's rate
  assert.equal(decideRate({ counter: 36000, account: 0, share: 50000, current: 0, utcHour: 9, sameDay: false }).rate, 2);
});

test('guard: decideRate refuses nonsense input', () => {
  assert.throws(() => decideRate({ counter: -1, account: 0, share: 50000, current: 1, utcHour: 1 }));
  assert.throws(() => decideRate({ counter: 1, account: 0, share: 0, current: 1, utcHour: 1 }));
  assert.throws(() => decideRate({ counter: 1, account: 0, share: 50000, current: 3, utcHour: 1 }));
  assert.equal(DEFAULT_SHARE, 50000);
  assert.equal(MAX_COMMITS_PER_DAY, 4);
});

// ---------------- the commit guard ----------------

test('guard: the system allowance is content/stats-rate.json alone; with any other path it is refused', () => {
  const good = { path: STATS_RATE_PATH, contents: enc({ rate: 2, set: '2026-12-13', reason: 'counter 35,000' }) };
  assert.equal(STATS_RATE_PATH, 'content/stats-rate.json');
  guardSystemChange([good], []); // passes
  // every near miss carries a VALID rate body, so only the path check can refuse it
  const body = good.contents;
  const nearMisses = [
    'content/stats-rate.json.bak', 'content/Stats-rate.json', 'Content/stats-rate.json', './content/stats-rate.json',
    'content/../content/stats-rate.json', 'content/stats-rate.json/', 'content//stats-rate.json', 'content/other.json',
    'content/%2e/stats-rate.json', 'content/%73tats-rate.json', 'content%2fstats-rate.json', 'content/stats‐rate.json',
    'content/stats-rаte.json', '/content/stats-rate.json', 'content/stats-rate.json ', ' content/stats-rate.json',
    'content/stats-rate.JSON', 'content/posts/stats-rate.json', 'stats-rate.json', 'content/stats-rate.json\u0000',
    'content/posts/a.md', 'site.config.json', 'assets/posts/a.webp', 'js/stats.js', 'data/stats.json',
  ];
  for (const p of nearMisses) {
    assert.throws(() => guardSystemChange([{ path: p, contents: body }], []), /blocked/, JSON.stringify(p));
    assert.throws(() => guardSystemChange([good, { path: p, contents: body }], []), /blocked/, JSON.stringify(p));
    assert.throws(() => guardSystemChange([{ path: p, contents: body }, good], []), /blocked/, JSON.stringify(p));
  }
  assert.throws(() => guardSystemChange([good, good], []), /blocked/);
  assert.throws(() => guardSystemChange([good], ['content/posts/a.md']), /blocked/);
  assert.throws(() => guardSystemChange([], [STATS_RATE_PATH]), /blocked/);
  assert.throws(() => guardSystemChange([], []), /blocked/);
  // the file must be the A5 shape
  for (const bad of [{ rate: 3, set: '2026-12-13', reason: 'x' }, { rate: 1, set: '13/12/2026', reason: 'x' }, { rate: 1, set: '2026-12-13' },
    { rate: 1, set: '2026-12-13', reason: 'x', extra: 1 }, { rate: '1', set: '2026-12-13', reason: 'x' }]) {
    assert.throws(() => guardSystemChange([{ path: STATS_RATE_PATH, contents: enc(bad) }], []), /blocked/, JSON.stringify(bad));
  }
  assert.throws(() => guardSystemChange([{ path: STATS_RATE_PATH, contents: b64('not json') }], []), /blocked/);
});

test('guard: the user publish guard still refuses the rate file', () => {
  const add = { path: STATS_RATE_PATH, contents: enc({ rate: 1, set: '2026-12-13', reason: 'x' }) };
  assert.throws(() => guardChange([add], [], { siteConfig: REAL_CONFIG }), /blocked: content\/stats-rate\.json/);
  assert.throws(() => guardChange([], [STATS_RATE_PATH], {}), /blocked/);
});

test('guard: systemCommit refuses a commit with the rate file plus another path, before any GitHub call', async () => {
  const { env, fake } = setup();
  const good = { path: STATS_RATE_PATH, contents: enc({ rate: 2, set: '2026-12-13', reason: 'x' }) };
  const before = fake.requests.length;
  await assert.rejects(systemCommit(env, { headline: 'x', reason: 'x' }, [good, { path: 'content/posts/a.md', contents: b64('x') }], [], fake.head), /blocked/);
  await assert.rejects(systemCommit(env, { headline: 'x', reason: 'x' }, [{ path: 'site.config.json', contents: b64(REAL_CONFIG) }], [], fake.head), /blocked/);
  assert.equal(fake.requests.length, before);
  assert.equal(fake.commits.length, 0);
});

// ---------------- runGuard ----------------

test('guard: runGuard commits content/stats-rate.json only, with the threshold in the reason, and logs it', async () => {
  const { env, fake } = setup({ counter: 35000, account: 40000 });
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 2);
  assert.equal(fake.commits.length, 1);
  const c = fake.commits[0];
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path), ['content/stats-rate.json']);
  assert.deepEqual(c.fileChanges.deletions, []);
  const file = JSON.parse(decodeAdd(c.fileChanges.additions[0]));
  assert.deepEqual(Object.keys(file), ['rate', 'set', 'reason']);
  assert.equal(file.rate, 2);
  assert.equal(file.set, '2026-12-13');
  assert.match(file.reason, /70%/);
  assert.match(file.reason, /35,000/);
  assert.match(c.message.body, /^Published-by: budget guard \(system\)$/m);
  assert.equal(SYSTEM_TRAILER, 'Published-by: budget guard (system)');
  // the committed file passes the site builder's own check (scripts/lib/render.mjs statsSetting, as build.mjs uses it)
  const s = statsSetting(JSON.parse(REAL_CONFIG).stats, JSON.parse(fake.files.get('content/stats-rate.json')));
  assert.deepEqual(s.errors, []);
  assert.equal(s.rate, 2);
  assert.ok(fake.files.get('content/stats-rate.json').endsWith('\n'));
  const log = await rateLog(env);
  assert.equal(log.length, 1);
  assert.equal(log[0].rate, 2);
  assert.equal(log[0].commit_oid, fake.head);
  assert.match(log[0].reason, /70%/);
  const budget = await all(env, 'SELECT utc_day, counter, account FROM st_budget');
  assert.deepEqual(budget, [{ utc_day: '2026-12-13', counter: 35000, account: 40000 }]);
  const audit = await all(env, "SELECT actor_id, action, target, detail_json FROM audit WHERE action = 'stats.rate'");
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, null);
  assert.equal(audit[0].target, 'content/stats-rate.json');
  const detail = JSON.parse(audit[0].detail_json);
  assert.equal(detail.actor, 'system');
  assert.equal(detail.rate, 2);
  assert.equal(detail.from, 1);
  // the next run with the same usage changes nothing
  const again = await runGuard(env, NOON + 15 * 60e3);
  assert.equal(again.rate, 2);
  assert.equal(fake.commits.length, 1);
  assert.equal((await rateLog(env)).length, 1);
});

test('guard: a run with no change makes 3 outside calls (4 in a cold isolate) and never reads search.json or trees', async () => {
  const { env, ae, fake } = setup({ counter: 1000, account: 2000 });
  const cold = await runCron(env, ctx, NOON, [JOBS.find((j) => j.name === 'guard')]);
  assert.deepEqual(cold.failed, []);
  const coldGh = fake.requests.map((r) => r.op ?? r.url);
  assert.equal(ae.calls, 2); // AE count + GraphQL read
  assert.equal(coldGh.length, 2, JSON.stringify(coldGh)); // installation token + ONE Blobs read (rate file + site.config.json)
  assert.equal(coldGh[1], 'Blobs');
  assert.equal(cold.subrequests, 1 + 5 + 1 + 1); // lease + guard 5 (4 outside + 1 D1 batch) + st_jobs row + lease back
  const gh0 = fake.requests.length;
  const cf0 = ae.calls;
  const warm = await runCron(env, ctx, NOON + 15 * 60e3, [JOBS.find((j) => j.name === 'guard')]);
  const r = await runGuard(env, NOON + 30 * 60e3);
  assert.equal(r.rate, 1);
  assert.equal(warm.subrequests, 1 + 4 + 1 + 1);
  const warmGh = fake.requests.slice(gh0);
  assert.deepEqual(warmGh.map((x) => x.op), ['Blobs', 'Blobs']); // one per run, no token, no config
  assert.ok(warmGh.every((x) => !JSON.stringify(x.body ?? '').includes('site.config.json')));
  assert.ok(fake.requests.every((x) => !String(x.url).includes('search.json') && x.op !== 'Tree' && x.op !== 'Catalog'));
  assert.equal(ae.calls - cf0, 4); // two runs x (AE count + GraphQL read)
  assert.equal(fake.commits.length, 0);
  assert.deepEqual(await rateLog(env), []);
});

test('guard: the share comes from site.config.json stats.budget', async () => {
  const cfg = JSON.parse(REAL_CONFIG);
  cfg.stats.budget = 30000;
  const { env, fake } = setup({ counter: 21000, account: 21000, config: JSON.stringify(cfg, null, 2) });
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 2);
  assert.match(r.reason, /30,000/);
  assert.equal(fake.commits.length, 1);
});

test('guard: a fifth change in one UTC day is not committed and is logged once', async () => {
  const { env, fake } = setup({ counter: 47500, account: 85000, live: { rate: 4, set: '2026-12-13', reason: 'seeded' } });
  const t = AT('2026-12-13T01:00:00Z');
  await committed(env, t, 1);
  await committed(env, t + 1, 2);
  await committed(env, t + 2, 1);
  await committed(env, t + 3, 4);
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 4); // the committed rate stays
  assert.equal(r.waiting, 'limit');
  assert.equal(fake.commits.length, 0);
  let log = await rateLog(env);
  assert.equal(log.length, 5);
  assert.equal(log[4].rate, 0);
  assert.equal(log[4].commit_oid, null);
  assert.match(log[4].reason, /^limit/);
  await runGuard(env, NOON + 15 * 60e3);
  log = await rateLog(env);
  assert.equal(log.length, 5); // logged once, then it waits
  assert.equal(fake.commits.length, 0);
});

test('guard: an AE or GraphQL failure changes nothing and records failed', async () => {
  for (const which of ['ae', 'graphql']) {
    const { env, fake } = setup({
      counter: 47500,
      account: 90000,
      cf: (ae) => ({
        calls: 0,
        fetch(url, init) {
          const isGql = String(url).endsWith('/graphql');
          if ((which === 'graphql') === isGql) return Promise.resolve(new Response('down', { status: 500 }));
          return ae.fetch(url, init);
        },
      }),
    });
    await committed(env, AT('2026-12-13T02:00:00Z'), 2);
    const before = fake.requests.length;
    await assert.rejects(runGuard(env, NOON), /guard_failed/, which);
    assert.equal(fake.requests.length, before, which); // no catalog read, no commit
    assert.deepEqual(await all(env, 'SELECT * FROM st_budget'), [], which);
    assert.equal((await rateLog(env)).length, 1, which);
    const r = await runCron(env, ctx, NOON, [JOBS.find((j) => j.name === 'guard')]);
    assert.deepEqual(r.failed.map((f) => f.name), ['guard'], which);
    const row = await env.DB.prepare("SELECT status, error FROM st_jobs WHERE job = 'guard'").first();
    assert.equal(row.status, 'failed', which);
    assert.match(row.error, /guard_failed/, which);
    assert.ok(!row.error.includes(TOKEN));
    assert.equal(fake.commits.length, 0, which);
  }
});

test('guard: a failed commit is recorded, not retried in the run, and retried by the next run', async () => {
  const { env, fake } = setup({ counter: 47500, account: 85000 });
  const orig = fake.fetch.bind(fake);
  let commitTries = 0;
  let down = true;
  fake.fetch = async (url, init) => {
    if (String(init?.body ?? '').includes('createCommitOnBranch')) {
      commitTries++;
      if (down) return new Response('{"message":"Server Error"}', { status: 502 });
    }
    return orig(url, init);
  };
  await assert.rejects(runGuard(env, NOON), /guard_commit_failed/);
  assert.equal(commitTries, 1, 'one GitHub attempt, no loop');
  assert.equal(fake.commits.length, 0);
  let log = await rateLog(env);
  assert.equal(log.length, 1);
  assert.equal(log[0].rate, 0);
  assert.equal(log[0].commit_oid, null);
  assert.match(log[0].reason, /^failed/);
  // in the cron the failure lands in st_jobs too
  const r0 = await runCron(env, ctx, NOON + 5 * 60e3, [JOBS.find((j) => j.name === 'guard')]);
  assert.deepEqual(r0.failed.map((f) => f.name), ['guard']);
  assert.match(r0.failed[0].error, /guard_commit_failed/);
  assert.equal(commitTries, 2);
  // GitHub is back: the next run commits
  down = false;
  const r = await runGuard(env, NOON + 15 * 60e3);
  assert.equal(r.rate, 0);
  assert.equal(commitTries, 3);
  assert.equal(fake.commits.length, 1);
  log = await rateLog(env);
  assert.equal(log.at(-1).commit_oid, fake.head);
  assert.equal(log.filter((x) => x.commit_oid).length, 1);
});

test('guard: a HeadMoved commit is not retried within the run', async () => {
  const { env, fake } = setup({ counter: 35000, account: 36000 });
  fake.moveHeadOnCommit = 1;
  await assert.rejects(runGuard(env, NOON), /guard_commit_failed/);
  assert.equal(fake.requests.filter((r) => r.op === 'Commit').length, 1);
  assert.equal(fake.commits.length, 0);
  const r = await runGuard(env, NOON + 15 * 60e3);
  assert.equal(r.rate, 2);
  assert.equal(fake.commits.length, 1);
});

test('guard: the first run of a new UTC day puts the rate back to 1 (00:00 UTC, not Dar es Salaam midnight)', async () => {
  const { env, fake } = setup({ counter: 5, account: 50, now: AT('2026-12-14T00:00:00Z'), live: { rate: 4, set: '2026-12-13', reason: 'seeded' } });
  await committed(env, AT('2026-12-13T18:00:00Z'), 4);
  // 21:00 UTC on the 13th is a new Dar es Salaam day but the same UTC day: nothing happens there
  const r0 = await runGuard(env, AT('2026-12-13T21:00:00Z'));
  assert.equal(r0.rate, 4);
  assert.equal(fake.commits.length, 0);
  const r = await runGuard(env, AT('2026-12-14T00:00:00Z'));
  assert.equal(r.rate, 1);
  assert.equal(fake.commits.length, 1);
  const file = JSON.parse(fake.files.get('content/stats-rate.json'));
  assert.deepEqual(file.set, '2026-12-14');
  assert.match(file.reason, /new UTC day/);
  const log = await rateLog(env);
  assert.equal(log.at(-1).utc_day, '2026-12-14');
  // later the same day, still low usage: no further commit
  await runGuard(env, AT('2026-12-14T00:15:00Z'));
  assert.equal(fake.commits.length, 1);
});

test('guard: later in the same UTC day the guard keeps 4 although the counter is lower than its step', async () => {
  const { env, fake } = setup({ counter: 20000, account: 30000, live: { rate: 4, set: '2026-12-13', reason: 'seeded' } });
  await committed(env, AT('2026-12-13T09:00:00Z'), 4);
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 4);
  assert.equal(fake.commits.length, 0);
});

test('guard (I1): a commit that lands while the log update fails is never repeated (20 later runs, zero commits)', async () => {
  const { env, fake } = setup({ counter: 35000, account: 36000 });
  env.DB.raw.exec('DROP TABLE audit'); // the final batch (log update + audit row) now fails, after the commit landed
  await assert.rejects(runGuard(env, NOON), /guard_log_failed/);
  assert.equal(fake.commits.length, 1);
  const log = await rateLog(env);
  assert.equal(log.length, 1);
  assert.match(log[0].reason, /^pending:/); // the intent stays and counts toward the cap
  assert.equal(log[0].rate, 2);
  for (let i = 1; i <= 20; i++) {
    const r = await runGuard(env, NOON + i * 15 * 60e3);
    assert.equal(r.rate, 2);
    assert.ok(!r.drift, `run ${i} reports no drift`);
  }
  assert.equal(fake.commits.length, 1);
  assert.equal((await rateLog(env)).length, 1);
});

test('guard (I1): the cap counts attempts, failed ones included', async () => {
  const { env, fake } = setup({ counter: 47500, account: 48000 });
  const orig = fake.fetch.bind(fake);
  fake.fetch = async (url, init) => (String(init?.body ?? '').includes('createCommitOnBranch') ? new Response('{}', { status: 502 }) : orig(url, init));
  for (let i = 0; i < 6; i++) await runGuard(env, NOON + i * 15 * 60e3).catch(() => {});
  const log = await rateLog(env);
  assert.equal(log.filter((r) => /^failed:/.test(r.reason)).length, MAX_COMMITS_PER_DAY);
  assert.equal(log.filter((r) => /^limit:/.test(r.reason)).length, 1);
});

test('guard (I1): when the file at the head already holds the rate, nothing is committed (noop)', async () => {
  const { env, fake } = setup({ counter: 35000, account: 36000 });
  const orig = fake.fetch.bind(fake);
  let once = true;
  fake.fetch = async (url, init) => {
    // between the branch read and the head read, someone else sets the file to 2
    if (once && String(init?.body ?? '').includes('query Head')) {
      once = false;
      fake.moveHead({ 'content/stats-rate.json': '{ "rate": 2, "set": "2026-12-13", "reason": "by hand" }\n' });
    }
    return orig(url, init);
  };
  const r = await runGuard(env, NOON);
  assert.equal(r.noop, true);
  assert.equal(fake.commits.length, 0);
  const log = await rateLog(env);
  assert.equal(log.length, 1);
  assert.match(log[0].reason, /^noop:/);
});

test('guard (I4): live file set to 1 by hand while the log says 0 -> the guard commits 0 again, once, and logs the drift once', async () => {
  const { env, fake } = setup({ counter: 47600, account: 48000, live: { rate: 1, set: '2026-12-13', reason: 'by hand' } });
  await committed(env, AT('2026-12-13T10:00:00Z'), 0);
  const r = await runGuard(env, NOON);
  assert.equal(r.drift, true);
  assert.equal(r.rate, 0);
  assert.equal(fake.commits.length, 1);
  assert.equal(JSON.parse(fake.files.get('content/stats-rate.json')).rate, 0);
  for (let i = 1; i <= 4; i++) await runGuard(env, NOON + i * 15 * 60e3);
  assert.equal(fake.commits.length, 1);
  const log = await rateLog(env);
  assert.equal(log.filter((x) => /^drift:/.test(x.reason)).length, 1);
  assert.match(log.find((x) => /^drift:/.test(x.reason)).reason, /live file says 1.*log last said 0/);
});

test('guard (I4): a hand edit to 1 below every step is still lowered back within the UTC day; a lower hand edit is kept', async () => {
  const { env, fake } = setup({ counter: 100, account: 200, live: { rate: 1, set: '2026-12-13', reason: 'by hand' } });
  await committed(env, AT('2026-12-13T10:00:00Z'), 4);
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 4);
  assert.equal(fake.commits.length, 1);
  // the owner sets 0 by hand: stricter, so the guard keeps it (and logs the drift)
  const { env: env2, fake: fake2 } = setup({ counter: 100, account: 200, live: { rate: 0, set: '2026-12-13', reason: 'by hand' } });
  await committed(env2, AT('2026-12-13T10:00:00Z'), 2);
  const r2 = await runGuard(env2, NOON);
  assert.equal(r2.rate, 0);
  assert.equal(r2.drift, true);
  assert.equal(fake2.commits.length, 0);
});

const validFile = (fake) => {
  const text = fake.files.get('content/stats-rate.json');
  const s = statsSetting(JSON.parse(REAL_CONFIG).stats, JSON.parse(text));
  assert.deepEqual(s.errors, [], text);
  return s.rate;
};

test('guard (invalid file): with no log row today an invalid file is repaired by one commit of the ladder rate', async () => {
  const { env, fake } = setup({ counter: 10, account: 10 });
  fake.files.set('content/stats-rate.json', 'not json');
  const r = await runGuard(env, NOON);
  assert.equal(r.rate, 1);
  assert.equal(fake.commits.length, 1);
  assert.equal(validFile(fake), 1);
  await runGuard(env, NOON + 15 * 60e3);
  assert.equal(fake.commits.length, 1);
});

for (const [name, setFile] of [
  ['not JSON', (fake) => fake.files.set('content/stats-rate.json', 'not json')],
  ['missing', (fake) => fake.files.delete('content/stats-rate.json')],
  ['rate 3', (fake) => fake.files.set('content/stats-rate.json', '{ "rate": 3, "set": "2026-12-13", "reason": "x" }\n')],
  ['no set or reason', (fake) => fake.files.set('content/stats-rate.json', '{ "rate": 0 }\n')],
]) {
  test(`guard (invalid file, ${name}): with a prior log row today -> exactly one repair commit, a valid file, rate within the ladder`, async () => {
    const { env, fake } = setup({ counter: 36000, account: 37000 });
    await committed(env, AT('2026-12-13T09:00:00Z'), 1);
    setFile(fake);
    for (let i = 0; i < 8; i++) await runGuard(env, NOON + i * 15 * 60e3);
    assert.equal(fake.commits.length, 1);
    assert.equal(validFile(fake), 2); // the ladder for 36,000 of 50,000; never above the day's strictest (1)
    const log = await rateLog(env);
    const inv = log.filter((x) => /^invalid:/.test(x.reason));
    assert.equal(inv.length, 1);
    // a fixed short reason only, never the file's content
    assert.match(inv[0].reason, /^invalid: the live content\/stats-rate\.json is invalid \((the file is missing|the file is not JSON|the file is not a JSON object|"rate" is not 0, 1, 2 or 4|"set" or "reason" is missing or wrong)\); the site build fails until it is repaired$/);
    assert.ok(!log.some((x) => /^drift:/.test(x.reason)), 'an invalid file is not a drift');
    assert.ok(!log.some((x) => /^noop:/.test(x.reason)), 'an invalid file is never a noop');
    assert.match(JSON.parse(fake.files.get('content/stats-rate.json')).reason, /^repair/);
  });
}

test('guard (invalid file): the repair is never above the day\'s strictest logged rate, even when the ladder says 1', async () => {
  const { env, fake } = setup({ counter: 10, account: 10 });
  await committed(env, AT('2026-12-13T09:00:00Z'), 4);
  fake.files.set('content/stats-rate.json', '{}');
  await runGuard(env, NOON);
  assert.equal(fake.commits.length, 1);
  assert.equal(validFile(fake), 4);
});

test('guard (invalid file): an equal-rate repair is still made (the file at the head is invalid, not a noop)', async () => {
  const { env, fake } = setup({ counter: 10, account: 10 });
  await committed(env, AT('2026-12-13T09:00:00Z'), 1);
  fake.files.set('content/stats-rate.json', '{ "rate": 1 }\n'); // rate 1 but no set/reason: the build fails
  await runGuard(env, NOON);
  assert.equal(fake.commits.length, 1);
  assert.equal(validFile(fake), 1);
});

test('guard (invalid file): a file that stays invalid after 4 attempts stops committing and logs the limit once', async () => {
  const { env, fake } = setup({ counter: 10, account: 10 });
  await committed(env, AT('2026-12-13T09:00:00Z'), 1);
  fake.files.set('content/stats-rate.json', 'broken');
  const orig = fake.fetch.bind(fake);
  let commitTries = 0;
  fake.fetch = async (url, init) => {
    const res = await orig(url, init);
    // every guard commit "lands" but the file is broken again right after (e.g. a bad hand push)
    if (String(init?.body ?? '').includes('createCommitOnBranch')) {
      commitTries++;
      fake.moveHead({ 'content/stats-rate.json': 'broken' });
    }
    return res;
  };
  for (let i = 0; i < 10; i++) await runGuard(env, NOON + i * 15 * 60e3).catch(() => {});
  assert.equal(commitTries, MAX_COMMITS_PER_DAY - 1); // the seeded row is the first attempt of the day
  const log = await rateLog(env);
  assert.equal(log.filter((x) => /^limit:/.test(x.reason)).length, 1);
  assert.equal(log.filter((x) => /^invalid:/.test(x.reason)).length, 1);
});

test('guard: the intent row without an id means no commit this run (fail safe, recorded)', async () => {
  const { env, fake } = setup({ counter: 35000, account: 36000 });
  const inner = env.DB;
  env.DB = {
    ...inner,
    batch: inner.batch,
    prepare(sql) {
      const st = inner.prepare(sql);
      if (!/^INSERT INTO st_rate_log/.test(sql)) return st;
      return { ...st, bind: (...a) => { const b = st.bind(...a); return { ...b, run: async () => { await b.run(); return { meta: {} }; } }; } };
    },
  };
  await assert.rejects(runGuard(env, NOON), /guard_commit_failed/);
  assert.equal(fake.commits.length, 0);
  const r = await runCron(env, ctx, NOON + 15 * 60e3, [JOBS.find((j) => j.name === 'guard')]);
  assert.match(r.failed[0].error, /intent row id missing/);
  assert.equal(fake.commits.length, 0);
});

test('guard: a failed share read uses 50,000, is noted once a day, and caps a share above 85,000', async () => {
  const { env, fake } = setup({ counter: 35000, account: 36000, config: 'not json' });
  const r = await runGuard(env, NOON);
  assert.equal(r.shareDefault, true);
  assert.equal(r.rate, 2);
  await runGuard(env, NOON + 2 * 3600e3);
  const notes = (await rateLog(env)).filter((x) => /^note:/.test(x.reason));
  assert.equal(notes.length, 1);
  assert.equal(fake.commits.length, 1);
  assert.equal(shareOf({ stats: { budget: 100000 } }), 85000);
  assert.equal(shareOf({ stats: { budget: 30000 } }), 30000);
  assert.equal(shareOf({ stats: { budget: 0 } }), null);
  assert.match(notes[0].reason, /could not be read/);
});

test('guard: a config without stats.budget says "not set, using default 50,000"', async () => {
  const cfg = JSON.parse(REAL_CONFIG);
  delete cfg.stats.budget;
  const { env } = setup({ counter: 10, account: 10, config: JSON.stringify(cfg) });
  const r = await runGuard(env, NOON);
  assert.equal(r.share, 50000);
  const notes = (await rateLog(env)).filter((x) => /^note:/.test(x.reason));
  assert.equal(notes.length, 1);
  assert.match(notes[0].reason, /not set, using default 50,000/);
  assert.ok(!/could not be read/.test(notes[0].reason));
});

// ---------------- the cron wiring ----------------

function engageFake() {
  return {
    calls: 0,
    async fetch(url) {
      this.calls++;
      const day = new URL(url).searchParams.get('day');
      return Response.json({ source: 'engage', day, tz: 'Africa/Dar_es_Salaam', comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } });
    },
  };
}

test('cron wiring: scheduled() runs guard, rollup, engage, engage_catchup in that order; a failing guard does not stop the rest', async () => {
  const order = [];
  const engage = engageFake();
  const NOW = AT('2026-12-13T06:00:00Z'); // 09:00 in Dar es Salaam: engage is due
  const { env, fake } = setup({
    now: NOW,
    ENGAGE_ORIGIN: EORIGIN,
    ENGAGE_ADMIN_TOKEN: ETOKEN,
    cf: (ae) => ({
      fetch(url, init) {
        const u = String(url);
        if (u.startsWith(EORIGIN)) { order.push('engage'); return engage.fetch(url, init); }
        if (u.endsWith('/graphql')) { order.push('guard:graphql'); return Promise.resolve(new Response('down', { status: 503 })); }
        order.push(order.includes('guard:graphql') ? 'rollup:ae' : 'guard:ae');
        return ae.fetch(url, init);
      },
    }),
  });
  const wired = withCwaDimsJobs(withCwaJobs(withGscJobs(withRollupJobs(JOBS))));
  assert.deepEqual(wired.map((j) => j.name), ['guard', 'rollup', 'engage', 'engage_catchup', 'gsc', 'cwa', 'cwa_dims', 'inspect']);
  for (const j of wired) assert.equal(typeof j.run, 'function', j.name);
  const r = await worker.scheduled({ scheduledTime: NOW }, env, ctx);
  assert.deepEqual(r.failed.map((f) => f.name), ['guard']);
  assert.deepEqual(r.ran, ['rollup', 'engage', 'engage_catchup'].filter((n) => r.ran.includes(n)));
  assert.ok(r.ran.includes('rollup') && r.ran.includes('engage'));
  assert.deepEqual(order.slice(0, 2), ['guard:ae', 'guard:graphql']); // the guard is first
  const firstEngage = order.indexOf('engage');
  assert.ok(firstEngage > order.indexOf('rollup:ae'), 'engage after rollup');
  assert.ok(r.subrequests <= 40);
  // at most one rollup day per run, although 85 days are pending
  const days = await all(env, "SELECT day FROM st_jobs WHERE job = 'rollup' AND status = 'done'");
  assert.equal(days.length, 1);
  assert.equal(fake.commits.length, 0);
});

test('cron wiring: the guard runs first and leaves room for one rollup day even when it commits', async () => {
  const engage = engageFake();
  const NOW = AT('2026-12-13T06:00:00Z');
  const { env, fake } = setup({
    now: NOW,
    counter: 47500,
    account: 48000,
    ENGAGE_ORIGIN: EORIGIN,
    ENGAGE_ADMIN_TOKEN: ETOKEN,
    cf: (ae) => ({ fetch: (url, init) => (String(url).startsWith(EORIGIN) ? engage.fetch(url, init) : ae.fetch(url, init)) }),
  });
  const r = await worker.scheduled({ scheduledTime: NOW }, env, ctx);
  assert.equal(r.ran[0], 'guard');
  assert.deepEqual(r.failed, []);
  assert.ok(r.ran.includes('rollup'));
  assert.equal(fake.commits.length, 1);
  const days = await all(env, "SELECT day FROM st_jobs WHERE job = 'rollup' AND status = 'done'");
  assert.equal(days.length, 1);
  assert.ok(r.subrequests <= 40);
  // every job either ran or was skipped by the cost check (logged, waits for the next run); none was cut off mid-way
  for (const name of ['guard', 'rollup', 'engage', 'engage_catchup']) {
    assert.ok(r.ran.includes(name) || r.skipped.some((s) => s.name === name && ['budget', 'not_due'].includes(s.why)), `${name}: ${JSON.stringify(r)}`);
  }
  assert.ok(!r.failed.some((f) => /budget/.test(f.error)));
});

test('cron wiring: index.js wires withCwaDimsJobs(withCwaJobs(withGscJobs(withRollupJobs(JOBS)))) and cron.js wires the guard', () => {
  const idx = fs.readFileSync(new URL('../../cms-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(idx, /runCron\(env, ctx, .*, withCwaDimsJobs\(withCwaJobs\(withGscJobs\(withRollupJobs\(JOBS\)\)\)\)\)/);
  assert.equal(typeof JOBS.find((j) => j.name === 'guard').run, 'function');
  assert.equal(JOBS[0].name, 'guard');
});

// ---------------- the account level on a paid plan (2026-12-16) ----------------
// The owner's account logs 190,000 to 280,000 Worker requests a day, which the Free plan (100,000) could not serve, so the level
// at which the counter is switched off can be raised by the CMS variable STATS_ACCOUNT_OFF. Without it nothing changes.

test('guard: accountOffOf keeps 85,000 unless the variable is a whole number from 85,000 to 100,000,000', () => {
  assert.equal(ACCOUNT_OFF, 85000);
  assert.equal(accountOffOf({}), 85000);
  assert.equal(accountOffOf(undefined), 85000);
  assert.equal(accountOffOf({ STATS_ACCOUNT_OFF: '1000000' }), 1000000);
  assert.equal(accountOffOf({ STATS_ACCOUNT_OFF: ' 1000000 ' }), 1000000);
  assert.equal(accountOffOf({ STATS_ACCOUNT_OFF: 2000000 }), 2000000);
  for (const bad of ['84999', '10', '0', '-5', 'abc', '1e6', '1.5', '', '100000001', '9999999999', null, true, 12.5, {}, []]) {
    assert.equal(accountOffOf({ STATS_ACCOUNT_OFF: bad }), 85000, `${JSON.stringify(bad)} keeps the default`);
  }
});

test('guard: decideRate with a raised account level keeps the counter on at 278,231 requests, and still stops at the raised level', () => {
  const base = { counter: 400, share: 50000, current: 1, utcHour: 12 };
  assert.equal(decideRate({ ...base, account: 278231 }).rate, 0); // the Free-plan default
  assert.equal(decideRate({ ...base, account: 278231, accountOff: 1000000 }).rate, 1);
  const r = decideRate({ ...base, account: 1000000, accountOff: 1000000 });
  assert.equal(r.rate, 0);
  assert.match(r.reason, /1,000,000/);
  assert.throws(() => decideRate({ ...base, account: 1, accountOff: 84999 }));
  assert.throws(() => decideRate({ ...base, account: 1, accountOff: 1.5 }));
});

test('guard: runGuard follows STATS_ACCOUNT_OFF; without it a busy account still switches the counter off', async () => {
  const off = setup({ counter: 400, account: 250000 });
  const a = await runGuard(off.env, NOON);
  assert.equal(a.rate, 0);
  assert.match(a.reason, /account 250,000 >= 85,000/);
  const on = setup({ counter: 400, account: 250000, STATS_ACCOUNT_OFF: '1000000' });
  const b = await runGuard(on.env, NOON);
  assert.equal(b.rate, 1);
  assert.equal(on.fake.commits.length, 0);
  assert.doesNotMatch(String(b.reason), /account/);
});

// ---------------- the fault of 21 to 24 December 2026: programs switched the readers' counter off ----------------

test('guard: programs set aside never use up the readers\' share (56,320 robot hits and 143 readers keep every view counted)', async () => {
  const { env, ae } = setup({ account: 1000 });
  ae.rows.push(point({ kind: 'x', day: '2026-12-13', path: '/', event: 'bot_ua', sample: 56320, timestamp: AT('2026-12-13T00:30:00Z') }));
  ae.rows.push(point({ kind: 'v', day: '2026-12-13', path: '/', sample: 100, timestamp: AT('2026-12-13T00:31:00Z') }));
  ae.rows.push(point({ kind: 'e', day: '2026-12-13', path: '/', event: 'alive', event_key: '1', sample: 43, timestamp: AT('2026-12-13T00:32:00Z') }));
  const r = await runGuard(env, NOON);
  assert.equal(r.counter, 143, 'views and events only');
  assert.equal(r.rate, 1);
});

test('guard: a very busy day is sampled, never switched off (one reader in 4 is the least)', async () => {
  for (const counter of [47500, 50000, 400000]) assert.equal(decideRate({ counter, account: 1000, share: 50000, current: 1, utcHour: 12 }).rate, 4, String(counter));
  const { env, fake } = setup({ counter: 400000, account: 1000 });
  assert.equal((await runGuard(env, NOON)).rate, 4);
  assert.equal(JSON.parse(fake.files.get('content/stats-rate.json')).rate, 4);
});
