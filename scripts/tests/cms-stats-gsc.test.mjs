// CMS Worker stats, Part C Task C1: Google sign-in (service account JWT, OAuth refresh token, neither), migration 0016,
// the Search Console day job (idempotent day, one older day per run, 16 months), URL Inspection (40 a run at most,
// never twice in 7 days, the budget), a refusal (403) recorded plainly, the two routes (search, indexing), and the
// rule that no secret or token ever reaches a response, a log line or a stored error. Fake Google endpoints only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock, signRs256 } from '../../cms-worker/src/github.js';
import { spyDb, heavyByBatch, isHeavy } from '../../cms-worker/test/db-spy.mjs';
import { runCron, JOBS } from '../../cms-worker/src/stats/cron.js';
import { googleToken, googleKind, resetGoogleTokenCache, GSC_SCOPE, GOOGLE_TOKEN_URL } from '../../cms-worker/src/stats/google.js';
import { withGscJobs, gscProperty, gscConnected, pacDay, latestDay, floorDay, monthsBack, storeDay, INSPECT_MAX } from '../../cms-worker/src/stats/gsc.js';

const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const SA_EMAIL = 'reader@example-project.iam.gserviceaccount.com';
const SA_KEY = JSON.stringify({ type: 'service_account', client_email: SA_EMAIL, private_key: PEM });
const OAUTH = { GOOGLE_GSC_CLIENT: 'client-id-example.apps.example.com', GOOGLE_GSC_SECRET: 'client-secret-0123456789abcdef', GOOGLE_GSC_REFRESH: 'refresh-token-0123456789abcdefghij' };
const PROPERTY = 'sc-domain:mayobebros.com';

const NOW = Date.parse('2026-12-13T06:00:00Z'); // Pacific: 2026-12-12 22:00, so the newest Search Console day is 2026-12-09
const TARGET = '2026-12-09';
const DAY_MS = 86_400_000;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const ctx = { waitUntil() {}, passThroughOnException() {} };
const SECRETS = [PEM.split('\n')[1], 'SECRETTOKEN', OAUTH.GOOGLE_GSC_SECRET, OAUTH.GOOGLE_GSC_REFRESH, 'BEGIN PRIVATE KEY'];

// ---------------- a fake Google ----------------

function fakeGoogle() {
  const g = {
    dayStatus: {}, urlStatus: () => 200, apiBody: '{"error":"nope"}', calls: [], forms: [], tokens: 0, expiresIn: 3600, tokenStatus: 200, apiStatus: 200, version: 1,
    pages: (day) => [
      { keys: ['https://mayobebros.com/post/educational/a-guide/'], clicks: 10 * g.version, impressions: 200, ctr: 0.05, position: 3.25 },
      { keys: ['https://mayobebros.com/'], clicks: 4, impressions: 90, ctr: 0.04, position: 8.1 },
    ],
    queries: (day) => [
      { keys: ['necta results'], clicks: 7, impressions: 150, ctr: 0.04, position: 2.5 },
      { keys: ['heslb loan'], clicks: 1, impressions: 40, ctr: 0.025, position: 12 },
    ],
    verdict: () => ({ verdict: 'PASS', coverageState: 'Submitted and indexed' }),
    inspected: [],
    queryCalls: [],
  };
  g.fetch = async (url, init = {}) => {
    url = String(url);
    g.calls.push({ url, method: init.method, body: init.body });
    if (url === GOOGLE_TOKEN_URL) {
      const form = new URLSearchParams(init.body);
      g.forms.push(form);
      if (g.tokenStatus !== 200) return new Response('{"error":"invalid_grant"}', { status: g.tokenStatus });
      g.tokens += 1;
      return Response.json({ access_token: `access-${g.tokens}-SECRETTOKEN`, expires_in: g.expiresIn, token_type: 'Bearer' });
    }
    if (g.apiStatus !== 200) return new Response(g.apiBody, { status: g.apiStatus });
    if (url.includes('/searchAnalytics/query')) {
      const b = JSON.parse(init.body);
      if (g.dayStatus[b.startDate]) return new Response('{"error":"bad"}', { status: g.dayStatus[b.startDate] });
      g.queryCalls.push({ url, ...b, auth: init.headers.Authorization });
      const rows = b.dimensions[0] === 'page' ? g.pages(b.startDate) : g.queries(b.startDate);
      return Response.json({ rows });
    }
    if (url.endsWith('/v1/urlInspection/index:inspect')) {
      const b = JSON.parse(init.body);
      const st = g.urlStatus(b.inspectionUrl);
      if (st !== 200) return new Response(g.apiBody, { status: st });
      g.inspected.push(b);
      return Response.json({ inspectionResult: { indexStatusResult: g.verdict(b.inspectionUrl) } });
    }
    return new Response('?', { status: 404 });
  };
  return g;
}

// ---------------- a fake site and Worker env ----------------

const CATEGORIES = [{ name: 'Education', slug: 'educational', labels: [{ name: 'Study Tips', slug: 'study-tips' }] }];
const pathOf = (slug) => `/post/educational/study-tips/${slug}/`;
const urlOf = (slug) => `https://mayobebros.com${pathOf(slug)}`;

function setup({ posts = 6, cred = 'sa', property = PROPERTY, extra = {}, noSearch = false } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetGoogleTokenCache();
  const slugs = Array.from({ length: posts }, (_, i) => `post-${i}`);
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga' }] })],
    ...(noSearch ? [] : [['data/search.json', JSON.stringify(slugs.map((s) => ({ s, t: `Title ${s}`, u: pathOf(s), e: 'An excerpt.', c: 'Education', l: 'Study Tips', d: '2026-11-01' })))]]),
    ...slugs.map((s) => [`content/posts/${s}.md`, `---\ntitle: Title ${s}\ndate: 2026-11-01\nauthor: Mclean Mbaga\ncategory: educational\n---\n\nBody.\n`]),
  ]);
  const google = fakeGoogle();
  const env = makeEnv({
    GITHUB: new FakeGitHub({ files }), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM,
    GOOGLE: google, GSC_PROPERTY: property, STATS_DATASET: 'mayobe_hits',
    ...(cred === 'sa' ? { GOOGLE_SA_KEY: SA_KEY } : cred === 'oauth' ? OAUTH : {}),
    ...extra,
  });
  return { env, google, slugs };
}

