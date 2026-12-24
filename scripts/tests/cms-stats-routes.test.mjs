// CMS Worker stats routes (Task B1): what each role may read (scope.js), gaps never shown as 0, sampled days kept
// apart with their hours, average daily visitors as a mean, the rising rule, no visitor hash anywhere, hostile request
// values refused, lists capped, and a bounded cost per request (D1 calls, AE questions).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { fakeAe, point, ACCOUNT } from '../../cms-worker/test/fake-ae.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { statsScope, assertStats } from '../../cms-worker/src/stats/scope.js';
import { eatDay, eatHour } from '../../cms-worker/src/stats/cron.js';
import { NO_POINTS } from '../../cms-worker/src/stats/rollup.js';
import { LIST_CAP, resetLiveCache } from '../../cms-worker/src/stats/routes.js';
import { spyDb, heavyByBatch, isHeavy } from '../../cms-worker/test/db-spy.mjs';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const TOKEN = 'cf-test-token-abcdefghijklmnop0123456789';
const HASH = 'visitorhashsecret0123456789abcdef';
const GROUP = 'grouphashsecret0123456789abcdef';

const DAY_MS = 86_400_000;
const NOW = Date.now();
const TODAY = eatDay(NOW);
const day = (n) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

const CATEGORIES = [{ name: 'Education', slug: 'educational', labels: [{ name: 'Study Tips', slug: 'study-tips' }] }];
const POSTS = [
  // slug, title, date, author (front matter, as published through the app)
  ['peters-guide', 'Peter writes about revision', day(-100), 'Peter Pub'],
  ['peters-second', 'Peter on exam timetables', day(-3), 'Peter Pub'],
  ['owners-post', 'The owner explains HESLB loans', day(-200), 'Mclean Mbaga'],
  ['paulas-post', 'Paula on combination choices', day(-90), 'Paula Pub'],
  ['quiet-post', 'A quiet old post nobody reads', day(-120), 'Mclean Mbaga'],
  ['small-post', 'A small post with few views', day(-150), 'Mclean Mbaga'],
];
const pathOf = (slug) => `/post/educational/study-tips/${slug}/`;
const md = (title, date, author) => `---\ntitle: ${title}\ndate: ${date}\nauthor: ${author}\ncategory: educational\nlabel: study-tips\nexcerpt: An excerpt.\n---\n\nBody.\n`;

function setup({ ae: aeRows = [], aeOff = false } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', stats: { budget: 40000 }, authors: [{ name: 'Mclean Mbaga' }, { name: 'Peter Pub' }, { name: 'Paula Pub' }] })],
    ['data/search.json', JSON.stringify(POSTS.map(([s, t, d]) => ({ s, t, u: pathOf(s), e: 'An excerpt.', c: 'Education', l: 'Study Tips', d })))],
    ...POSTS.map(([s, t, d, a]) => [`content/posts/${s}.md`, md(t, d, a)]),
  ]);
  const fake = new FakeGitHub({ files });
  const ae = fakeAe(aeRows);
  const env = makeEnv({
    GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM,
    ...(aeOff ? {} : { CLOUDFLARE: ae, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: TOKEN }),
    STATS_DATASET: 'mayobe_hits',
  });
  return { env, ae, fake };
}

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

async function team(env) {
  return {
    owner: await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
    admin: await ready(env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(env, 'pub@example.com', 'Peter Pub', 'publisher'),
    pub2: await ready(env, 'pub2@example.com', 'Paula Pub', 'publisher'),
  };
}

const ins = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const done = (env, d, error = null) => ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'done', 1, 5, ?, ?)", d, NOW - 3600e3, error);
const pageDay = (env, d, path, views, est = 0, visitors = 0) => ins(env, 'INSERT INTO st_page_day (day, path, section, views, views_est, visitors) VALUES (?, ?, ?, ?, ?, ?)', d, path, 'post/educational', views, est, visitors);
const siteVisitors = (env, d, n) => ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'site', 'visitors', ?, 0)", d, n);

// The published-draft rows as publish.js writes them: the author's user id (scope) and name (display).
async function publishedDrafts(env, t) {
  const by = { 'Peter Pub': t.pub.id, 'Paula Pub': t.pub2.id, 'Mclean Mbaga': t.owner.id };
  let i = 0;
  for (const [slug, title, date, author] of POSTS) await published(env, `d${i++}`, slug, by[author], author, NOW - 86400e3, { title, date, author });
}
const published = (env, id, slug, uid, name, at, data = {}) => ins(env,
  "INSERT INTO drafts (id, slug, author_id, data_json, body, status, updated_at, published_author_id, published_author) VALUES (?, ?, ?, ?, '', 'published', ?, ?, ?)",
  id, slug, uid ?? 1, JSON.stringify(data), at, uid, name);
// The posts a person may read, asked post by post (post/:slug answers 200 or 403), checked against the weakest list.
async function slugsFor(env, who) {
  const out = [];
  for (const [slug] of POSTS) {
    const r = await get(env, who, `/v1/stats/post/${slug}?range=today`);
    assert.ok(r.status === 200 || r.json?.error === 'stats_forbidden', `${slug}: ${JSON.stringify(r.json)}`);
    if (r.status === 200) out.push(slug);
  }
  const lr = await get(env, who, '/v1/stats/posts?range=all&sort=weakest');
  assert.equal(lr.status, 200, JSON.stringify(lr.json));
  const listed = lr.json.rows.map((x) => x.slug);
  for (const s of listed) assert.ok(out.includes(s), `${s} listed but not readable`);
  return out.sort();
}

// A week: day(-1..-6). day(-2) has no rollup row (pending gap), day(-3) failed, day(-4) gave up, day(-5) no points;
// day(-1) is sampled in hours 9 and 10 at 1 in 4; day(-6) had consent-accept views.
async function seedWeek(env) {
  await done(env, day(-1));
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'failed', 2, 0, ?, 'ae_failed (status 503)')", day(-3), NOW - 7200e3);
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'gave_up', 3, 0, ?, 'gave up after 3 tries: x')", day(-4), NOW - 7200e3);
  await done(env, day(-5), NO_POINTS);
  await done(env, day(-6));
  await done(env, day(-7));
  for (const [d, a, b] of [[day(-1), 30, 4], [day(-6), 10, 2], [day(-7), 5, 1]]) {
    await pageDay(env, d, pathOf('peters-guide'), a, 0, b);
    await pageDay(env, d, pathOf('owners-post'), a * 2, d === day(-1) ? 40 : 0, b);
    await pageDay(env, d, pathOf('paulas-post'), 3, 0, 1);
    await pageDay(env, d, pathOf('small-post'), 2, 0, 1);
  }
  await siteVisitors(env, day(-1), 10);
  await siteVisitors(env, day(-6), 20);
  await siteVisitors(env, day(-7), 30);
  await ins(env, 'INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, 9, 1, 20, 4)', day(-1));
  await ins(env, 'INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, 10, 0, 20, 4)', day(-1));
  await ins(env, 'INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, 11, 50, 0, 1)', day(-1));
  await ins(env, 'INSERT INTO st_quality_day (day, accepted, consent_accept) VALUES (?, 100, 0)', day(-1));
  await ins(env, 'INSERT INTO st_quality_day (day, accepted, consent_accept) VALUES (?, 50, 3)', day(-6));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'read', 'peters-guide', 7)", day(-1));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'comment', 'owners-post', 2)", day(-1));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'standing:reaction:like', 'peters-guide', 3)", day(-1));
  await ins(env, "INSERT INTO st_page_src_day (day, path, channel, views) VALUES (?, ?, 'search', 20)", day(-1), pathOf('peters-guide'));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'search', 'necta results', 5, 0)", day(-1));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'search_none', 'heslb fomu', 2, 0)", day(-1));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'pdf_open', '', 4, 8)", day(-1));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'notfound', '/old-page/', 6, 0)", day(-1));
  await ins(env, "INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, 'country', 'TZ', 40, 0, 8)", day(-1));
  await ins(env, "INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, 'country', 'TZ', 20, 0, 4)", day(-6));
  await ins(env, "INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, 'country', '(other)', 3, 0, 0)", day(-6));
}

// Today's live points: 3 exact views of peters-guide by two visitors, 2 sampled (1 in 2) views of owners-post.
function todayPoints() {
  const h = eatHour(NOW);
  const ts = NOW - 5 * 60e3;
  return [
    point({ kind: 'v', day: TODAY, hour: h, path: pathOf('peters-guide'), visitor: HASH, group: GROUP, channel: 'search', country: 'TZ', timestamp: ts }),
    point({ kind: 'v', day: TODAY, hour: h, path: pathOf('peters-guide'), visitor: HASH, group: GROUP, channel: 'search', country: 'TZ', timestamp: ts }),
    point({ kind: 'v', day: TODAY, hour: h, path: pathOf('peters-guide'), visitor: `${HASH}2`, group: GROUP, channel: 'direct', country: 'KE', timestamp: ts }),
    point({ kind: 'v', day: TODAY, hour: h, path: pathOf('owners-post'), visitor: `${HASH}3`, group: GROUP, rate: 2, timestamp: ts }),
    point({ kind: 'v', day: TODAY, hour: h, path: pathOf('owners-post'), visitor: `${HASH}4`, group: GROUP, rate: 2, timestamp: ts }),
  ];
}

async function world(opts) {
  const s = setup({ ae: todayPoints(), ...opts });
  const t = await team(s.env);
  await publishedDrafts(s.env, t);
  await seedWeek(s.env);
  return { ...s, t };
}

const get = (env, who, path) => call(env, 'GET', path, { token: who.token });
const EVERY = ['/v1/stats/overview?range=week', '/v1/stats/realtime', '/v1/stats/posts?range=week', '/v1/stats/post/peters-guide?range=week',
  '/v1/stats/dim/country?range=week', '/v1/stats/dim/section?range=week', '/v1/stats/events?range=week', '/v1/stats/search-terms?range=week',
  '/v1/stats/notfound?range=week', '/v1/stats/quality'];

// Every key of an answer, at any depth. A field named `visitors` that holds a COUNT (a number or null: the real-time screen's
// "readers in the last 30 minutes / today") is not a visitor id, so it is left out; any other value under that name is listed.
function keysOf(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (!(k === 'visitors' && (x === null || typeof x === 'number'))) out.add(k);
      keysOf(x, out);
    }
  }
  return out;
}

// ---------------- roles ----------------

test('stats routes: owner and admin get every route, each in the common envelope', async () => {
  const { env, t } = await world();
  for (const who of [t.owner, t.admin]) {
    for (const path of EVERY) {
      const r = await get(env, who, path);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`);
      assert.equal(r.json.tz, 'Africa/Dar_es_Salaam', path);
      assert.ok(['counter', 'engage'].includes(r.json.source), path);
      for (const k of ['range', 'estimated', 'gaps', 'partial']) assert.ok(k in r.json, `${path} has ${k}`);
      assert.equal(typeof r.json.partial, 'boolean', path);
    }
  }
});

test('stats routes: a publisher gets 403 stats_forbidden from every route but their own posts', async () => {
  const { env, t, ae } = await world();
  const before = ae.queries.length;
  const refused = ['/v1/stats/overview?range=week', '/v1/stats/realtime', '/v1/stats/dim/country', '/v1/stats/dim/section', '/v1/stats/events',
    '/v1/stats/search-terms', '/v1/stats/notfound', '/v1/stats/quality', '/v1/stats/post/owners-post', '/v1/stats/post/paulas-post',
    '/v1/stats/post/no-such-post', // an unknown slug looks the same as someone else's
    // passing their own slug does not open a site-wide route
    '/v1/stats/quality?slug=peters-guide', '/v1/stats/search-terms?slug=peters-guide', '/v1/stats/overview?slug=peters-guide',
    // hostile values on a refused route are refused the same way (nothing is parsed first)
    "/v1/stats/overview?range=week'%20OR%201=1", '/v1/stats/dim/nonsense'];
  for (const path of refused) {
    const r = await get(env, t.pub, path);
    assert.equal(r.status, 403, path);
    assert.deepEqual(r.json, { error: 'stats_forbidden' }, path);
  }
  assert.equal(ae.queries.length, before, 'no AE question was asked for a refused publisher');
});

test("stats routes: a publisher's posts list holds only their own posts (deep scan: no other slug or title)", async () => {
  const { env, t } = await world();
  for (const sort of ['best', 'weakest', 'rising', 'falling', 'none']) {
    const r = await get(env, t.pub, `/v1/stats/posts?range=week&sort=${sort}`);
    assert.equal(r.status, 200, sort);
    for (const row of r.json.rows) assert.ok(['peters-guide', 'peters-second'].includes(row.slug), `${sort}: ${row.slug}`);
    const text = JSON.stringify(r.json);
    for (const [slug, title] of POSTS.filter(([, , , a]) => a !== 'Peter Pub')) {
      assert.ok(!text.includes(slug), `${sort}: ${slug} leaked`);
      assert.ok(!text.includes(title), `${sort}: ${title} leaked`);
      assert.ok(!text.includes(pathOf(slug)), `${sort}: path leaked`);
    }
  }
  const best = await get(env, t.pub, '/v1/stats/posts?range=week&sort=best');
  assert.deepEqual(best.json.rows.map((x) => x.slug), ['peters-guide']);
  assert.equal(best.json.rows[0].reads, 7);
  // their own post page, also deep-scanned
  const own = await get(env, t.pub, '/v1/stats/post/peters-guide?range=week');
  assert.equal(own.status, 200);
  const text = JSON.stringify(own.json);
  for (const [slug, title] of POSTS.filter(([, , , a]) => a !== 'Peter Pub')) {
    assert.ok(!text.includes(slug) && !text.includes(title), `${slug} leaked into the post page`);
  }
  assert.deepEqual(own.json.sources, [{ channel: 'search', views: 20 }]);
  assert.deepEqual(own.json.engage, { reads: 7, comments: 0, reactions: 3 });
  assert.equal(own.json.search, null);
  // Paula sees only hers
  const p2 = await get(env, t.pub2, '/v1/stats/posts?range=week&sort=best');
  assert.deepEqual(p2.json.rows.map((x) => x.slug), ['paulas-post']);
  assert.equal((await get(env, t.pub2, '/v1/stats/post/peters-guide')).status, 403);
});

test('stats scope: by user id (never by name), owner/admin all, publisher own slugs, earnings owner only', () => {
  const cat = { posts: new Map([['a', { authorId: 7, author: 'Peter Pub' }], ['b', { authorId: 8, author: 'Peter Pub' }], ['c', { authorId: null, author: 'Peter Pub' }]]) };
  const pub = { id: 7, role: 'publisher', name: 'Someone Else', profile_json: JSON.stringify({ name: 'Someone Else' }) };
  assert.deepEqual([...statsScope(pub, cat).slugs], ['a']); // the name on b and c does not matter
  assert.deepEqual([...statsScope({ id: '7', role: 'publisher' }, cat).slugs], []); // only an integer id counts
  assert.deepEqual([...statsScope({ role: 'publisher' }, cat).slugs], []);
  assert.deepEqual(statsScope({ role: 'admin' }, cat), { all: true, role: 'admin' });
  const s = statsScope(pub, cat);
  assert.doesNotThrow(() => assertStats(s, 'posts'));
  assert.doesNotThrow(() => assertStats(s, 'post', 'a'));
  for (const [route, slug] of [['post', 'b'], ['post', 'c'], ['post', undefined], ['overview'], ['quality'], ['earnings'], ['unknown']]) {
    assert.throws(() => assertStats(s, route, slug), (e) => e instanceof Response && e.status === 403, `${route} ${slug}`);
  }
  assert.throws(() => assertStats({ all: true, role: 'admin' }, 'earnings'), (e) => e.status === 403);
  assert.doesNotThrow(() => assertStats({ all: true, role: 'owner' }, 'earnings'));
  assert.throws(() => assertStats({ all: true, role: 'publisher' }, 'overview'), (e) => e.status === 403); // a forged flag is not enough
});

// ---------------- gaps, estimates, means ----------------

test('stats overview: gap days are listed with their state and never appear as 0 in the series', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(r.status, 200);
  const days = r.json.series.map((x) => x.day);
  for (const g of [day(-2), day(-3), day(-4), day(-5)]) {
    assert.ok(r.json.gaps.includes(g), `${g} is a gap`);
    assert.ok(!days.includes(g), `${g} is not in the series`);
  }
  const state = Object.fromEntries(r.json.states.map((x) => [x.day, x.state]));
  assert.equal(state[day(-2)], 'pending');
  assert.equal(state[day(-3)], 'failed');
  assert.equal(state[day(-4)], 'gave_up');
  assert.equal(state[day(-5)], 'no_points');
  assert.deepEqual(days, [day(-6), day(-1), TODAY]);
  assert.equal(r.json.since, day(-7));
  // today is live: 3 exact views and 4 estimated (2 points at 1 in 2)
  assert.deepEqual(r.json.series.at(-1), { day: TODAY, views: 3, viewsEst: 4 });
  // D1-only routes list today as a gap, not a zero
  const ev = await get(env, t.owner, '/v1/stats/events?range=week');
  assert.ok(ev.json.gaps.includes(TODAY));
  assert.equal(ev.json.states.find((x) => x.day === TODAY).state, 'not_rolled');
});

test('stats overview: AE down -> today is a gap (live_unavailable), never 0, and no error text leaks', async () => {
  const { env, t, ae } = await world();
  ae.fail = 503;
  const r = await get(env, t.owner, '/v1/stats/overview?range=today');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.series, []);
  assert.deepEqual(r.json.gaps, [TODAY]);
  assert.deepEqual(r.json.states, [{ day: TODAY, state: 'live_unavailable' }]);
  assert.equal(r.json.cards.avgDailyVisitors, null);
  assert.ok(!JSON.stringify(r.json).includes('failure') && !JSON.stringify(r.json).includes(TOKEN));
});

test('stats overview: a sampled day appears in estimated with its hours; partial when a day had consent accept', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  const e = r.json.estimated.find((x) => x.day === day(-1));
  assert.deepEqual(e, { day: day(-1), hours: [9, 10], rate: 4 });
  const live = r.json.estimated.find((x) => x.day === TODAY);
  assert.deepEqual(live, { day: TODAY, hours: [eatHour(NOW)], rate: 2 });
  assert.equal(r.json.cards.visitorsAtLeast, true);
  assert.equal(r.json.partial, true); // day(-6) had consent-accept views
  const y = await get(env, t.owner, '/v1/stats/overview?range=today');
  assert.equal(y.json.partial, false);
  // exact and estimated stay apart in the series
  assert.deepEqual(r.json.series.find((x) => x.day === day(-1)), { day: day(-1), views: 30 + 60 + 3 + 2, viewsEst: 40 });
});

test('stats overview: week avgDailyVisitors is the mean of daily visitors, not a sum', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  // data days: day(-6) 20, day(-1) 10, today live 2 distinct visitors (exact views with a hash; sampled points never
  // add visitors) -> mean (20 + 10 + 2) / 3
  assert.equal(r.json.cards.avgDailyVisitors, Math.round(((20 + 10 + 2) / 3) * 10) / 10);
  assert.notEqual(r.json.cards.avgDailyVisitors, 32);
  const all = await get(env, t.owner, '/v1/stats/overview?range=all');
  assert.equal(all.json.range.from, day(-7)); // 'all' starts at the first rolled day
  assert.equal(all.json.cards.avgDailyVisitors, Math.round(((30 + 20 + 10 + 2) / 4) * 10) / 10);
  // per post: the mean over the rolled data days of the range
  const posts = await get(env, t.owner, '/v1/stats/posts?range=week&sort=best');
  const pg = posts.json.rows.find((x) => x.slug === 'peters-guide');
  assert.equal(pg.avgDailyVisitors, (4 + 2) / 2);
  assert.equal(pg.views, 30 + 10 + 3); // two rolled days + today's live exact views
});

test('stats posts: best, weakest and none follow their rules (rising and falling: see the B1b fix tests)', async () => {
  const { env, t } = await world();
  const best = await get(env, t.owner, '/v1/stats/posts?range=week&sort=best');
  assert.equal(best.json.rows[0].slug, 'owners-post');
  assert.ok(!best.json.rows.some((x) => x.slug === 'quiet-post'));
  const weakest = await get(env, t.owner, '/v1/stats/posts?range=week&sort=weakest');
  assert.equal(weakest.json.rows[0].slug, 'quiet-post');
  assert.ok(!weakest.json.rows.some((x) => x.slug === 'peters-second'), 'a post under 30 days old is not "weakest"');
  const none = await get(env, t.owner, '/v1/stats/posts?range=week&sort=none');
  assert.deepEqual(none.json.rows.map((x) => x.slug), ['quiet-post']);
  assert.equal(none.json.range.from, day(-29));
  assert.equal((await get(env, t.owner, '/v1/stats/posts?range=all&sort=rising')).status, 400);
  // sources are named per field, never added together
  assert.deepEqual(best.json.sourceOf, { views: 'counter', viewsEst: 'counter', avgDailyVisitors: 'counter', reads: 'engage', comments: 'engage' });
});

// ---------------- privacy, hostile input, caps, cost ----------------

test('stats routes: no answer contains a visitor or group hash, or a field named visitor, vid, hash or ip', async () => {
  const { env, t } = await world();
  for (const who of [t.owner, t.pub]) {
    for (const path of [...EVERY, '/v1/stats/overview?range=today', '/v1/stats/post/peters-guide?range=today']) {
      const r = await get(env, who, path);
      if (r.status !== 200) continue;
      const text = JSON.stringify(r.json);
      assert.ok(!text.includes(HASH) && !text.includes(GROUP), `${path} carries a hash`);
      for (const k of keysOf(r.json)) assert.ok(!/^(visitor|visitors|vid|hash|ip|group)$/i.test(k) && !/hash|^ip/i.test(k), `${path}: field ${k}`);
    }
  }
});

test('stats routes: hostile or unknown range, sort, dim, slug and parameters are refused with 400 and never reach AE', async () => {
  const { env, t, ae } = await world();
  const bad = [
    ["/v1/stats/overview?range=week'%20OR%201=1", 'bad_range'],
    ['/v1/stats/overview?range=WEEK', 'bad_range'],
    ['/v1/stats/overview?range=week&range=all', 'bad_query'],
    ['/v1/stats/overview?range=', 'bad_range'],
    ['/v1/stats/overview?from=2020-01-01', 'bad_query'],
    ['/v1/stats/posts?sort=best;DROP%20TABLE%20users', 'bad_sort'],
    ['/v1/stats/posts?sort=views', 'bad_sort'],
    ["/v1/stats/dim/country'%20--", 'bad_dim'],
    ['/v1/stats/dim/visitor', 'bad_dim'],
    ['/v1/stats/dim/foo', 'bad_dim'],
    ['/v1/stats/dim/blob15', 'bad_dim'],
    ["/v1/stats/post/peters-guide'--", 'bad_slug'],
    ['/v1/stats/post/Peters-Guide', 'bad_slug'],
    ['/v1/stats/post/a%27b', 'bad_slug'],
    ['/v1/stats/post/peters-guide?range=forever', 'bad_range'],
    ['/v1/stats/realtime?range=week', 'bad_query'],
    ['/v1/stats/quality?range=1;2', 'bad_range'],
  ];
  const before = ae.queries.length;
  for (const [path, code] of bad) {
    const r = await get(env, t.owner, path);
    assert.equal(r.status, 400, path);
    assert.deepEqual(r.json, { error: code }, path);
  }
  assert.equal(ae.queries.length, before, 'no AE question for a refused request');
  // a good request's AE text holds only fixed shapes
  await get(env, t.owner, '/v1/stats/post/peters-guide?range=week');
  for (const q of ae.queries.slice(before)) assert.ok(!/OR 1=1|DROP|--|;/.test(q), q);
  assert.equal((await get(env, t.owner, '/v1/stats/nothing')).status, 404);
  assert.equal((await call(env, 'POST', '/v1/stats/overview', { token: t.owner.token })).status, 405);
  assert.equal((await call(env, 'GET', '/v1/stats/overview')).status, 401);
});

test('stats lists: capped at 200 rows with truncated: true', async () => {
  const { env, t } = await world();
  for (let i = 0; i < LIST_CAP + 30; i++) await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'notfound', ?, ?, 0)", day(-1), `/gone-${i}/`, 1000 - i);
  const r = await get(env, t.owner, '/v1/stats/notfound?range=week');
  assert.equal(r.json.rows.length, LIST_CAP);
  assert.equal(r.json.truncated, true);
  assert.deepEqual(r.json.rows[0], { path: '/gone-0/', n: 1000, nEst: 0, firstSeen: day(-1), lastSeen: day(-1) });
  const s = await get(env, t.owner, '/v1/stats/search-terms?range=week');
  assert.equal(s.json.truncated, false);
  assert.deepEqual(s.json.rows, [{ term: 'necta results', n: 5, nEst: 0, none: false }, { term: 'heslb fomu', n: 2, nEst: 0, none: true }]);
});

test('stats routes: each request uses at most two D1 batches after the session and a bounded number of AE questions', async () => {
  const { env, t, ae } = await world();
  let calls = 0;
  const db = env.DB;
  const wrap = (s) => ({
    bind: (...a) => wrap(s.bind(...a)),
    first: (...a) => { calls++; return s.first(...a); },
    all: (...a) => { calls++; return s.all(...a); },
    run: (...a) => { calls++; return s.run(...a); },
    _exec: (...a) => s._exec(...a),
  });
  env.DB = { prepare: (sql) => wrap(db.prepare(sql)), batch: (list) => { calls++; return db.batch(list); }, raw: db.raw };
  for (const path of EVERY) {
    calls = 0;
    const q0 = ae.queries.length;
    const r = await get(env, t.owner, path);
    assert.equal(r.status, 200, path);
    assert.ok(calls <= 6, `${path}: ${calls} D1 calls`); // whose website it is (1, src/sites.js guardFirstSite) + session (2, or 3 when it refreshes seen_at) + 2 batches (light, then heavy)
    // the real-time answer asks 4 (its window, its visitors, today's hours and today's visitors); the dim routes 2 (today's keys and
    // hours); the others 2 or fewer. Production shares these for 10 to 30 s (LIVE_CACHE_MS is 0 in these tests).
    assert.ok(ae.queries.length - q0 <= (path.includes('/realtime') ? 7 : 2), `${path}: ${ae.queries.length - q0} AE questions`);
  }
});

test('stats dim: rows with views and the mean of daily visitors; (other) and section carry no visitor figure', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/dim/country?range=week');
  const byKey = new Map(r.json.rows.map((x) => [x.key, x]));
  // the previous week was before the counter existed (every day not_counted): no figure, never 0. Today's live points (TZ 2,
  // KE 1 and two sampled views with no country) are inside the rows' views; the comparison windows are finished days only.
  assert.deepEqual(byKey.get('TZ'), { key: 'TZ', views: 62, viewsEst: 0, avgDailyVisitors: (8 + 4) / 2, complete: { views: 60, viewsEst: 0 }, previous: { views: null, viewsEst: null } });
  assert.deepEqual(byKey.get('(other)'), { key: '(other)', views: 3, viewsEst: 0, avgDailyVisitors: null, complete: { views: 3, viewsEst: 0 }, previous: { views: null, viewsEst: null } });
  // a key that only today has: its visitors over finished days are unknown (null, never 0)
  assert.equal(byKey.get('KE').views, 1);
  assert.equal(byKey.get('KE').avgDailyVisitors, null);
  assert.deepEqual([byKey.get('').views, byKey.get('').viewsEst], [0, 4]);
  assert.equal(r.json.rows.length, 4);
  assert.deepEqual(r.json.today, { views: 3, viewsEst: 4, until: r.json.today.until });
  assert.match(r.json.today.until, /^\d\d:\d\d$/);
  assert.equal(r.json.visitorsThrough, 'rolled');
  assert.ok(!r.json.gaps.includes(TODAY), 'today is read live, not a gap');
  const s = await get(env, t.owner, '/v1/stats/dim/section?range=week');
  assert.equal(s.json.rows[0].key, 'post/educational');
  assert.equal(s.json.rows[0].avgDailyVisitors, null);
});

test('stats dim: today is merged live (never added to a rolled day); AE down leaves today a gap and the rolled rows alone; the question is shared', async () => {
  const { env, t, ae } = await world();
  // the rolled rows alone: AE down, today is a gap with its reason, never zero
  ae.fail = 'network';
  const offC = await get(env, t.owner, '/v1/stats/dim/country?range=week');
  const offS = await get(env, t.owner, '/v1/stats/dim/section?range=week');
  ae.fail = null;
  assert.equal(offC.status, 200);
  assert.equal(offC.json.today, null);
  assert.ok(offC.json.states.some((s) => s.day === TODAY && s.state === 'live_unavailable'));
  // AE up: today's live views are added once to the rolled ones (today is never rolled: the rollup takes finished days only)
  const onC = await get(env, t.owner, '/v1/stats/dim/country?range=week');
  const onS = await get(env, t.owner, '/v1/stats/dim/section?range=week');
  assert.ok(onC.json.today.views + onC.json.today.viewsEst > 0);
  assert.equal(onC.json.rows.find((x) => x.key === 'TZ').views, offC.json.rows.find((x) => x.key === 'TZ').views + 2, 'two live TZ views');
  assert.equal(onC.json.rows.find((x) => x.key === 'KE').views, 1, 'a key only today has is a row of its own');
  assert.ok(!offC.json.rows.some((x) => x.key === 'KE'));
  // the section list merges the same way (the live paths are mapped to their section)
  assert.equal(onS.json.rows[0].key, offS.json.rows[0].key);
  assert.equal(onS.json.rows[0].views, offS.json.rows[0].views + 3);
  // the shared cache: a second request inside the window asks AE nothing (production TTL; the tests default to none)
  env.LIVE_CACHE_MS = 10_000;
  resetLiveCache();
  const q0 = ae.queries.length;
  await get(env, t.owner, '/v1/stats/dim/country?range=week');
  const q1 = ae.queries.length;
  assert.ok(q1 - q0 >= 1 && q1 - q0 <= 2, `${q1 - q0} questions`);
  await get(env, t.owner, '/v1/stats/dim/country?range=week');
  assert.equal(ae.queries.length, q1, 'the second request asked AE nothing');
  resetLiveCache();
});

test('stats events: counter and engage come back as two objects, estimates apart', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/events?range=week');
  assert.deepEqual(r.json.counter, { pdf_open: 4, results_centre: 0, results_cand: 0, search: 5, search_none: 2 });
  assert.equal(r.json.counterEst.pdf_open, 8);
  assert.deepEqual(r.json.engage, { reads: 7, comments: 2, reactions: 3, signups: 0, unsubscribes: 0 });
  assert.deepEqual(r.json.sourceOf, { counter: 'counter', counterEst: 'counter', engage: 'engage' });
});

test('stats realtime: the last 30 minutes per minute, pages with titles, sources, devices, browsers and arrivals (7 AE questions)', async () => {
  const { env, t, ae } = await world();
  const q0 = ae.queries.length;
  const r = await get(env, t.owner, '/v1/stats/realtime');
  assert.equal(r.status, 200);
  assert.equal(ae.queries.length - q0, 7);
  assert.equal(r.json.available, true);
  assert.deepEqual(r.json.sectionsUnavailable, []);
  assert.equal(r.json.minutes.length, 30);
  assert.equal(r.json.minutes.reduce((s, m) => s + m.views, 0), 3);
  assert.equal(r.json.minutes.reduce((s, m) => s + m.viewsEst, 0), 4);
  // oldest first, one whole minute apart, the last one is the current minute
  for (let i = 1; i < 30; i++) assert.equal(Date.parse(r.json.minutes[i].at) - Date.parse(r.json.minutes[i - 1].at), 60e3);
  assert.ok(Date.parse(r.json.minutes[29].at) <= Date.now() && Date.now() - Date.parse(r.json.minutes[29].at) < 60e3 + 1000);
  assert.equal(r.json.window.minutes, 30);
  assert.equal(r.json.window.from, r.json.minutes[0].at);
  assert.deepEqual(r.json.last30, { views: 3, viewsEst: 4, visitors: 2, people: 0 });
  assert.deepEqual([r.json.now, r.json.automated30, r.json.counting], [{ minutes: 5, people: 0 }, 0, { rate: null }]);
  assert.deepEqual(r.json.today, { day: TODAY, since: new Date(Date.parse(`${TODAY}T00:00:00Z`) - 3 * 3600e3).toISOString(), until: r.json.today.until, views: 3, viewsEst: 4, visitors: 2 });
  assert.match(r.json.today.until, /^\d\d:\d\d$/);
  assert.match(r.json.asOf, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(r.json.pages.find((x) => x.path === pathOf('peters-guide')), { path: pathOf('peters-guide'), title: 'Peter writes about revision', views: 3, viewsEst: 0 });
  assert.deepEqual(r.json.channels.find((x) => x.channel === 'search'), { channel: 'search', views: 2, viewsEst: 0 });
  assert.deepEqual(r.json.countries.find((x) => x.country === 'KE'), { country: 'KE', views: 1, viewsEst: 0 });
  // sources: channel + referrer host (the fixture has no host), devices and browsers: the fixture's defaults
  assert.deepEqual(r.json.sources.find((x) => x.channel === 'search'), { channel: 'search', host: '', views: 2, viewsEst: 0 });
  assert.ok(r.json.devices.length >= 1 && r.json.devices.every((x) => ['phone', 'tablet', 'laptop', 'wide', 'unknown'].includes(x.device) && 'views' in x && 'viewsEst' in x));
  assert.ok(r.json.browsers.length >= 1 && r.json.browsers.every((x) => typeof x.browser === 'string'));
  // the latest arrivals: newest first, 5 views in the fixture, only time, page, title, country, channel and device
  assert.equal(r.json.arrivals.length, 5);
  for (const a of r.json.arrivals) {
    assert.deepEqual(Object.keys(a).sort(), ['channel', 'country', 'device', 'path', 't', 'title']);
    assert.ok(Date.parse(a.t) >= Date.parse(r.json.window.from) && Date.parse(a.t) < Date.parse(r.json.window.to));
  }
  for (let i = 1; i < r.json.arrivals.length; i++) assert.ok(r.json.arrivals[i - 1].t >= r.json.arrivals[i].t);
  assert.equal(r.json.arrivals.filter((a) => a.path === pathOf('peters-guide')).length, 3);
  assert.equal(r.json.arrivals.find((a) => a.path === pathOf('peters-guide')).title, 'Peter writes about revision');
  const text = JSON.stringify(r.json);
  assert.ok(!text.includes(HASH) && !text.includes(GROUP));
  ae.fail = 'network';
  const down = await get(env, t.owner, '/v1/stats/realtime');
  assert.equal(down.json.available, false);
  assert.deepEqual(down.json.gaps, [TODAY]);
});

test('stats realtime: the 15 latest arrivals only; a window with no views is 30 zero minutes and no arrivals', async () => {
  const many = [];
  for (let i = 0; i < 40; i++) many.push(point({ kind: 'v', day: TODAY, hour: eatHour(NOW), path: pathOf('peters-guide'), visitor: `${HASH}${i}`, group: GROUP, channel: 'search', country: 'TZ', timestamp: Date.now() - 60e3 - i * 1000 }));
  const s = setup({ ae: many });
  const t = await team(s.env);
  const r = await get(s.env, t.owner, '/v1/stats/realtime');
  assert.equal(r.json.arrivals.length, 15);
  assert.equal(r.json.last30.views, 40);
  // the 15 newest, newest first (each one second older than the one before)
  const times = r.json.arrivals.map((a) => Date.parse(a.t));
  for (let i = 1; i < 15; i++) assert.equal(times[i - 1] - times[i], 1000);
  const empty = setup({ ae: [] });
  const t2 = await team(empty.env);
  const e = await get(empty.env, t2.owner, '/v1/stats/realtime');
  assert.equal(e.json.available, true);
  assert.deepEqual(e.json.arrivals, []);
  assert.equal(e.json.minutes.length, 30);
  assert.ok(e.json.minutes.every((m) => m.views === 0 && m.viewsEst === 0));
  assert.deepEqual(e.json.last30, { views: 0, viewsEst: 0, visitors: 0, people: 0 });
});

test('stats realtime: a failing optional question names its part and the rest still answers', async () => {
  const { env, t, ae } = await world();
  const real = ae.fetch.bind(ae);
  // refuse only the distinct-visitors questions (the 30-minute one and today's)
  ae.fetch = async (url, init) => (String(init?.body).includes('COUNT(DISTINCT') ? new Response('nope', { status: 500 }) : real(url, init));
  const r = await get(env, t.owner, '/v1/stats/realtime');
  assert.equal(r.status, 200);
  assert.equal(r.json.available, true);
  assert.deepEqual(r.json.sectionsUnavailable, ['visitors', 'people']);
  assert.equal(r.json.last30.visitors, null);
  assert.equal(r.json.last30.people, null);
  assert.equal(r.json.now.people, null);
  assert.equal(r.json.today.visitors, null);
  assert.equal(r.json.last30.views, 3);
  assert.equal(r.json.arrivals.length, 5);
  // and today's views by hour
  ae.fetch = async (url, init) => (String(init?.body).includes('hour') && !String(init?.body).includes('timestamp AS t') ? new Response('nope', { status: 500 }) : real(url, init));
  const r2 = await get(env, t.owner, '/v1/stats/realtime');
  assert.equal(r2.json.available, true);
  assert.equal(r2.json.today, null);
  assert.ok(r2.json.sectionsUnavailable.includes('today'));
  assert.ok(r2.json.pages.length > 0);
  ae.fetch = real;
});

test('stats realtime: the answer is shared for a moment per server (one question set), and a slow lane for the rest', async () => {
  const { env, t, ae } = await world();
  env.LIVE_CACHE_MS = 10_000; // shared (the test helper sets 0)
  resetLiveCache();
  const q0 = ae.queries.length;
  const a = await get(env, t.owner, '/v1/stats/realtime');
  const q1 = ae.queries.length;
  assert.equal(q1 - q0, 7);
  const b = await get(env, t.owner, '/v1/stats/realtime');
  assert.equal(ae.queries.length, q1, 'the second request in the same moment asked AE nothing');
  assert.deepEqual(b.json, a.json);
  // the overview needs today's hours and visitors: the real-time answer already asked them (shared lane)
  await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.ok(ae.queries.length - q1 <= 1, `overview asked ${ae.queries.length - q1}`);
  // a failed answer is never kept
  resetLiveCache();
  ae.fail = 'network';
  assert.equal((await get(env, t.owner, '/v1/stats/realtime')).json.available, false);
  ae.fail = null;
  assert.equal((await get(env, t.owner, '/v1/stats/realtime')).json.available, true);
  resetLiveCache();
});

test('stats realtime: the reader count is fresh after 4 s, the views after 9 s, the rest after 60 s; a new minute asks the views again', async (tt) => {
  const { env, t, ae } = await world();
  env.LIVE_CACHE_MS = undefined; // production's own times
  resetLiveCache();
  const start = Math.floor(Date.now() / 60e3) * 60e3 + 1000;
  let at = start;
  tt.mock.method(Date, 'now', () => at);
  const asked = async (ms) => {
    at = start + ms;
    const q = ae.queries.length;
    const r = await get(env, t.owner, '/v1/stats/realtime');
    assert.equal(r.json.available, true, JSON.stringify(r.json.realtime));
    return ae.queries.length - q;
  };
  assert.equal(await asked(0), 7);
  assert.equal(await asked(3000), 0, 'shared by everybody for a moment');
  assert.equal(await asked(5000), 1, 'only the reader count');
  assert.equal(await asked(10_000), 2, 'the reader count and the views');
  assert.equal(await asked(55_000), 2);
  assert.equal(await asked(59_500), 2, 'the window moved by a minute: kept views would lie outside it');
  assert.equal(await asked(64_600), 6, 'the slow figures again; the views are 5 s old');
  resetLiveCache();
});

test('stats realtime: people are the visitors who sent the person signal, robots are said apart, and the counter rate is told', async () => {
  const ago = (min) => Date.now() - min * 60e3;
  const base = { day: TODAY, hour: eatHour(NOW), path: pathOf('peters-guide'), channel: 'direct', country: 'TZ' };
  const s = setup({ ae: [
    point({ ...base, kind: 'v', visitor: 'a', group: 'g', timestamp: ago(1) }),
    point({ ...base, kind: 'v', visitor: 'b', group: 'g', timestamp: ago(1) }),
    point({ ...base, kind: 'e', event: 'alive', event_key: '1', visitor: 'a', group: 'g', timestamp: ago(1) }),
    point({ ...base, kind: 'e', event: 'alive', event_key: '2', visitor: 'a', group: 'g', timestamp: ago(1) }), // the same person again
    point({ ...base, kind: 'e', event: 'alive', event_key: '1', visitor: 'c', group: 'g', timestamp: ago(20) }), // earlier, not "now"
    point({ kind: 'x', day: TODAY, hour: eatHour(NOW), event: 'bot_ua', rate: 50, timestamp: ago(2) }),
  ] });
  const t = await team(s.env);
  await s.env.DB.prepare("INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (1, '2026-12-13', 4, 'committed: x', 'abc'), (2, '2026-12-13', 0, 'limit: y', NULL)").run();
  const r = await get(s.env, t.owner, '/v1/stats/realtime');
  assert.deepEqual(r.json.now, { minutes: 5, people: 1 });
  assert.equal(r.json.last30.people, 2);
  assert.equal(r.json.automated30, 50);
  assert.deepEqual(r.json.counting, { rate: 4 }, 'the last rate that was really committed');
});

test('stats overview: real readers per finished day, and null before the signal existed', async () => {
  const { env, t } = await world();
  const d = (n) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86400e3).toISOString().slice(0, 10);
  const before = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(before.json.people, null);
  await env.DB.prepare("INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'site', 'people', 10, 0), (?, 'site', 'people', 30, 0)").bind(d(1), d(2)).run();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.deepEqual([r.json.people.since, r.json.people.days, r.json.people.avg], [d(2), 2, 20]);
  assert.deepEqual(r.json.people.series.filter((x) => x.people !== null), [{ day: d(2), people: 30 }, { day: d(1), people: 10 }]);
  assert.ok(r.json.people.series.every((x) => x.day !== TODAY));
});

test('stats quality: job states, rate log, budget and cap time, with secrets masked and no raw tokens', async () => {
  const { env, t } = await world();
  const utc = new Date(NOW).toISOString().slice(0, 10);
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('engage', ?, 'failed', 1, 0, ?, ?)", day(-1), NOW - 60e3, `engage_failed (status 401) ${TOKEN}`);
  await ins(env, "INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'lost', 1, 0, ?, 'lost')", day(-95), NOW - 5000e3);
  await ins(env, "INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, 2, 'counter 36,000 >= 70% of the share', 'abc123')", NOW - 600e3, utc);
  await ins(env, "INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, 0, 'pending: account 85,000 >= 85,000', NULL)", NOW - 300e3, utc);
  await ins(env, 'INSERT INTO st_budget (utc_day, counter, account, at) VALUES (?, 36000, 86000, ?)', utc, NOW - 300e3);
  await ins(env, 'UPDATE st_quality_day SET bot_ua = 7, capped = 3, dnt = 2 WHERE day = ?', day(-1));
  const r = await get(env, t.owner, '/v1/stats/quality');
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.json).includes(TOKEN), 'the token never leaves');
  const eng = r.json.sources.find((x) => x.id === 'engage');
  assert.equal(eng.connected, false); // no ENGAGE_ORIGIN in this env
  assert.match(eng.lastError, /\[secret\]/);
  assert.equal(r.json.sources.find((x) => x.id === 'counter').connected, true);
  assert.deepEqual(r.json.sources.find((x) => x.id === 'adsense'), { id: 'adsense', connected: false, lastSync: null, lastError: null });
  assert.ok(r.json.jobs.some((x) => x.status === 'lost') && r.json.jobs.some((x) => x.status === 'gave_up'));
  assert.ok(r.json.jobs.every((x) => ['failed', 'lost', 'gave_up'].includes(x.status)));
  assert.equal(r.json.rate.now, 0);
  assert.equal(r.json.rate.log.length, 2);
  assert.deepEqual(r.json.budget, { utcDay: utc, counter: 36000, account: 86000, share: 40000, shareDefault: false, at: new Date(NOW - 300e3).toISOString() });
  assert.equal(r.json.capHitAt, new Date(NOW - 300e3).toISOString());
  const d1 = r.json.days.find((x) => x.day === day(-1));
  assert.deepEqual(d1, { day: day(-1), accepted: 100, setAside: { bot_ua: 7, flood: 0, bad_body: 0, unknown_event: 0 }, capped: 3, dnt: 2, consentAccept: 0 });
});

// ---------------- fix round 1: scope by id, post mean, trimmed, realtime format ----------------

test('stats scope: a renamed publisher keeps their posts; a new publisher who takes the old name gets none of them', async () => {
  const { env, t } = await world();
  assert.deepEqual(await slugsFor(env, t.pub), ['peters-guide', 'peters-second']);
  // Peter renames himself, the name "Peter Pub" is free, and a new publisher takes it
  await ins(env, 'UPDATE users SET profile_json = ?, name = ?, name_key = ?, slug = ? WHERE id = ?', JSON.stringify({ name: 'Peter Renamed', slug: 'peter-renamed', roleLine: 'Writer', bio: 'Writer' }), 'Peter Renamed', 'peter renamed', 'peter-renamed', t.pub.id);
  const thief = await ready(env, 'thief@example.com', 'Peter Pub', 'publisher');
  assert.deepEqual(await slugsFor(env, thief), []);
  assert.equal((await get(env, thief, '/v1/stats/post/peters-guide')).status, 403);
  assert.deepEqual(await slugsFor(env, t.pub), ['peters-guide', 'peters-second']);
  assert.equal((await get(env, t.pub, '/v1/stats/post/peters-guide')).status, 200);
});

test('stats scope: no author id, an unpublished draft, or an older published draft never grants scope', async () => {
  const { env, t } = await world();
  // quiet-post: newest published draft names Peter but carries no user id (published before 0015, or not a member)
  await published(env, 'q1', 'quiet-post', null, 'Peter Pub', NOW - 60e3, { author: 'Peter Pub' });
  // small-post: an open draft by Peter that claims the post (a publisher controls drafts: never scope)
  await ins(env, "INSERT INTO drafts (id, slug, live_slug, author_id, data_json, body, status, updated_at, published_author_id, published_author) VALUES ('s1', 'small-post', 'small-post', ?, ?, '', 'draft', ?, ?, 'Peter Pub')",
    t.pub.id, JSON.stringify({ author: 'Peter Pub' }), NOW, t.pub.id);
  // paulas-post: an OLDER published draft with Peter's id; the newest (Paula's, from publishedDrafts) wins
  await published(env, 'p0', 'paulas-post', t.pub.id, 'Peter Pub', NOW - 900 * 86400e3);
  assert.deepEqual(await slugsFor(env, t.pub), ['peters-guide', 'peters-second']);
  for (const slug of ['quiet-post', 'small-post', 'paulas-post']) assert.equal((await get(env, t.pub, `/v1/stats/post/${slug}`)).status, 403, slug);
  // and the newest published draft decides when it moves a post TO someone
  await published(env, 'p2', 'paulas-post', t.pub.id, 'Peter Pub', NOW);
  assert.deepEqual(await slugsFor(env, t.pub), ['paulas-post', 'peters-guide', 'peters-second']);
  assert.deepEqual(await slugsFor(env, t.pub2), []);
  // owner and admin see the display name of the newest published draft, null when none is known
  const rows = (await get(env, t.owner, '/v1/stats/posts?range=all&sort=weakest')).json.rows;
  assert.equal(rows.find((x) => x.slug === 'quiet-post').author, 'Peter Pub');
  assert.equal(rows.find((x) => x.slug === 'owners-post').author, 'Mclean Mbaga');
});

test('stats post: avgDailyVisitors is the mean over the data days, and a trimmed day is named', async () => {
  const { env, t } = await world();
  await ins(env, "UPDATE st_jobs SET error = 'trimmed (answers over 300 KB after events)' WHERE job = 'rollup' AND day = ?", day(-6));
  const r = await get(env, t.owner, '/v1/stats/post/peters-guide?range=week');
  // data days day(-6) 2 visitors, day(-1) 4, today live 2 (HASH and HASH2) -> (2 + 4 + 2) / 3
  assert.equal(r.json.cards.avgDailyVisitors, Math.round(((2 + 4 + 2) / 3) * 10) / 10);
  assert.notEqual(r.json.cards.avgDailyVisitors, 8);
  assert.ok(r.json.states.some((x) => x.day === day(-6) && x.state === 'trimmed'));
  assert.ok(r.json.series.some((x) => x.day === day(-6)), 'a trimmed day is data, not a gap');
  assert.ok(!r.json.gaps.includes(day(-6)));
  const o = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.deepEqual(o.json.states.find((x) => x.day === day(-6)), { day: day(-6), state: 'trimmed' });
});

test('stats realtime: an AE answer whose time is in another shape is refused, visibly, never as zeros', async () => {
  const { env, t, ae } = await world();
  const real = ae.fetch.bind(ae);
  // the window's own question is the one with `timestamp AS t`; its seconds must be 'YYYY-MM-DD HH:MM:SS' inside the window
  for (const shape of [(m) => m.replace(' ', 'T'), (m) => `${Date.parse(`${m.replace(' ', 'T')}Z`) / 1000}`, (m) => `${m}.000`, () => '1999-01-01 00:00:00']) {
    ae.fetch = async (url, init) => {
      const res = await real(url, init);
      if (!String(init?.body).includes('timestamp AS t')) return res;
      const body = await res.json();
      body.data = body.data.map((x) => ({ ...x, t: shape(x.t) }));
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const r = await get(env, t.owner, '/v1/stats/realtime');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.realtime, { unavailable: true, reason: 'unexpected_ae_format' });
    assert.equal(r.json.available, false);
    assert.deepEqual(r.json.minutes, []);
    assert.deepEqual(r.json.gaps, [TODAY]);
  }
  ae.fetch = real;
  const ok = await get(env, t.owner, '/v1/stats/realtime');
  assert.deepEqual(ok.json.realtime, { unavailable: false });
  ae.fail = 503;
  assert.deepEqual((await get(env, t.owner, '/v1/stats/realtime')).json.realtime, { unavailable: true, reason: 'ae_unavailable' });
});

// ---------------- B1b: previous period, visitors per day, post sparklines, 404 first/last seen ----------------
// Comparison windows use complete days only: `complete` is the same number of days as the range ending YESTERDAY, and
// `previous` the same number of days before it. Today so far is `today`, apart. 'all' has no previous range (null).

const engageDone = (env, d) => ins(env, "INSERT OR REPLACE INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('engage', ?, 'done', 1, 1, ?, NULL)", d, NOW - 3600e3);
const span = (a, b) => { const out = []; for (let i = a; i <= b; i++) out.push(day(i)); return out; };

test('stats overview B1b: complete and previous windows end yesterday, with their own estimated, gaps and states', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(r.status, 200);
  const c = r.json.complete;
  assert.deepEqual(c.range, { from: day(-7), to: day(-1) });
  assert.equal(c.views, 95 + 35 + 20);
  assert.equal(c.viewsEst, 40);
  assert.equal(c.visitorsAvg, 20); // (10 + 20 + 30) / 3
  assert.deepEqual(c.gaps, [day(-5), day(-4), day(-3), day(-2)]);
  assert.deepEqual(c.estimated, [{ day: day(-1), hours: [9, 10], rate: 4 }]);
  assert.equal(c.partial, true);
  assert.deepEqual(c.series.map((x) => x.day), span(-7, -1));
  for (const g of c.gaps) assert.deepEqual(c.series.find((x) => x.day === g), { day: g, views: null, viewsEst: null }, `${g} is null, never 0`);
  assert.ok(!c.series.some((x) => x.day === TODAY), 'today is never in a comparison window');
  // the previous 7 days were before the counter existed: every day a gap named not_counted, no number
  const p = r.json.previous;
  assert.deepEqual(p.range, { from: day(-14), to: day(-8) });
  assert.equal(p.views, null);
  assert.equal(p.viewsEst, null);
  assert.equal(p.visitorsAvg, null);
  assert.deepEqual(p.gaps, span(-14, -8));
  assert.ok(p.states.every((x) => x.state === 'not_counted'));
  assert.ok(p.series.every((x) => x.views === null && x.viewsEst === null));
  // today so far, apart, with the time it runs to
  assert.equal(r.json.today.views, 3);
  assert.equal(r.json.today.viewsEst, 4);
  assert.match(r.json.today.until, /^\d{2}:\d{2}$/);
  // the B1 fields keep their meaning
  assert.deepEqual(r.json.series.map((x) => x.day), [day(-6), day(-1), TODAY]);
  assert.equal(r.json.range.from, day(-6));
});

test('stats overview B1b: previous window with data, gaps and a sampled day; engaged reads in their own engage object', async () => {
  const { env, t } = await world();
  await done(env, day(-10));
  await pageDay(env, day(-10), pathOf('owners-post'), 12, 6, 3);
  await siteVisitors(env, day(-10), 9);
  await ins(env, 'INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, 14, 0, 6, 2)', day(-10));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'read', 'owners-post', 4)", day(-10));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'comment', 'owners-post', 9)", day(-10));
  for (const d of span(-7, -1)) await engageDone(env, d);
  await engageDone(env, day(-10));
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  const p = r.json.previous;
  assert.equal(p.views, 12);
  assert.equal(p.viewsEst, 6);
  assert.equal(p.visitorsAvg, 9);
  assert.deepEqual(p.estimated, [{ day: day(-10), hours: [14], rate: 2 }]);
  assert.deepEqual(p.gaps, [...span(-14, -11), day(-9), day(-8)]);
  const st = Object.fromEntries(p.states.map((x) => [x.day, x.state]));
  assert.equal(st[day(-12)], 'not_counted');
  assert.equal(st[day(-9)], 'pending');
  assert.equal(p.partial, false);
  assert.deepEqual(p.series.find((x) => x.day === day(-10)), { day: day(-10), views: 12, viewsEst: 6 });
  // engage stays its own source, never added to counter figures
  assert.deepEqual(r.json.complete.engaged, { source: 'engage', readsDay: 'utc', reads: 7, gaps: [] });
  assert.deepEqual(p.engaged, { source: 'engage', readsDay: 'utc', reads: 4, gaps: [...span(-14, -11), day(-9), day(-8)] });
  assert.equal(r.json.complete.views, 150, 'engaged reads are not in views');
});

test('stats overview B1b: visitors per day, gap days null, sampled days marked atLeast', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.deepEqual(r.json.visitorsSeries, [
    { day: day(-6), dailyVisitors: 20, atLeast: false },
    { day: day(-5), dailyVisitors: null, atLeast: false },
    { day: day(-4), dailyVisitors: null, atLeast: false },
    { day: day(-3), dailyVisitors: null, atLeast: false },
    { day: day(-2), dailyVisitors: null, atLeast: false },
    { day: day(-1), dailyVisitors: 10, atLeast: true },
    { day: TODAY, dailyVisitors: 2, atLeast: true },
  ]);
  // the comparison windows carry their own visitors per day
  assert.ok(r.json.previous.visitorsSeries.every((x) => x.dailyVisitors === null));
  assert.deepEqual(r.json.complete.visitorsSeries.find((x) => x.day === day(-7)), { day: day(-7), dailyVisitors: 30, atLeast: false });
});

test('stats overview B1b: range all has previous and complete null; range today compares yesterday with the day before; AE down', async () => {
  const { env, t, ae } = await world();
  const all = await get(env, t.owner, '/v1/stats/overview?range=all');
  assert.equal(all.json.previous, null);
  assert.equal(all.json.complete, null);
  assert.equal(all.json.today.views, 3);
  const td = await get(env, t.owner, '/v1/stats/overview?range=today');
  assert.deepEqual(td.json.complete.range, { from: day(-1), to: day(-1) });
  assert.equal(td.json.complete.views, 95);
  assert.deepEqual(td.json.previous.range, { from: day(-2), to: day(-2) });
  assert.deepEqual(td.json.previous.gaps, [day(-2)]);
  assert.equal(td.json.previous.views, null);
  ae.fail = 503;
  const down = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(down.json.today, null, 'no live figures: no today object, never zeros');
  assert.equal(down.json.visitorsSeries.at(-1).dailyVisitors, null);
  assert.equal(down.json.complete.views, 150, 'complete days do not depend on AE');
});

test('stats posts B1b: spark = the last 30 complete days per row, null on gap days, 0 on a rolled day with no views', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/posts?range=week&sort=weakest');
  assert.deepEqual(r.json.sparkWindow.range, { from: day(-30), to: day(-1) });
  const days = span(-30, -1);
  assert.deepEqual(r.json.sparkWindow.gaps, days.filter((d) => ![day(-7), day(-6), day(-1)].includes(d)));
  assert.deepEqual(r.json.sparkWindow.estimated, [{ day: day(-1), hours: [9, 10], rate: 4 }]);
  const want = (vals) => days.map((d) => (d in vals ? vals[d] : null));
  const best = await get(env, t.owner, '/v1/stats/posts?range=week&sort=best');
  const pg = best.json.rows.find((x) => x.slug === 'peters-guide');
  assert.deepEqual(pg.spark, want({ [day(-7)]: 5, [day(-6)]: 10, [day(-1)]: 30 }));
  assert.deepEqual(pg.sparkEst, want({ [day(-7)]: 0, [day(-6)]: 0, [day(-1)]: 0 }));
  const op = best.json.rows.find((x) => x.slug === 'owners-post');
  assert.deepEqual(op.sparkEst, want({ [day(-7)]: 0, [day(-6)]: 0, [day(-1)]: 40 }));
  // a rolled day with no row for the path is a real 0; a gap day stays null
  assert.deepEqual(r.json.rows.find((x) => x.slug === 'quiet-post').spark, want({ [day(-7)]: 0, [day(-6)]: 0, [day(-1)]: 0 }));
  for (const x of [...r.json.rows, ...best.json.rows]) assert.equal(x.spark.length, 30);
  assert.ok(!JSON.stringify(r.json.sparkWindow).includes('/post/'), 'the window holds no per-path data');
});

test("stats posts B1b: a publisher's sparks are their own posts only", async () => {
  const { env, t } = await world();
  for (const sort of ['best', 'weakest', 'none']) {
    const r = await get(env, t.pub, `/v1/stats/posts?range=week&sort=${sort}`);
    assert.equal(r.status, 200);
    for (const x of r.json.rows) assert.ok(['peters-guide', 'peters-second'].includes(x.slug));
    const text = JSON.stringify(r.json);
    for (const [slug] of POSTS.filter(([, , , a]) => a !== 'Peter Pub')) assert.ok(!text.includes(slug) && !text.includes(pathOf(slug)), `${sort}: ${slug}`);
  }
  const r = await get(env, t.pub, '/v1/stats/posts?range=week&sort=best');
  const pg = r.json.rows.find((x) => x.slug === 'peters-guide');
  assert.equal(pg.spark.at(-1), 30, "Peter's own number, not the owner's 60");
  assert.ok(!pg.spark.includes(60));
  assert.equal(r.json.rows.length, 1);
});

test('stats dim B1b: complete and previous totals per row, with their own estimated and gaps; all -> null', async () => {
  const { env, t } = await world();
  await done(env, day(-10));
  await ins(env, "INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, 'country', 'TZ', 15, 2, 3)", day(-10));
  await ins(env, 'INSERT INTO st_hour (day, hour, views, views_est, rate_max) VALUES (?, 8, 0, 2, 2)', day(-10));
  await ins(env, "INSERT INTO st_dim_day (day, dim, key, views, views_est, visitors) VALUES (?, 'country', 'TZ', 1, 0, 1)", day(-7));
  const r = await get(env, t.owner, '/v1/stats/dim/country?range=week');
  const rows = new Map(r.json.rows.map((x) => [x.key, x]));
  assert.deepEqual(rows.get('TZ'), { key: 'TZ', views: 62, viewsEst: 0, avgDailyVisitors: (8 + 4) / 2, complete: { views: 61, viewsEst: 0 }, previous: { views: 15, viewsEst: 2 } });
  assert.deepEqual(rows.get('(other)'), { key: '(other)', views: 3, viewsEst: 0, avgDailyVisitors: null, complete: { views: 3, viewsEst: 0 }, previous: { views: 0, viewsEst: 0 } });
  // today's live keys have no finished-day figure in either window
  for (const k of ['', 'KE']) assert.deepEqual([rows.get(k).complete, rows.get(k).previous], [{ views: 0, viewsEst: 0 }, { views: 0, viewsEst: 0 }], k);
  assert.deepEqual(r.json.complete.range, { from: day(-7), to: day(-1) });
  assert.deepEqual(r.json.complete.gaps, [day(-5), day(-4), day(-3), day(-2)]);
  assert.deepEqual(r.json.previous.range, { from: day(-14), to: day(-8) });
  assert.deepEqual(r.json.previous.gaps, [...span(-14, -11), day(-9), day(-8)]);
  assert.deepEqual(r.json.previous.estimated, [{ day: day(-10), hours: [8], rate: 2 }]);
  assert.ok(!r.json.complete.gaps.includes(TODAY) && !r.json.previous.gaps.includes(TODAY));
  const s = await get(env, t.owner, '/v1/stats/dim/section?range=week');
  assert.deepEqual(s.json.rows[0].complete, { views: 150, viewsEst: 40 });
  const all = await get(env, t.owner, '/v1/stats/dim/country?range=all');
  assert.equal(all.json.previous, null);
  assert.equal(all.json.complete, null);
  for (const x of all.json.rows) assert.ok(x.previous === null && x.complete === null);
});

test('stats events B1b: complete and previous totals per event, engage in its own object with its own gaps', async () => {
  const { env, t } = await world();
  await done(env, day(-10));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'pdf_open', '', 2, 1)", day(-10));
  await ins(env, "INSERT INTO st_engage_day (day, kind, slug, n) VALUES (?, 'read', 'x', 5)", day(-9));
  for (const d of span(-7, -1)) await engageDone(env, d);
  await engageDone(env, day(-9));
  const r = await get(env, t.owner, '/v1/stats/events?range=week');
  const c = r.json.complete;
  assert.deepEqual(c.range, { from: day(-7), to: day(-1) });
  assert.deepEqual(c.counter, { pdf_open: 4, results_centre: 0, results_cand: 0, search: 5, search_none: 2 });
  assert.equal(c.counterEst.pdf_open, 8);
  assert.deepEqual(c.engage, { source: 'engage', readsDay: 'utc', reads: 7, comments: 2, reactions: 3, signups: 0, unsubscribes: 0, gaps: [] });
  const p = r.json.previous;
  assert.deepEqual(p.range, { from: day(-14), to: day(-8) });
  assert.equal(p.counter.pdf_open, 2);
  assert.equal(p.counterEst.pdf_open, 1);
  assert.deepEqual(p.gaps, [...span(-14, -11), day(-9), day(-8)]);
  assert.equal(p.engage.reads, 5);
  assert.deepEqual(p.engage.gaps, [...span(-14, -10), day(-8)]);
  // the B1 fields keep their meaning
  assert.deepEqual(r.json.counter, { pdf_open: 4, results_centre: 0, results_cand: 0, search: 5, search_none: 2 });
  const all = await get(env, t.owner, '/v1/stats/events?range=all');
  assert.equal(all.json.previous, null);
  assert.equal(all.json.complete, null);
});

test('stats notfound B1b: first and last seen day per path within the range', async () => {
  const { env, t } = await world();
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'notfound', '/old-page/', 2, 0)", day(-6));
  await ins(env, "INSERT INTO st_event_day (day, kind, key, n, n_est) VALUES (?, 'notfound', '/old-page/', 2, 0)", day(-20)); // outside the week
  const r = await get(env, t.owner, '/v1/stats/notfound?range=week');
  assert.deepEqual(r.json.rows, [{ path: '/old-page/', n: 8, nEst: 0, firstSeen: day(-6), lastSeen: day(-1) }]);
  assert.equal(r.json.seenWithin, 'range');
  const m = await get(env, t.owner, '/v1/stats/notfound?range=month');
  assert.deepEqual(m.json.rows[0], { path: '/old-page/', n: 10, nEst: 0, firstSeen: day(-20), lastSeen: day(-1) });
  // search terms keep their B1 shape
  const s = await get(env, t.owner, '/v1/stats/search-terms?range=week');
  assert.deepEqual(s.json.rows[0], { term: 'necta results', n: 5, nEst: 0, none: false });
});

test('stats B1b: statements per D1 batch stay bounded (light + rows estimate first, then the heavy ones: overview 8+2, posts 6+4, dim 5+2, events 6+4, lists 5+1)', async () => {
  const { env, t } = await world();
  const db = env.DB;
  let sizes = [];
  env.DB = { prepare: (sql) => db.prepare(sql), batch: (list) => { sizes.push(list.length); return db.batch(list); }, raw: db.raw };
  const want = { '/v1/stats/overview?range=week': [8, 2], '/v1/stats/posts?range=week': [6, 4], '/v1/stats/dim/country?range=week': [5, 2],
    '/v1/stats/dim/section?range=week': [5, 2], '/v1/stats/events?range=week': [6, 4], '/v1/stats/notfound?range=week': [5, 1], '/v1/stats/search-terms?range=week': [5, 1],
    '/v1/stats/dim/country?range=all': [5, 1], '/v1/stats/events?range=all': [6, 2], '/v1/stats/posts?range=week&sort=rising': [6, 4] };
  for (const [path, n] of Object.entries(want)) {
    sizes = [];
    const r = await get(env, t.owner, path);
    assert.equal(r.status, 200, path);
    assert.deepEqual(sizes, n, path);
  }
});

test('stats B1b: a publisher is still refused overview, dim, events and notfound; no new query parameter exists', async () => {
  const { env, t } = await world();
  for (const path of ['/v1/stats/overview?range=all', '/v1/stats/overview?range=today', '/v1/stats/dim/country?range=month', '/v1/stats/events?range=year',
    '/v1/stats/notfound?range=all', '/v1/stats/overview?previous=1']) {
    const r = await get(env, t.pub, path);
    assert.equal(r.status, 403, path);
    assert.deepEqual(r.json, { error: 'stats_forbidden' }, path);
  }
  assert.deepEqual((await get(env, t.pub, '/v1/stats/posts?spark=0')).json, { error: 'bad_query' });
  assert.deepEqual((await get(env, t.owner, '/v1/stats/overview?previous=1')).json, { error: 'bad_query' });
});

// ---------------- B1b fix round 1: dim nulls, complete-day rising/falling, rows-read budget ----------------

test('stats overview B1b fix: the comparison windows mark sampled days atLeast in their visitors per day', async () => {
  const { env, t } = await world();
  const r = await get(env, t.owner, '/v1/stats/overview?range=week');
  // day(-1) has sampled hours (9 and 10 at 1 in 4); day(-6) and day(-7) do not
  assert.deepEqual(r.json.complete.visitorsSeries.find((x) => x.day === day(-1)), { day: day(-1), dailyVisitors: 10, atLeast: true });
  assert.deepEqual(r.json.complete.visitorsSeries.find((x) => x.day === day(-6)), { day: day(-6), dailyVisitors: 20, atLeast: false });
});

test('stats dim B1b fix: a comparison window with no data day gives null per row, never 0 (country and section)', async () => {
  const { env, t } = await world();
  for (const path of ['/v1/stats/dim/country?range=week', '/v1/stats/dim/section?range=week']) {
    const r = await get(env, t.owner, path);
    assert.ok(r.json.previous.states.every((x) => x.state === 'not_counted'), path);
    assert.ok(r.json.rows.length > 0, path);
    for (const x of r.json.rows) {
      assert.deepEqual(x.previous, { views: null, viewsEst: null }, `${path} ${x.key}`);
      assert.notEqual(x.complete.views, null, `${path} ${x.key}: the complete window has data`);
    }
  }
});

// A world where every day of the last 20 is rolled, for exact rising / falling.
async function trendWorld() {
  const s = setup({ ae: todayPoints() });
  const t = await team(s.env);
  await publishedDrafts(s.env, t);
  for (const d of span(-20, -1)) await done(s.env, d);
  const per = { 'owners-post': [10, 5], 'peters-guide': [2, 4], 'paulas-post': [1, 1], 'small-post': [20, 10], 'quiet-post': [15, 8] };
  for (const [slug, [now, before]] of Object.entries(per)) {
    for (const d of span(-7, -1)) await pageDay(s.env, d, pathOf(slug), now, slug === 'small-post' && d === day(-1) ? 5 : 0);
    for (const d of span(-14, -8)) await pageDay(s.env, d, pathOf(slug), before);
  }
  return { ...s, t };
}

test('stats posts B1b fix: rising and falling compare complete days only, exact changes, each window with its own gaps', async () => {
  const { env, t } = await trendWorld();
  const rising = await get(env, t.owner, '/v1/stats/posts?range=week&sort=rising');
  assert.equal(rising.status, 200);
  assert.deepEqual(rising.json.compare, { from: day(-14), to: day(-8) });
  assert.deepEqual(rising.json.compareWindow.complete.range, { from: day(-7), to: day(-1) });
  assert.deepEqual(rising.json.compareWindow.previous.gaps, []);
  assert.deepEqual(rising.json.compareWindow.complete.estimated, []);
  // quiet-post 105 vs 56 (+49), owners-post 70 vs 35 (+35); small-post had sampled views: not an exact change, left out
  assert.deepEqual(rising.json.rows.map((x) => x.slug), ['quiet-post', 'owners-post']);
  const op = rising.json.rows.find((x) => x.slug === 'owners-post');
  assert.deepEqual(op.complete, { views: 70, viewsEst: 0 });
  assert.deepEqual(op.previous, { views: 35, viewsEst: 0 });
  assert.equal(op.estimated, false);
  // row views keep their B1 meaning: the range (day(-6) to today), today's live figures included
  assert.equal(op.views, 60);
  assert.equal(op.viewsEst, 4);
  const falling = await get(env, t.owner, '/v1/stats/posts?range=week&sort=falling');
  assert.deepEqual(falling.json.rows.map((x) => x.slug), ['peters-guide']); // 14 vs 28; paulas-post 7 vs 7 is under 20
  // a publisher sees only their own
  const pf = await get(env, t.pub, '/v1/stats/posts?range=week&sort=falling');
  assert.deepEqual(pf.json.rows.map((x) => x.slug), ['peters-guide']);
  assert.deepEqual((await get(env, t.pub2, '/v1/stats/posts?range=week&sort=falling')).json.rows, []);
});

test('stats posts B1b fix: a gap in a window marks the comparison estimated; only large exact sides stay ranked', async () => {
  const { env, t } = await trendWorld();
  await ins(env, "UPDATE st_jobs SET status = 'failed', error = 'ae_failed' WHERE job = 'rollup' AND day = ?", day(-3));
  await ins(env, 'DELETE FROM st_page_day WHERE day = ?', day(-3));
  const r = await get(env, t.owner, '/v1/stats/posts?range=week&sort=rising');
  assert.deepEqual(r.json.compareWindow.complete.gaps, [day(-3)]);
  // quiet-post 90 vs 56: both sides 50 or more, no sampled views -> kept, marked; owners-post 60 vs 35 -> left out
  assert.deepEqual(r.json.rows.map((x) => x.slug), ['quiet-post']);
  assert.equal(r.json.rows[0].estimated, true);
  assert.deepEqual(r.json.rows[0].complete, { views: 90, viewsEst: 0 });
});

test('stats posts B1b fix: range today has no complete comparison: an empty list with the reason, never "all falling"', async () => {
  const { env, t } = await world();
  for (const sort of ['falling', 'rising']) {
    const r = await get(env, t.owner, `/v1/stats/posts?range=today&sort=${sort}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.rows, [], sort);
    assert.equal(r.json.reason, 'no_complete_comparison');
    assert.equal(r.json.compare, null);
    assert.equal(r.json.compareWindow, null);
  }
  assert.equal((await get(env, t.owner, '/v1/stats/posts?range=today&sort=best')).json.reason, undefined);
});