const only = (...names) => withGscJobs(JOBS).filter((j) => names.includes(j.name));
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;
const count = async (env, table, ...b) => (await all(env, `SELECT COUNT(*) AS n FROM ${table}`, ...b))[0].n;
const jobRow = async (env, job, day) => (await all(env, 'SELECT * FROM st_jobs WHERE job = ? AND day = ?', job, day))[0];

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
  for (const s of SECRETS) assert.ok(!String(text).includes(s), `${where} holds a secret: ${s.slice(0, 12)}`);
};

// ---------------- migration ----------------

test('gsc: migration 0016 applies after 0001-0015, twice, with the three tables', () => {
  const db = new DatabaseSync(':memory:');
  const names = fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();
  assert.ok(names.includes('0016_stats_external.sql'));
  assert.equal(names.indexOf('0016_stats_external.sql'), names.indexOf('0015_published_author.sql') + 1);
  for (const n of names) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  db.exec(fs.readFileSync(new URL('0016_stats_external.sql', MIGRATIONS), 'utf8'));
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const pk = (t) => db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  assert.deepEqual(cols('st_gsc_page_day'), ['day', 'page', 'clicks', 'impressions', 'position']);
  assert.deepEqual(pk('st_gsc_page_day'), ['day', 'page']);
  assert.deepEqual(cols('st_gsc_query_day'), ['day', 'query', 'clicks', 'impressions', 'position']);
  assert.deepEqual(pk('st_gsc_query_day'), ['day', 'query']);
  assert.deepEqual(cols('st_gsc_inspect'), ['url', 'verdict', 'coverage', 'checked_at']);
  assert.deepEqual(pk('st_gsc_inspect'), ['url']);
});

// ---------------- signing ----------------

test('signRs256 makes a verifiable RS256 token; the GitHub App JWT still does', async () => {
  const jwt = await signRs256(PEM, { iss: 'x', n: 1 });
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iss: 'x', n: 1 });
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${p}`)));
  await assert.rejects(() => signRs256('nope', {}, 'GOOGLE_SA_KEY'), /GOOGLE_SA_KEY must be a PKCS#8/);
  await assert.rejects(() => signRs256('', {}), /GH_APP_KEY is not set/);
});

// ---------------- google.js ----------------

test('googleToken (service account): the JWT has iss = client_email, the read-only scope, a good signature; cached until 5 minutes before expiry', async () => {
  const { env, google } = setup();
  const t1 = await googleToken(env, GSC_SCOPE, NOW);
  assert.equal(t1, 'access-1-SECRETTOKEN');
  assert.equal(google.calls.length, 1);
  const form = google.forms[0];
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, p, s] = form.get('assertion').split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.iss, SA_EMAIL);
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(claims.aud, GOOGLE_TOKEN_URL);
  assert.equal(claims.exp - claims.iat, 3600);
  assert.equal(claims.iat, Math.floor(NOW / 1000));
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${p}`)));
  assert.equal(await googleToken(env, GSC_SCOPE, NOW + 54 * 60e3), t1); // cached
  assert.equal(google.calls.length, 1);
  assert.equal(await googleToken(env, GSC_SCOPE, NOW + 56 * 60e3), 'access-2-SECRETTOKEN'); // inside the last 5 minutes: a new one
  assert.equal(google.calls.length, 2);
  await googleToken(env, 'https://www.googleapis.com/auth/other', NOW); // another scope has its own token
  assert.equal(google.calls.length, 3);
});

test('googleToken (OAuth): the refresh-token grant is used when only the OAuth secrets exist', async () => {
  const { env, google } = setup({ cred: 'oauth' });
  assert.equal(googleKind(env), 'oauth');
  assert.equal(await googleToken(env, GSC_SCOPE, NOW), 'access-1-SECRETTOKEN');
  const f = google.forms[0];
  assert.equal(f.get('grant_type'), 'refresh_token');
  assert.equal(f.get('client_id'), OAUTH.GOOGLE_GSC_CLIENT);
  assert.equal(f.get('client_secret'), OAUTH.GOOGLE_GSC_SECRET);
  assert.equal(f.get('refresh_token'), OAUTH.GOOGLE_GSC_REFRESH);
  assert.equal(f.get('assertion'), null);
  // a half-set OAuth trio is not a credential
  const half = setup({ cred: 'none', extra: { GOOGLE_GSC_CLIENT: 'x', GOOGLE_GSC_SECRET: 'y' } });
  assert.equal(googleKind(half.env), null);
});

test('googleToken: both kinds set = the service account; neither = null with no request', async () => {
  const both = setup({ cred: 'sa', extra: OAUTH });
  assert.equal(googleKind(both.env), 'service-account');
  await googleToken(both.env, GSC_SCOPE, NOW);
  assert.ok(both.google.forms[0].get('assertion'));
  const none = setup({ cred: 'none' });
  assert.equal(googleKind(none.env), null);
  assert.equal(await googleToken(none.env, GSC_SCOPE, NOW), null);
  assert.equal(none.google.calls.length, 0);
  assert.equal(gscConnected(none.env), false);
});

test('googleToken: a refusal and a broken key are plain errors that never quote a secret', async () => {
  const c = captureConsole();
  try {
    const a = setup();
    a.google.tokenStatus = 400;
    await assert.rejects(() => googleToken(a.env, GSC_SCOPE, NOW), (e) => e.message === 'google_refused' && !SECRETS.some((s) => String(e.message + e.reason).includes(s)));
    const b = setup({ cred: 'none', extra: { GOOGLE_SA_KEY: '{"client_email":"x@example.com","private_key":"-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----"}' } });
    await assert.rejects(() => googleToken(b.env, GSC_SCOPE, NOW), (e) => e.message === 'google_failed' && e.reason === 'bad_key');
    const d = setup({ cred: 'none', extra: { GOOGLE_SA_KEY: 'not json {' } });
    await assert.rejects(() => googleToken(d.env, GSC_SCOPE, NOW), (e) => e.reason === 'bad_key' && !String(e.message).includes('not json'));
  } finally {
    c.restore();
  }
});

// ---------------- the property ----------------

test('gscProperty accepts sc-domain: and an https address, and refuses the placeholder', () => {
  assert.equal(gscProperty({ GSC_PROPERTY: 'sc-domain:mayobebros.com' }), 'sc-domain:mayobebros.com');
  assert.equal(gscProperty({ GSC_PROPERTY: 'https://mayobebros.com/' }), 'https://mayobebros.com/');
  assert.equal(gscProperty({ GSC_PROPERTY: ' https://mayobebros.com ' }), 'https://mayobebros.com/');
  assert.equal(gscProperty({ GSC_PROPERTY: 'FILL-IN-search-console-property' }), null);
  assert.equal(gscProperty({ GSC_PROPERTY: 'javascript:alert(1)' }), null);
  assert.equal(gscProperty({}), null);
  // a credential without a usable property is not connected
  assert.equal(gscConnected(setup({ property: 'FILL-IN' }).env), false);
});

test('pacDay, latestDay and floorDay: Search Console days are Pacific, 3 days old, 16 months with a margin', () => {
  assert.equal(pacDay(Date.parse('2026-12-13T06:00:00Z')), '2026-12-12'); // 22:00 the evening before
  assert.equal(pacDay(Date.parse('2026-12-13T09:00:00Z')), '2026-12-13'); // 01:00 PST
  assert.equal(pacDay(Date.parse('2026-07-01T06:00:00Z')), '2026-06-30'); // PDT
  assert.equal(latestDay(NOW), TARGET);
  // 16 months back from TODAY (Pacific, 2026-12-12) is 2025-08-12; two days of margin keep every asked day inside Google's window
  assert.equal(monthsBack('2026-12-12', 16), '2025-08-12');
  assert.equal(floorDay(NOW), '2025-08-14');
  // a month end does not overflow into the next month
  assert.equal(monthsBack('2027-03-31', 16), '2025-11-30');
  assert.equal(monthsBack('2026-12-31', 16), '2025-08-31');
  assert.equal(monthsBack('2028-02-29', 12), '2027-02-28');
});

// ---------------- the day job ----------------

test('gsc job: not connected = not due, nothing requested', async () => {
  const { env, google } = setup({ cred: 'none' });
  const r = await runCron(env, ctx, NOW, only('gsc', 'inspect'));
  assert.deepEqual(r.ran, []);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [['gsc', 'not_due'], ['inspect', 'not_due']]);
  assert.equal(google.calls.length, 0);
  assert.equal(await count(env, 'st_jobs'), 0);
});

test('gsc job: writes the day 3 days back (Pacific) once; a rerun gives the same rows', async () => {
  const { env, google } = setup();
  const r = await runCron(env, ctx, NOW, only('gsc'));
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.ran, ['gsc']);
  assert.ok(r.subrequests <= 40);
  // one token, one question per dimension, each for that one day, the top 1,000 rows
  assert.equal(google.tokens, 1);
  assert.equal(google.queryCalls.length, 2);
  assert.deepEqual(google.queryCalls.map((q) => q.dimensions), [['page'], ['query']]);
  for (const q of google.queryCalls) {
    assert.equal(q.startDate, TARGET);
    assert.equal(q.endDate, TARGET);
    assert.equal(q.rowLimit, 1000);
    assert.ok(q.url.includes('/webmasters/v3/sites/sc-domain%3Amayobebros.com/searchAnalytics/query'), q.url);
    assert.equal(q.auth, 'Bearer access-1-SECRETTOKEN');
  }
  const pages = (await all(env, 'SELECT * FROM st_gsc_page_day ORDER BY page')).map((x) => ({ ...x }));
  assert.deepEqual(pages, [
    { day: TARGET, page: '/', clicks: 4, impressions: 90, position: 8.1 },
    { day: TARGET, page: '/post/educational/a-guide/', clicks: 10, impressions: 200, position: 3.25 },
  ]);
  assert.deepEqual((await all(env, 'SELECT query, clicks FROM st_gsc_query_day ORDER BY query')).map((x) => [x.query, x.clicks]), [['heslb loan', 1], ['necta results', 7]]);
  const row = await jobRow(env, 'gsc', TARGET);
  assert.equal(row.status, 'done');
  assert.equal(row.rows, 4);
  assert.equal(row.error, null);
  // run the same day again with other numbers: replaced, never doubled
  google.version = 3;
  await storeDay({ ...env, STATS_SUBREQ: undefined }, TARGET, NOW + 1000);
  assert.equal(await count(env, 'st_gsc_page_day'), 2);
  assert.equal(await count(env, 'st_gsc_query_day'), 2);
  assert.equal((await all(env, "SELECT clicks FROM st_gsc_page_day WHERE page = '/post/educational/a-guide/'"))[0].clicks, 30);
  assert.equal((await jobRow(env, 'gsc', TARGET)).tries, 2);
  assert.ok(google.queryCalls.every((q) => q.dataState === 'final'), 'final data is asked for explicitly');
  // an OLDER day with no rows from Google is a done day with 0 rows; the newest day with none is not stored (not final yet)
  google.pages = () => [];
  google.queries = () => [];
  const older = addDays(TARGET, -5);
  await storeDay(env, older, NOW + 2000);
  assert.equal((await jobRow(env, 'gsc', older)).status, 'done');
  assert.equal((await jobRow(env, 'gsc', older)).rows, 0);
  await assert.rejects(() => storeDay(env, TARGET, NOW + 3000), /no final data/);
  assert.equal(await count(env, 'st_gsc_page_day WHERE day = ?', TARGET), 2, 'the newest day kept its rows');
});

test('gsc job: with the property as an address the path is encoded; the rows of the site\'s own address lose the origin', async () => {
  const { env, google } = setup({ property: 'https://mayobebros.com' });
  await runCron(env, ctx, NOW, only('gsc'));
  assert.ok(google.queryCalls[0].url.includes('/sites/https%3A%2F%2Fmayobebros.com%2F/searchAnalytics/query'), google.queryCalls[0].url);
});

test('gsc job: after the newest day, one OLDER day per run; and it stops at 16 months', async () => {
  const { env, google } = setup();
  let t = NOW;
  await runCron(env, ctx, t, only('gsc'));
  const days = [TARGET];
  for (let i = 1; i <= 3; i++) {
    t += 15 * 60e3;
    const before = google.queryCalls.length;
    const r = await runCron(env, ctx, t, only('gsc'));
    assert.deepEqual(r.ran, ['gsc']);
    assert.equal(google.queryCalls.length - before, 2, 'one day = two questions');
    assert.equal(google.queryCalls.at(-1).startDate, addDays(TARGET, -i));
    days.push(addDays(TARGET, -i));
  }
  assert.deepEqual((await all(env, "SELECT day FROM st_jobs WHERE job = 'gsc' ORDER BY day DESC")).map((x) => x.day), days);

  // 16 months: every day from the floor to the newest is stored but the floor itself
  const { env: e2, google: g2 } = setup();
  const floor = floorDay(NOW);
  const seed = (day, status = 'done') => e2.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at) VALUES ('gsc', ?, ?, 1, 0, ?)").bind(day, status, NOW).run();
  for (let d = addDays(floor, 1); d <= TARGET; d = addDays(d, 1)) await seed(d);
  await e2.DB.prepare("INSERT INTO st_gsc_page_day (day, page, clicks, impressions, position) VALUES ('2025-08-01', '/old/', 1, 1, 1)").run(); // older than the 16 months
  const r1 = await runCron(e2, ctx, NOW, only('gsc'));
  assert.deepEqual(r1.ran, ['gsc']);
  assert.equal(g2.queryCalls.at(-1).startDate, floor);
  assert.equal(await count(e2, "st_gsc_page_day WHERE day = '2025-08-01'"), 0, 'older than 16 months is pruned');
  const calls = g2.calls.length;
  const r2 = await runCron(e2, ctx, NOW + 15 * 60e3, only('gsc'));
  assert.deepEqual(r2.ran, []);
  assert.deepEqual(r2.skipped.map((s) => s.why), ['not_due']);
  assert.equal(g2.calls.length, calls, 'no question once 16 months are stored');
});