// ---------------- rows-read budget ----------------

// 400 rolled days, each with 500 post pages, 500 notfound paths and an engage day of 1000 rows (st_jobs.rows as the cron
// writes it: the rows of the day).
async function bigWorld() {
  const s = setup({ ae: todayPoints() });
  const t = await team(s.env);
  await publishedDrafts(s.env, t);
  const db = s.env.DB;
  await db.prepare(`INSERT INTO st_jobs (job, day, status, tries, rows, at, error)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400)
    SELECT 'rollup', date(?, '-' || i || ' days'), 'done', 1, 1000, ?, NULL FROM n`).bind(TODAY, NOW).run();
  await db.prepare(`INSERT INTO st_jobs (job, day, status, tries, rows, at, error)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400)
    SELECT 'engage', date(?, '-' || i || ' days'), 'done', 1, 1000, ?, NULL FROM n`).bind(TODAY, NOW).run();
  await db.prepare(`INSERT INTO st_page_day (day, path, section, views, views_est, visitors)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400), p(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM p WHERE k < 500)
    SELECT date(?, '-' || i || ' days'), '/post/educational/study-tips/p' || k || '/', 'post/educational', 1, 0, 1 FROM n, p`).bind(TODAY).run();
  await db.prepare(`INSERT INTO st_event_day (day, kind, key, n, n_est)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400), p(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM p WHERE k < 500)
    SELECT date(?, '-' || i || ' days'), 'notfound', '/gone-' || k || '/', 1, 0 FROM n, p`).bind(TODAY).run();
  return { ...s, t };
}