test('gsc job: a missed day in the middle is refilled before older days are backfilled (newest gap first)', async () => {
  const { env, google } = setup();
  const seed = (day) => env.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at) VALUES ('gsc', ?, 'done', 1, 0, ?)").bind(day, NOW).run();
  const fill = async (from, to) => { for (let d = from; d <= to; d = addDays(d, 1)) await seed(d); };
  // days T-9 .. T are stored except T-3 (an outage) and T-6; nothing older
  await fill(addDays(TARGET, -9), TARGET);
  await env.DB.prepare("DELETE FROM st_jobs WHERE job = 'gsc' AND day IN (?, ?)").bind(addDays(TARGET, -3), addDays(TARGET, -6)).run();
  let t = NOW;
  const asked = [];
  for (let i = 0; i < 4; i++) {
    await runCron(env, ctx, t, only('gsc'));
    asked.push(google.queryCalls.at(-1).startDate);
    t += 15 * 60e3;
  }
  assert.deepEqual(asked, [addDays(TARGET, -3), addDays(TARGET, -6), addDays(TARGET, -10), addDays(TARGET, -11)]);
});

test('gsc job: a day Google refuses as out of range (400) is lost, not retried, and does not block the older days', async () => {
  const { env, google } = setup();
  const floor = floorDay(NOW);
  const seed = (day) => env.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at) VALUES ('gsc', ?, 'done', 1, 0, ?)").bind(day, NOW).run();
  for (let d = addDays(floor, 2); d <= TARGET; d = addDays(d, 1)) await seed(d);
  google.dayStatus[addDays(floor, 1)] = 400;
  const r = await runCron(env, ctx, NOW, only('gsc'));
  assert.deepEqual(r.failed, []);
  const lost = await jobRow(env, 'gsc', addDays(floor, 1));
  assert.equal(lost.status, 'lost');
  assert.equal(await count(env, 'st_gsc_page_day WHERE day = ?', addDays(floor, 1)), 0, 'no false zeros are stored');
  const r2 = await runCron(env, ctx, NOW + 15 * 60e3, only('gsc')); // straight on to the next older day
  assert.deepEqual(r2.ran, ['gsc']);
  assert.equal(google.queryCalls.at(-1).startDate, floor);
});

test('gsc job: the newest day with no rows at all is not stored (not final yet); it is filled when it is older', async () => {
  const { env, google } = setup();
  google.pages = () => [];
  google.queries = () => [];
  const r = await runCron(env, ctx, NOW, only('gsc'));
  assert.equal(r.failed[0].error, 'Search Console has no final data for this day yet');
  assert.equal((await jobRow(env, 'gsc', TARGET)).status, 'failed');
  assert.equal(await count(env, 'st_gsc_page_day'), 0);
  // the next day the old day is no longer the newest: an empty answer is then a real "no rows" day
  await runCron(env, ctx, NOW + DAY_MS, only('gsc')); // the new newest day fails the same way, once
  const calls = google.queryCalls.length;
  await runCron(env, ctx, NOW + DAY_MS + 15 * 60e3, only('gsc')); // the newest is left alone for the day; the day before is filled
  assert.equal(google.queryCalls.length - calls, 2);
  assert.equal(google.queryCalls.at(-1).startDate, TARGET);
  const filled = await jobRow(env, 'gsc', TARGET);
  assert.equal(filled.status, 'done');
  assert.equal(filled.rows, 0);
});

test('gsc job: a position Google did not send is stored as NULL, not 0', async () => {
  const { env, google } = setup();
  google.pages = () => [{ keys: ['https://mayobebros.com/post/x/'], clicks: 1, impressions: 10, ctr: 0.1 }];
  await runCron(env, ctx, NOW, only('gsc'));
  const row = (await all(env, 'SELECT position FROM st_gsc_page_day'))[0];
  assert.equal(row.position, null);
});

test('gsc job: a 403 is recorded failed with a plain sentence and writes no rows; the day waits an hour', async () => {
  const c = captureConsole();
  try {
    const { env, google } = setup();
    google.apiStatus = 403;
    const r = await runCron(env, ctx, NOW, only('gsc'));
    assert.deepEqual(r.failed, [{ name: 'gsc', error: 'Search Console refused the service account' }]);
    const row = await jobRow(env, 'gsc', TARGET);
    assert.equal(row.status, 'failed');
    assert.equal(row.error, 'Search Console refused the service account');
    assert.equal(await count(env, 'st_gsc_page_day'), 0);
    assert.equal(await count(env, 'st_gsc_query_day'), 0);
    // a quarter of an hour later: waiting, nothing asked; after an hour: asked again
    const n = google.calls.length;
    const r2 = await runCron(env, ctx, NOW + 15 * 60e3, only('gsc'));
    assert.deepEqual(r2.skipped.map((s) => s.why), ['not_due']);
    assert.equal(google.calls.length, n);
    google.apiStatus = 200;
    const r3 = await runCron(env, ctx, NOW + 61 * 60e3, only('gsc'));
    assert.deepEqual(r3.ran, ['gsc']);
    assert.equal((await jobRow(env, 'gsc', TARGET)).status, 'done');
    assertNoSecret(c.lines.join('\n'), 'the log');
  } finally {
    c.restore();
  }
});

test('gsc job: the OAuth kind says "refused the sign-in"; a refused token request says it too', async () => {
  const a = setup({ cred: 'oauth' });
  a.google.apiStatus = 403;
  const r = await runCron(a.env, ctx, NOW, only('gsc'));
  assert.equal(r.failed[0].error, 'Search Console refused the sign-in');
  assert.equal(await count(a.env, 'st_gsc_page_day'), 0);
  const b = setup({ cred: 'oauth' });
  b.google.tokenStatus = 400; // invalid_grant: the refresh token was revoked
  const r2 = await runCron(b.env, ctx, NOW, only('gsc'));
  assert.equal(r2.failed[0].error, 'Search Console refused the sign-in');
  const s = setup();
  s.google.tokenStatus = 401;
  assert.equal((await runCron(s.env, ctx, NOW, only('gsc'))).failed[0].error, 'Search Console refused the service account');
});

test('gsc job: an older day that fails is recorded on its own day and leaves the newest day done', async () => {
  const { env, google } = setup();
  await runCron(env, ctx, NOW, only('gsc'));
  google.apiStatus = 403;
  const r = await runCron(env, ctx, NOW + 15 * 60e3, only('gsc'));
  assert.deepEqual(r.failed, []); // the newest day is untouched
  assert.equal((await jobRow(env, 'gsc', TARGET)).status, 'done');
  const old = await jobRow(env, 'gsc', addDays(TARGET, -1));
  assert.equal(old.status, 'failed');
  assert.equal(old.error, 'Search Console refused the service account');
});

// ---------------- URL Inspection ----------------

test('inspect job: checks every live article once, then sleeps; never again inside 7 days', async () => {
  const { env, google, slugs } = setup({ posts: 6 });
  const r = await runCron(env, ctx, NOW, only('inspect'));
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.ran, ['inspect']);
  assert.ok(r.subrequests <= 40);
  assert.equal(google.inspected.length, 6);
  assert.deepEqual(google.inspected.map((b) => b.inspectionUrl).sort(), slugs.map(urlOf).sort());
  for (const b of google.inspected) {
    assert.equal(b.siteUrl, PROPERTY);
  }
  const rows = await all(env, 'SELECT * FROM st_gsc_inspect ORDER BY url');
  assert.equal(rows.length, 6);
  assert.ok(rows.every((x) => x.verdict === 'PASS' && x.coverage === 'Submitted and indexed' && x.checked_at === NOW));
  assert.equal((await jobRow(env, 'inspect', '2026-12-13')).error, 'complete');
  // the same day: asleep
  let r2 = await runCron(env, ctx, NOW + 15 * 60e3, only('inspect'));
  assert.deepEqual(r2.skipped.map((s) => s.why), ['not_due']);
  // the next days: awake, but every URL is newer than 7 days, so no question
  for (const d of [1, 3, 6]) {
    const n = google.inspected.length;
    r2 = await runCron(env, ctx, NOW + d * DAY_MS, only('inspect'));
    assert.deepEqual(r2.ran, ['inspect'], `day +${d}`);
    assert.equal(google.inspected.length, n, `no URL is checked again on day +${d}`);
  }
  // after 7 days they are due again
  const r3 = await runCron(env, ctx, NOW + 7 * DAY_MS + 60e3, only('inspect'));
  assert.deepEqual(r3.ran, ['inspect']);
  assert.equal(google.inspected.length, 12);
});

test('inspect job: only the URLs older than 7 days are checked again, the oldest first', async () => {
  const { env, google, slugs } = setup({ posts: 3 });
  const ins = (slug, at) => env.DB.prepare("INSERT INTO st_gsc_inspect (url, verdict, coverage, checked_at) VALUES (?, 'FAIL', 'x', ?)").bind(urlOf(slug), at).run();
  await ins('post-0', NOW - 6 * DAY_MS - 3600e3); // 6 days and 1 hour old: not due
  await ins('post-1', NOW - 9 * DAY_MS); // due
  // post-2 was never checked: first
  await runCron(env, ctx, NOW, only('inspect'));
  assert.deepEqual(google.inspected.map((b) => b.inspectionUrl), [urlOf('post-2'), urlOf('post-1')]);
  assert.equal((await all(env, 'SELECT verdict FROM st_gsc_inspect WHERE url = ?', urlOf('post-0')))[0].verdict, 'FAIL');
});

test('inspect job: at most 40 a run and never more than the budget allows; none twice; all done in a few runs', async () => {
  const { env, google, slugs } = setup({ posts: 100 });
  let t = NOW;
  let runs = 0;
  const per = [];
  while (runs < 12) {
    const before = google.inspected.length;
    const r = await runCron(env, ctx, t, only('inspect'));
    assert.deepEqual(r.failed, [], JSON.stringify(r));
    assert.ok(r.subrequests <= 40, `subrequests ${r.subrequests}`);
    per.push(google.inspected.length - before);
    runs += 1;
    t += 15 * 60e3;
    if (r.skipped.some((s) => s.why === 'not_due')) break;
  }
  assert.ok(per.every((n) => n <= INSPECT_MAX), JSON.stringify(per));
  assert.ok(per[0] > 20 && per[0] <= INSPECT_MAX, `the first run does a good share: ${per[0]}`);
  const urls = google.inspected.map((b) => b.inspectionUrl);
  assert.equal(new Set(urls).size, urls.length, 'no URL twice');
  assert.equal(urls.length, 100);
  assert.equal(await count(env, 'st_gsc_inspect'), 100);
  assert.equal((await jobRow(env, 'inspect', '2026-12-13')).error, 'complete');
});