function countBatches(env) {
  const db = env.DB;
  const out = { batches: [] };
  env.DB = { prepare: (sql) => db.prepare(sql), batch: (list) => { out.batches.push(list.length); return db.batch(list); }, raw: db.raw };
  return out;
}

test('stats rows budget: a year over MAX_ROWS_READ answers the largest range that fits, says so, and its data is that range', async () => {
  const { env, t } = await bigWorld();
  const seen = countBatches(env);
  const r = await get(env, t.owner, '/v1/stats/overview?range=year');
  assert.equal(r.status, 200);
  // year: 400 days x (1000 page rows + small tables) > 150,000; month (60 days with the previous window) fits
  assert.deepEqual(r.json.clamped, { from: day(-29), to: TODAY, reason: 'rows_budget', asked: 'year' });
  assert.deepEqual(r.json.range, { from: day(-29), to: TODAY });
  assert.deepEqual(r.json.complete.range, { from: day(-30), to: day(-1) });
  assert.equal(r.json.series.find((x) => x.day === day(-5)).views, 500, 'the clamped range carries real data');
  assert.equal(r.json.cards.views, 29 * 500 + 3);
  assert.deepEqual(seen.batches, [8, 8, 2], 'the light batch of the year (refused), the light batch of the clamped range, its heavy batch');
  // a range that fits is answered as asked, in two batches (light, heavy), with clamped null
  seen.batches.length = 0;
  const w = await get(env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(w.json.clamped, null);
  assert.deepEqual(seen.batches, [8, 2]);
});

test('stats rows budget: dim/section, events, notfound and posts clamp the same way; the spark is never cut', async () => {
  const { env, t } = await bigWorld();
  const sec = await get(env, t.owner, '/v1/stats/dim/section?range=year');
  assert.deepEqual(sec.json.clamped, { from: day(-29), to: TODAY, reason: 'rows_budget', asked: 'year' });
  assert.equal(sec.json.rows[0].views, 29 * 500 + 3); // the rolled days plus today's three live views of that section
  const all = await get(env, t.owner, '/v1/stats/dim/section?range=all');
  assert.equal(all.json.clamped.asked, 'all');
  assert.equal(all.json.clamped.reason, 'rows_budget');
  // events read counter and engage rows over both windows: a month (about 181,000 by the estimate) is over too, so a week
  const ev = await get(env, t.owner, '/v1/stats/events?range=year');
  assert.deepEqual(ev.json.clamped, { from: day(-6), to: TODAY, reason: 'rows_budget', asked: 'year' });
  assert.deepEqual(ev.json.previous.range, { from: day(-14), to: day(-8) });
  const nf = await get(env, t.owner, '/v1/stats/notfound?range=year');
  assert.deepEqual(nf.json.clamped, { from: day(-29), to: TODAY, reason: 'rows_budget', asked: 'year' });
  assert.equal(nf.json.truncated, true);
  assert.equal(nf.json.rows[0].n, 29); // each path once a day over day(-29)..day(-1): the clamped range's own data
  assert.equal(nf.json.rows[0].firstSeen, day(-29));
  const posts = await get(env, t.owner, '/v1/stats/posts?range=year&sort=best');
  assert.equal(posts.json.clamped.asked, 'year');
  // the catalog has no p1..p500 posts; the guard only changes the range, sparks of the listed posts stay whole
  for (const x of posts.json.rows) assert.equal(x.spark.length, 30);
  // a dimension of few rows a day is not clamped for a year
  const dim = await get(env, t.owner, '/v1/stats/dim/country?range=year');
  assert.equal(dim.json.clamped, null);
});

// ---------------- the rows-read guard is real: a heavy statement is never sent when the estimate is over budget ----------------
// (2026-12-14: the old guard was a constant WHERE term inside each heavy statement; SQLite still scanned every row of the
// range, so the 5,000,000-a-day allowance was not protected. The heavy statements now go in a second batch, only when
// the estimate computed from the first batch fits.)

const HEAVY_ROUTES = ['/v1/stats/overview', '/v1/stats/posts?sort=best', '/v1/stats/dim/section', '/v1/stats/dim/country', '/v1/stats/events', '/v1/stats/notfound', '/v1/stats/search-terms'];
const dateArgs = (s) => s.args.filter((a) => typeof a === 'string' && /^\d{4}-\d\d-\d\d$/.test(a) && a !== '9999-12-31');
const sep = (path) => (path.includes('?') ? '&' : '?');

test('stats rows guard: an over-budget range runs NO heavy statement (none prepared, none sent); only the clamped range runs them, once', async () => {
  const { env, t } = await bigWorld();
  const log = spyDb(env);
  for (const path of ['/v1/stats/overview', '/v1/stats/posts?sort=best', '/v1/stats/dim/section', '/v1/stats/events', '/v1/stats/notfound']) {
    log.reset();
    const r = await get(env, t.owner, `${path}${sep(path)}range=year`);
    assert.equal(r.status, 200, path);
    assert.equal(r.json.clamped.reason, 'rows_budget', path);
    const heavy = heavyByBatch(log);
    // light(year, over) | light(clamped) | heavy(clamped): the year's round trip carries no heavy statement at all
    assert.equal(log.batches.length, 3, `${path}: ${log.batches.length} batches`);
    assert.deepEqual(heavy.map((h) => h.length > 0), [false, false, true], path);
    const sent = heavy.flat();
    assert.ok(sent.length >= 1, path);
    // never even prepared for the range that was over: prepared heavy statements are exactly the ones sent
    assert.equal(log.prepared.filter(isHeavy).length, sent.length, `${path}: a heavy statement was prepared and not sent`);
    // every date a heavy statement carries lies in the clamped (smaller) range, not in the year
    const oldest = sent.flatMap(dateArgs).sort()[0];
    assert.ok(oldest >= day(-65), `${path}: a heavy statement reads from ${oldest}`);
    // and no two heavy statements are the same one run twice
    const keys = sent.map((s) => s.sql + JSON.stringify(s.args));
    assert.equal(new Set(keys).size, keys.length, `${path}: a heavy statement ran twice`);
  }
});

test('stats rows guard: an in-budget range runs every heavy statement exactly once, in the second batch only', async () => {
  const { env, t } = await bigWorld();
  const log = spyDb(env);
  for (const path of HEAVY_ROUTES) {
    log.reset();
    const r = await get(env, t.owner, `${path}${sep(path)}range=week`);
    assert.equal(r.status, 200, path);
    assert.equal(r.json.clamped, null, path);
    assert.equal(log.batches.length, 2, path);
    const heavy = heavyByBatch(log);
    assert.equal(heavy[0].length, 0, `${path}: a heavy statement in the light batch`);
    assert.ok(heavy[1].length >= 1, path);
    assert.equal(log.batches[1].length, heavy[1].length, `${path}: a light statement in the heavy batch`);
    const keys = heavy[1].map((s) => s.sql + JSON.stringify(s.args));
    assert.equal(new Set(keys).size, keys.length, `${path}: a heavy statement ran twice`);
    assert.equal(log.prepared.filter(isHeavy).length, heavy[1].length, path);
  }
});

test('stats rows guard: a clamp retry reads only statements of the smaller range (events: year -> week)', async () => {
  const { env, t } = await bigWorld();
  const log = spyDb(env);
  const r = await get(env, t.owner, '/v1/stats/events?range=year');
  assert.deepEqual(r.json.clamped, { from: day(-6), to: TODAY, reason: 'rows_budget', asked: 'year' });
  const sent = heavyByBatch(log).flat();
  assert.ok(sent.length >= 1);
  for (const s of sent) assert.ok(dateArgs(s).every((d) => d >= day(-15)), `${s.sql.slice(0, 40)}: ${dateArgs(s)}`); // the week and its previous week
});

test('stats rows guard: guardedBatch sends no heavy statement when over and one batch of them when it fits; withRowsBudget answers 503 when no range fits', async () => {
  const { guardedBatch, withRowsBudget, heavy, MAX_ROWS_READ } = await import('../../cms-worker/src/stats/routes.js');
  const sent = [];
  let prepared = 0;
  const mkEnv = (n) => ({
    DB: {
      prepare: () => ({ bind: () => { prepared++; return { tag: 'heavy' }; } }),
      batch: async (list) => { sent.push(list.map((x) => x.tag)); return list.map((x) => ({ results: x.tag === 'rows' ? [{ job: 'rollup', day: '2026-12-01', rows: n }] : [x.tag] })); },
    },
  });
  const plan = [{ job: 'rollup', from: '2026-12-01', cap: MAX_ROWS_READ + 1 }];
  const light = { tag: 'light' };
  const rows = { tag: 'rows' };
  // over the budget by one row: only the light batch, nothing heavy prepared
  let env = mkEnv(MAX_ROWS_READ + 1);
  let out = await guardedBatch(env, plan, [light, heavy(env, 'SELECT 1', []), heavy(env, 'SELECT 2', [])], rows);
  assert.equal(out.over, true);
  assert.deepEqual(sent, [['light', 'rows']]);
  assert.equal(prepared, 0);
  assert.equal(out.res[1], undefined);
  assert.equal(out.res[2], undefined);
  // exactly at the budget: fits, the heavy statements go in ONE second batch and results keep the statements' order
  sent.length = 0;
  env = mkEnv(MAX_ROWS_READ);
  out = await guardedBatch(env, plan, [heavy(env, 'SELECT 1', []), light, heavy(env, 'SELECT 2', [])], rows);
  assert.equal(out.over, false);
  assert.deepEqual(sent, [['light', 'rows'], ['heavy', 'heavy']]);
  assert.equal(prepared, 2);
  assert.deepEqual(out.res.map((x) => x.results[0]), ['heavy', 'light', 'heavy']);
  // no heavy statement at all: no second batch
  sent.length = 0;
  out = await guardedBatch(env, plan, [light], rows);
  assert.deepEqual(sent, [['light', 'rows']]);
  // 503: no smaller range fits, so run() is called once (the asked range, over) and nothing else is run
  const asked = [];
  const over = { over: true, rows: [{ job: 'rollup', day: '2026-12-01', rows: 1e9 }], planOf: () => plan };
  await assert.rejects(withRowsBudget('year', ['year', 'month', 'week'], async (k) => { asked.push(k); return over; }), (e) => e.status === 503);
  assert.deepEqual(asked, ['year']);
});

test('stats overview: a day the counter was switched off for some hours says so, with the hours', async () => {
  const s = setup();
  const t = await team(s.env);
  for (const n of [-3, -2, -1]) { await done(s.env, day(n)); await pageDay(s.env, day(n), pathOf('owners-post'), 21); }
  const eat = (n, h, m = 0) => Date.parse(`${day(n)}T00:00:00Z`) - 3 * 3600e3 + (h * 60 + m) * 60e3; // Dar es Salaam wall time
  const log = (at, rate, reason, oid) => ins(s.env, 'INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, ?, ?, ?)', at, new Date(at).toISOString().slice(0, 10), rate, reason, oid);
  await log(eat(-3, 3), 1, 'committed: new UTC day', 'a1');
  await log(eat(-3, 12, 45), 0, 'committed: counter 47,712', 'a2'); // off 12:45 to 03:00: 11 h 15 min, then 3 h
  await log(eat(-2, 3), 1, 'committed: new UTC day', 'a3');
  await log(eat(-2, 11), 0, 'limit: not committed', null); // wanted, never applied
  const r = await get(s.env, t.owner, '/v1/stats/overview?range=week');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.states.filter((x) => x.state === 'counter_off'), [{ day: day(-3), state: 'counter_off', hours: 11 }, { day: day(-2), state: 'counter_off', hours: 3 }]);
  assert.deepEqual(r.json.series.filter((x) => x.day < TODAY).map((x) => x.views), [21, 21, 21], 'the counts themselves are not changed');
  assert.deepEqual(r.json.complete.states.filter((x) => x.state === 'counter_off').length, 2);
  assert.ok(!r.json.gaps.includes(day(-3)));
});