test('inspect job: a 403 for every URL records failed with the plain sentence and keeps no rows', async () => {
  const { env, google } = setup();
  google.apiStatus = 403;
  const r = await runCron(env, ctx, NOW, only('inspect'));
  assert.deepEqual(r.failed, [{ name: 'inspect', error: 'Search Console refused the service account' }]);
  assert.equal(await count(env, 'st_gsc_inspect'), 0);
  assert.equal((await jobRow(env, 'inspect', '2026-12-13')).status, 'failed');
  assert.equal(google.inspected.length, 0);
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
const gscDone = (env, d, rows = 2) => ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at) VALUES ('gsc', ?, 'done', 1, ?, ?)", d, rows, Date.now());
const pageRow = (env, d, page, c, i, p) => ins(env, 'INSERT INTO st_gsc_page_day (day, page, clicks, impressions, position) VALUES (?, ?, ?, ?, ?)', d, page, c, i, p);
const queryRow = (env, d, q, c, i, p) => ins(env, 'INSERT INTO st_gsc_query_day (day, query, clicks, impressions, position) VALUES (?, ?, ?, ?, ?)', d, q, c, i, p);

async function routeSetup(opts) {
  const s = setup(opts);
  s.team = {
    owner: await ready(s.env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
    admin: await ready(s.env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(s.env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
  return s;
}

test('GET /v1/stats/search: shape, CTR per row, impression-weighted position, gaps are null', async () => {
  const { env, team } = await routeSetup();
  // day(0) and day(-2) hold data; day(-1) was never fetched (a gap); the rest of the week before the first day is not counted
  await gscDone(env, day(-2));
  await gscDone(env, day(0));
  await pageRow(env, day(-2), '/post/a/', 10, 100, 2);
  await pageRow(env, day(0), '/post/a/', 5, 300, 6);
  await pageRow(env, day(0), '/post/b/', 21, 400, 1.5);
  await queryRow(env, day(0), 'necta results', 9, 90, 3);
  const r = await get(env, team.owner, '/v1/stats/search?range=week&by=page');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const j = r.json;
  assert.equal(j.source, 'search-console');
  assert.equal(j.connected, true);
  assert.equal(j.tz, 'America/Los_Angeles');
  assert.equal(j.delayDays, 3);
  assert.equal(j.topPerDay, 1000);
  assert.equal(j.by, 'page');
  assert.deepEqual(j.range, { from: day(-2), to: day(0) });
  assert.equal(j.since, day(-2));
  assert.deepEqual(j.gaps, [day(-1)]);
  assert.deepEqual(j.states, [{ day: day(-1), state: 'pending' }]);
  assert.equal(j.clamped, null);
  assert.deepEqual(j.days.map((x) => x.day), [day(-2), day(-1), day(0)]);
  assert.deepEqual(j.days[1], { day: day(-1), clicks: null, impressions: null, ctr: null, position: null }); // a gap is never 0
  assert.deepEqual(j.days[2], { day: day(0), clicks: 26, impressions: 700, ctr: 0.0371, position: 3.4 }); // (6*300 + 1.5*400) / 700
  // the rows: best first; CTR from clicks and impressions of the same rows; position weighted by impressions
  assert.deepEqual(j.rows[0], { key: '/post/b/', clicks: 21, impressions: 400, ctr: 0.0525, position: 1.5 });
  assert.deepEqual(j.rows[1], { key: '/post/a/', clicks: 15, impressions: 400, ctr: 0.0375, position: 5 }); // (2*100 + 6*300) / 400
  assert.deepEqual(j.totals, { clicks: 36, impressions: 800, ctr: 0.045, position: 3.3 }); // (200 + 1800 + 600) / 800 = 3.25
});

test('GET /v1/stats/search by=query; bad values are refused; no token 401; a publisher 403; an admin 200', async () => {
  const { env, team } = await routeSetup();
  await gscDone(env, day(0));
  await queryRow(env, day(0), 'necta results', 9, 90, 3);
  const q = await get(env, team.admin, '/v1/stats/search?range=month&by=query');
  assert.equal(q.status, 200);
  assert.equal(q.json.by, 'query');
  assert.deepEqual(q.json.rows, [{ key: 'necta results', clicks: 9, impressions: 90, ctr: 0.1, position: 3 }]);
  for (const bad of ['by=words', 'range=decade', 'x=1', 'by=page&by=query']) {
    assert.equal((await get(env, team.owner, `/v1/stats/search?${bad}`)).status, 400, bad);
  }
  assert.equal((await get(env, null, '/v1/stats/search')).status, 401);
  for (const path of ['/v1/stats/search?range=week', '/v1/stats/indexing']) {
    const r = await get(env, team.pub, path);
    assert.equal(r.status, 403, path);
    assert.equal(r.json.error, 'stats_forbidden');
    assert.equal((await get(env, null, path)).status, 401);
  }
});

test('GET /v1/stats/search and /indexing: not connected is said plainly, with nothing invented', async () => {
  for (const opts of [{ cred: 'none' }, { property: 'FILL-IN-search-console-property' }]) {
    const { env, team, google } = await routeSetup(opts);
    const s = await get(env, team.owner, '/v1/stats/search?range=week');
    assert.equal(s.status, 200);
    assert.deepEqual(s.json, { source: 'search-console', connected: false, tz: 'America/Los_Angeles', by: 'page' });
    const i = await get(env, team.owner, '/v1/stats/indexing');
    assert.equal(i.status, 200);
    assert.deepEqual(i.json, { source: 'search-console', connected: false, tz: 'America/Los_Angeles', articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null });
    assert.equal(google.calls.length, 0);
  }
});

test('GET /v1/stats/search: no saved day yet is an empty answer, not a row of zeros', async () => {
  const { env, team } = await routeSetup();
  const r = await get(env, team.owner, '/v1/stats/search?range=month');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.days, []);
  assert.deepEqual(r.json.rows, []);
  assert.equal(r.json.since, null);
  assert.deepEqual(r.json.totals, { clicks: 0, impressions: 0, ctr: null, position: null });
});

test('GET /v1/stats/search: over the rows-read budget it answers a smaller range and says so', async () => {
  const { env, team } = await routeSetup();
  // 120 days that each hold 2,000 rows by the cron's own count (the guard reads st_jobs, not the big tables)
  for (let i = 0; i < 120; i++) await gscDone(env, day(-i), 2000);
  await pageRow(env, day(0), '/post/a/', 1, 10, 4);
  const r = await get(env, team.owner, '/v1/stats/search?range=year&by=page');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.clamped.reason, 'rows_budget');
  assert.equal(r.json.clamped.asked, 'year');
  assert.equal(r.json.clamped.from, day(-29)); // the month
  assert.equal(r.json.clamped.to, day(0));
  // inside the budget there is no clamp
  const ok = await get(env, team.owner, '/v1/stats/search?range=week');
  assert.equal(ok.json.clamped, null);
});

test('GET /v1/stats/search: an over-budget range runs NO heavy statement; the clamped month runs them once, in the second batch; a week in budget the same', async () => {
  const { env, team } = await routeSetup();
  for (let i = 0; i < 120; i++) await gscDone(env, day(-i), 2000);
  await pageRow(env, day(0), '/post/a/', 1, 10, 4);
  const log = spyDb(env);
  for (const by of ['page', 'query']) {
    log.reset();
    const r = await get(env, team.owner, `/v1/stats/search?range=year&by=${by}`);
    assert.equal(r.json.clamped.reason, 'rows_budget', by);
    const heavy = heavyByBatch(log);
    assert.deepEqual(heavy.map((h) => h.length), [0, 0, 2], by); // light(year, over) | light(month) | heavy(month): the list and the daily series
    assert.equal(log.prepared.filter(isHeavy).length, 2, `${by}: a heavy statement was prepared and not sent`);
    for (const s of heavy[2]) assert.ok(s.args.every((a) => typeof a !== 'string' || a >= day(-29)), `${by}: ${s.args}`); // the month, not the year
    log.reset();
    const ok = await get(env, team.owner, `/v1/stats/search?range=week&by=${by}`);
    assert.equal(ok.json.clamped, null);
    assert.deepEqual(heavyByBatch(log).map((h) => h.length), [0, 2], by);
  }
});

test('GET /v1/stats/indexing: counts only, for live articles, with the check dates', async () => {
  const { env, team } = await routeSetup({ posts: 6 });
  const row = (url, verdict, at) => ins(env, 'INSERT INTO st_gsc_inspect (url, verdict, coverage, checked_at) VALUES (?, ?, ?, ?)', url, verdict, 'x', at);
  const t0 = Date.parse('2026-12-10T10:00:00Z');
  const t1 = Date.parse('2026-12-12T10:00:00Z');
  await row(urlOf('post-0'), 'PASS', t1);
  await row(urlOf('post-1'), 'PASS', t0);
  await row(urlOf('post-2'), 'PASS', t1);
  await row(urlOf('post-3'), 'PASS', t1);
  await row(urlOf('post-4'), 'FAIL', t1);
  await row('https://mayobebros.com/post/gone/removed/', 'PASS', t1); // no longer live: not counted
  const r = await get(env, team.owner, '/v1/stats/indexing');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, {
    source: 'search-console', connected: true, tz: 'America/Los_Angeles',
    articles: 6, noindex: 0, inspected: 5, indexed: 4, checkedFrom: '2026-12-10T10:00:00.000Z', checkedTo: '2026-12-12T10:00:00.000Z',
  });
  // nothing inspected yet: nulls for the dates
  const e = await routeSetup({ posts: 2 });
  const r2 = await get(e.env, e.team.owner, '/v1/stats/indexing');
  assert.deepEqual([r2.json.articles, r2.json.inspected, r2.json.indexed, r2.json.checkedFrom, r2.json.checkedTo], [2, null, null, null, null]);
});

test('the quality route names Search Console as connected only when it is', async () => {
  const on = await routeSetup();
  const a = await get(on.env, on.team.owner, '/v1/stats/quality?range=week');
  assert.equal(a.json.sources.find((s) => s.id === 'search-console').connected, true);
  const off = await routeSetup({ cred: 'none' });
  const b = await get(off.env, off.team.owner, '/v1/stats/quality?range=week');
  assert.equal(b.json.sources.find((s) => s.id === 'search-console').connected, false);
});

// ---------------- secrets ----------------

test('no secret, key or token reaches a response, a log line or a stored error (success and every failure)', async () => {
  const c = captureConsole();
  try {
    for (const cred of ['sa', 'oauth']) {
      const { env, google, team } = await routeSetup({ cred });
      const seen = [];
      await runCron(env, ctx, NOW, only('gsc', 'inspect'));
      for (const [apiStatus, tokenStatus] of [[403, 200], [500, 200], [200, 400], [200, 500]]) {
        google.apiStatus = apiStatus;
        google.tokenStatus = tokenStatus;
        resetGoogleTokenCache();
        await runCron(env, ctx, NOW + 2 * DAY_MS, only('gsc', 'inspect'));
        await runCron(env, ctx, NOW + 20 * DAY_MS, only('gsc', 'inspect'));
      }
      google.apiStatus = 200;
      google.tokenStatus = 200;
      for (const path of ['/v1/stats/search?range=week', '/v1/stats/search?range=all&by=query', '/v1/stats/indexing', '/v1/stats/quality?range=month']) {
        const r = await get(env, team.owner, path);
        seen.push(JSON.stringify(r.json));
      }
      seen.push(JSON.stringify(await all(env, 'SELECT * FROM st_jobs')));
      assertNoSecret(seen.join('\n'), `${cred}: responses and rows`);
    }
    assertNoSecret(c.lines.join('\n'), 'the log');
  } finally {
    c.restore();
  }
});

test('the cron is told about the secrets: failureText blanks the Google ones if they ever reach a message', async () => {
  const { failureText } = await import('../../cms-worker/src/stats/cron.js');
  const env = { GOOGLE_SA_KEY: 'sa-key-value-0123456789', GOOGLE_GSC_SECRET: 'gsc-secret-0123456789', GOOGLE_GSC_REFRESH: 'gsc-refresh-0123456789', GOOGLE_GSC_CLIENT: 'gsc-client-0123456789' };
  const text = failureText(new Error(`a ${env.GOOGLE_SA_KEY} b ${env.GOOGLE_GSC_SECRET} c ${env.GOOGLE_GSC_REFRESH} d ${env.GOOGLE_GSC_CLIENT}`), env);
  assert.equal(text, 'a [secret] b [secret] c [secret] d [secret]');
});

test('inspect job: the plan\'s 40 a run is a hard cap of its own (with a budget that would allow more)', async () => {
  const { env, google } = setup({ posts: 100 });
  const job = only('inspect')[0];
  const r = await job.run(env, NOW, ctx); // run outside the cron: no per-run subrequest budget to stop it first
  assert.equal(r.rows, 40);
  assert.equal(google.inspected.length, 40);
  assert.equal(INSPECT_MAX, 40);
  const again = await job.run(env, NOW + 60e3, ctx);
  assert.equal(again.rows, 40);
  assert.equal(new Set(google.inspected.map((b) => b.inspectionUrl)).size, 80, 'the second run takes other URLs');
});

test('inspect job: one URL that Google refuses or rejects is skipped (UNKNOWN), the others go on', async () => {
  for (const status of [400, 403, 404]) {
    const { env, google, slugs } = setup({ posts: 5 });
    google.urlStatus = (u) => (u === urlOf('post-0') ? status : 200); // post-0 is first in line
    const r = await runCron(env, ctx, NOW, only('inspect'));
    assert.deepEqual(r.failed, [], `status ${status}`);
    assert.equal(google.inspected.length, 4);
    const row = (await all(env, 'SELECT * FROM st_gsc_inspect WHERE url = ?', urlOf('post-0')))[0];
    assert.equal(row.verdict, 'UNKNOWN');
    assert.equal(row.coverage, `Search Console answered ${status}`);
    assert.equal((await jobRow(env, 'inspect', '2026-12-13')).error, 'complete');
  }
});

test('inspect job: 429 and server errors stop the run but keep what was checked; "API not enabled" is named', async () => {
  const a = setup({ posts: 5 });
  a.google.urlStatus = (u) => (u === urlOf('post-2') ? 429 : 200);
  const r = await runCron(a.env, ctx, NOW, only('inspect'));
  assert.deepEqual(r.failed, [{ name: 'inspect', error: 'Search Console answered 429' }]);
  assert.equal(await count(a.env, 'st_gsc_inspect'), 2);
  const b = setup();
  b.google.apiStatus = 403;
  b.google.apiBody = '{"error":{"code":403,"message":"Google Search Console API has not been used in project 123 before or it is disabled.","status":"PERMISSION_DENIED"}}';
  const r2 = await runCron(b.env, ctx, NOW, only('inspect'));
  assert.equal(r2.failed[0].error, 'The Search Console API is not turned on for the Google project');
  b.google.apiStatus = 200;
  const c = setup();
  c.google.apiStatus = 403;
  c.google.apiBody = '{"error":{"message":"Google Search Console API has not been used in project 123 before or it is disabled."}}';
  assert.equal((await runCron(c.env, ctx, NOW, only('gsc'))).failed[0].error, 'The Search Console API is not turned on for the Google project');
});

test('inspect job: when the site list of articles cannot be read it fails, it does not record "complete"', async () => {
  const { env, google } = setup({ noSearch: true });
  const r = await runCron(env, ctx, NOW, only('inspect'));
  assert.deepEqual(r.failed, [{ name: 'inspect', error: 'The list of articles could not be read from the site' }]);
  const row = await jobRow(env, 'inspect', '2026-12-13');
  assert.equal(row.status, 'failed');
  assert.notEqual(row.error, 'complete');
  assert.equal(google.inspected.length, 0);
  // an hour later it tries again
  const r2 = await runCron(env, ctx, NOW + 15 * 60e3, only('inspect'));
  assert.deepEqual(r2.skipped.map((x) => x.why), ['not_due']);
  const r3 = await runCron(env, ctx, NOW + 61 * 60e3, only('inspect'));
  assert.equal(r3.failed.length, 1);
});

test('inspect job: rows of articles that are no longer live are removed', async () => {
  const { env } = setup({ posts: 2 });
  await env.DB.prepare("INSERT INTO st_gsc_inspect (url, verdict, coverage, checked_at) VALUES ('https://mayobebros.com/post/gone/x/', 'PASS', 'x', ?)").bind(NOW).run();
  await runCron(env, ctx, NOW, only('inspect'));
  assert.deepEqual((await all(env, 'SELECT url FROM st_gsc_inspect ORDER BY url')).map((x) => x.url), [urlOf('post-0'), urlOf('post-1')]);
});

test('GET /v1/stats/indexing: nothing checked yet is null, the site list missing is null, noindex pages are not counted as articles', async () => {
  const a = await routeSetup({ posts: 4 });
  const r = await get(a.env, a.team.owner, '/v1/stats/indexing');
  assert.deepEqual([r.json.articles, r.json.inspected, r.json.indexed, r.json.noindex], [4, null, null, null]);
  const b = await routeSetup({ posts: 4, noSearch: true });
  const r2 = await get(b.env, b.team.owner, '/v1/stats/indexing');
  assert.deepEqual([r2.json.connected, r2.json.articles, r2.json.inspected, r2.json.indexed], [true, null, null, null]);
  const c = await routeSetup({ posts: 4 });
  const row = (url, verdict, cov) => ins(c.env, 'INSERT INTO st_gsc_inspect (url, verdict, coverage, checked_at) VALUES (?, ?, ?, ?)', url, verdict, cov, NOW);
  await row(urlOf('post-0'), 'PASS', 'Submitted and indexed');
  await row(urlOf('post-1'), 'NEUTRAL', "Excluded by 'noindex' tag");
  await row(urlOf('post-2'), 'FAIL', 'Crawled - currently not indexed');
  const r3 = await get(c.env, c.team.owner, '/v1/stats/indexing');
  assert.deepEqual([r3.json.articles, r3.json.noindex, r3.json.inspected, r3.json.indexed], [3, 1, 2, 1]); // 4 live - 1 noindex; 2 checked of the rest
});

test('GET /v1/stats/search: a row with no impressions has CTR null; a null position is left out of the average', async () => {
  const { env, team } = await routeSetup();
  await gscDone(env, day(0));
  await pageRow(env, day(0), '/post/zero/', 0, 0, 5);
  await pageRow(env, day(0), '/post/a/', 2, 100, 4);
  await ins(env, 'INSERT INTO st_gsc_page_day (day, page, clicks, impressions, position) VALUES (?, ?, ?, ?, NULL)', day(0), '/post/nopos/', 1, 300);
  const j = (await get(env, team.owner, '/v1/stats/search?range=week')).json;
  const zero = j.rows.find((x) => x.key === '/post/zero/');
  assert.deepEqual(zero, { key: '/post/zero/', clicks: 0, impressions: 0, ctr: null, position: null });
  const nopos = j.rows.find((x) => x.key === '/post/nopos/');
  assert.equal(nopos.position, null);
  assert.equal(nopos.ctr, 0.0033);
  assert.equal(j.totals.position, 4); // only the rows that have a position weigh in
  assert.equal(j.days[0].position, 4);
});

test('the OAuth route warns about the Testing status (README and the script), and the script survives a stray request', async () => {
  const readme = fs.readFileSync(new URL('../../cms-worker/README.md', import.meta.url), 'utf8');
  assert.match(readme, /Testing/);
  assert.match(readme, /In production/);
  assert.match(readme, /7 days/);
  const script = fs.readFileSync(new URL('../../cms-worker/scripts/google-gsc-auth.mjs', import.meta.url), 'utf8');
  assert.match(script, /In production/);
  assert.match(script, /7 days/);
  assert.ok(!/server\.once\('request'/.test(script), 'the first request must not be taken as the callback');
  assert.match(script, /\\u0000-\\u001f/); // control characters are stripped before the error is printed
});

test('gsc job: an older day that keeps failing is given up after 6 tries and stops pausing the job', async () => {
  const { env, google } = setup();
  const d = addDays(TARGET, -1);
  await env.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('gsc', ?, 'done', 1, 0, ?, NULL)").bind(TARGET, NOW).run();
  await env.DB.prepare("INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('gsc', ?, 'failed', 5, 0, ?, 'Search Console answered 500')").bind(d, NOW - 2 * 3600e3).run();
  google.dayStatus[d] = 500;
  const r = await runCron(env, ctx, NOW, only('gsc'));
  assert.deepEqual(r.failed, []);
  assert.equal((await jobRow(env, 'gsc', d)).status, 'gave_up');
  const r2 = await runCron(env, ctx, NOW + 15 * 60e3, only('gsc')); // straight on to the next older day
  assert.deepEqual(r2.ran, ['gsc']);
  assert.equal(google.queryCalls.at(-1).startDate, addDays(TARGET, -2));
});
