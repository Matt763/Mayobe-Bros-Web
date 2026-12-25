// CMS Worker: the subscribers of each website's newsletter for the admin app (src/subscribers.js), and the comments of the
// second website (src/comments.js through src/upstream.js). The OWNER ONLY sees, adds, unsubscribes or removes a subscriber.
// Every website has its own readers' Workers, its own address and its own token: a request for one website never reaches
// another website's Worker, also when the website asked about has none set up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createFakeEngage } from '../../cms-worker/test/fake-engage.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetCommentsCache } from '../../cms-worker/src/comments.js';
import { resetWildlifeCache } from '../../cms-worker/src/wildlife.js';
import { siteEnv, sitesOf } from '../../cms-worker/src/sites.js';
import { upstreamOf } from '../../cms-worker/src/upstream.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const M_TOKEN = 'mayobe-engage-token-0123456789';
const WE_TOKEN = 'wildlife-engage-token-0123456789';
const WN_TOKEN = 'wildlife-news-token-0123456789';
const W_ORIGIN = 'https://www.wildlifeuniverse.org';
const WILDLIFE = {
  id: 'wildlife', name: 'Wildlife Universe', origin: W_ORIGIN, kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main',
  engageOrigin: 'https://api-engage.wildlifeuniverse.org', newsOrigin: 'https://api-news.wildlifeuniverse.org',
};
const W = '/v1/sites/wildlife';
const INDEX = JSON.stringify([['Lion', 'Panthera leo', 'Animals · Mammals', '/animals/mammals/lion/', 'VU', 'lion', '/img/covers/lion-480.webp']]);

function setup(over = {}, wild = WILDLIFE) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetCommentsCache();
  resetWildlifeCache();
  const gh = new FakeGitHub({ files: new Map([
    ['content/categories.json', '[]'],
    ['site.config.json', '{"authors":[]}'],
    ['data/search.json', JSON.stringify([{ s: 'hello-post', t: 'Hello Post Title', u: '/post/guides/hello-post/' }])],
  ]) });
  const hub = { fetch: (url, init) => (new URL(url).origin === W_ORIGIN ? Promise.resolve(new Response(new URL(url).pathname === '/search-index.json' ? INDEX : 'Not found', { status: new URL(url).pathname === '/search-index.json' ? 200 : 404 })) : gh.fetch(url, init)) };
  const mayobe = createFakeEngage(['hello-post'], { token: M_TOKEN, people: [['m1@example.com', 'active', 'site'], ['m2@example.com', 'active', 'manual'], ['m3@example.com', 'pending', 'site'], ['m4@example.com', 'unsubscribed', 'site']] });
  const wEngage = createFakeEngage(['lion'], { token: WE_TOKEN, team: 'Wildlife Universe Team' });
  const wNews = createFakeEngage(['lion'], { token: WN_TOKEN, people: [['w1@example.org', 'active', 'site']] });
  const env = makeEnv({
    GITHUB: hub, ENGAGE: mayobe, ENGAGE_ORIGIN: 'https://engage.example.com', ENGAGE_ADMIN_TOKEN: M_TOKEN, COMMENTS_CACHE_MS: 0,
    SITES: JSON.stringify([wild]),
    SITE_WILDLIFE_ENGAGE: wEngage, SITE_WILDLIFE_ENGAGE_TOKEN: WE_TOKEN, SITE_WILDLIFE_NEWS: wNews, SITE_WILDLIFE_NEWS_TOKEN: WN_TOKEN,
    ...over,
  });
  return { env, mayobe, wEngage, wNews };
}
async function member(env, email, name, role, sites) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ?, sites = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, sites ? JSON.stringify(sites) : null, r.json.me.id).run();
  return r.json.token;
}
const audits = async (env, like) => (await env.DB.prepare('SELECT action, target, detail_json FROM audit WHERE action LIKE ? ORDER BY id').bind(like).all()).results;
const ROUTES = [['GET', '/subscribers'], ['GET', '/subscribers/feed'], ['POST', '/subscribers/add', { emails: ['a@example.com'], welcome: false, source: 'manual' }], ['POST', '/subscribers/1/unsubscribe', {}], ['POST', '/subscribers/1/remove', {}]];

test('only the owner: an admin, a publisher and a signed-out caller are refused on every route, and nothing reaches a readers\' Worker', async () => {
  const { env, mayobe, wNews } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  for (const base of ['/v1', '/v1/sites/mayobe', W]) {
    for (const [m, p, body] of ROUTES) {
      for (const token of [admin, pub]) {
        const r = await call(env, m, `${base}${p}`, { token, body });
        assert.equal(r.status, 403, `${m} ${base}${p}`);
        assert.equal(r.json.error, 'forbidden');
      }
      assert.equal((await call(env, m, `${base}${p}`, { body })).status, 401, 'signed out');
    }
  }
  assert.deepEqual([mayobe.log, wNews.log], [[], []]);
  assert.equal((await call(env, 'GET', '/v1/subscribers', { token: owner })).status, 200);
  assert.equal((await call(env, 'GET', `${W}/subscribers`, { token: owner })).status, 200);
});

test('GET /v1/sites: only the owner is offered subscribers; the second website has comments for the owner and the admins', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const feats = async (token) => Object.fromEntries((await call(env, 'GET', '/v1/sites', { token })).json.sites.map((s) => [s.id, s.features]));
  assert.deepEqual(await feats(owner), { mayobe: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers', 'ai', 'ads'], wildlife: ['posts', 'audience', 'comments', 'subscribers', 'settings', 'media', 'ai', 'ads'] });
  assert.deepEqual(await feats(admin), { mayobe: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'ai'], wildlife: ['posts', 'audience', 'comments', 'settings', 'media', 'ai'] });
  assert.deepEqual((await feats(pub)).wildlife, ['posts', 'ai'], 'a publisher is offered neither the audience, the comments nor the subscribers of it');
});

test('the list: rebuilt field by field, with the counts and the next page; nothing else of a subscriber gets through', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await call(env, 'GET', '/v1/subscribers', { token: owner });
  assert.equal(r.status, 200);
  assert.equal(r.json.view, 'active');
  assert.deepEqual(r.json.rows.map((x) => x.email), ['m2@example.com', 'm1@example.com']);
  assert.deepEqual(Object.keys(r.json.rows[0]).sort(), ['at', 'confirmedAt', 'email', 'id', 'source', 'status', 'unsubscribedAt']);
  assert.deepEqual(r.json.counts, { active: 2, pending: 1, unsubscribed: 1 });
  assert.equal(r.json.next, null);
  assert.doesNotMatch(JSON.stringify(r.json), /unsubscribe-token|198\.51\.100|engage-token/);
  const gone = await call(env, 'GET', '/v1/subscribers?status=unsubscribed', { token: owner });
  assert.deepEqual(gone.json.rows.map((x) => [x.email, x.status]), [['m4@example.com', 'unsubscribed']]);
  const page = await call(env, 'GET', '/v1/subscribers?status=active&limit=1', { token: owner });
  assert.equal(page.json.rows.length, 1);
  assert.equal(page.json.next, page.json.rows[0].id);
  const rest = await call(env, 'GET', `/v1/subscribers?status=active&limit=1&cursor=${page.json.next}`, { token: owner });
  assert.deepEqual(rest.json.rows.map((x) => x.email), ['m1@example.com']);
  const found = await call(env, 'GET', '/v1/subscribers?status=active&q=M1%40', { token: owner });
  assert.deepEqual(found.json.rows.map((x) => x.email), ['m1@example.com']);
  for (const bad of ['status=everyone', 'cursor=abc', 'limit=0', 'limit=500', `q=${'x'.repeat(101)}`, 'q=a%00b']) {
    assert.equal((await call(env, 'GET', `/v1/subscribers?${bad}`, { token: owner })).status, 400, bad);
  }
  assert.ok(mayobe.log.every((l) => l === 'GET /v1/admin/newsletter/people'));
});

test('the feed: three numbers, never a person; a baseline has no since', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const base = await call(env, 'GET', '/v1/subscribers/feed', { token: owner });
  assert.equal(base.status, 200);
  assert.deepEqual(Object.keys(base.json).sort(), ['fresh', 'latest', 'total']);
  assert.deepEqual([base.json.fresh, base.json.total], [0, 2]);
  await new Promise((r) => setTimeout(r, 5));
  mayobe.subscribe('new.one@example.com');
  await new Promise((r) => setTimeout(r, 5));
  const next = await call(env, 'GET', `/v1/subscribers/feed?since=${base.json.latest}`, { token: owner });
  assert.deepEqual([next.json.fresh, next.json.total], [1, 3]);
  assert.doesNotMatch(JSON.stringify(next.json), /@/);
  assert.equal((await call(env, 'GET', '/v1/subscribers/feed?since=yesterday', { token: owner })).status, 400);
});

test('adding by hand: one address or a list, with or without the message; the audit keeps numbers and never an address', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const one = await call(env, 'POST', '/v1/subscribers/add', { token: owner, body: { emails: ['Fresh@Example.com'], welcome: true, source: 'manual' } });
  assert.equal(one.status, 200);
  assert.deepEqual(one.json, { results: [{ email: 'Fresh@Example.com', outcome: 'added', mail: 'sent' }], mailed: 1, notMailed: 0 });
  assert.deepEqual(mayobe.mails, ['Fresh@Example.com']);
  const list = await call(env, 'POST', '/v1/subscribers/add', { token: owner, body: { emails: ['m1@example.com', 'm3@example.com', 'm4@example.com', 'not an address', 'second@example.com'], welcome: false, source: 'import' } });
  assert.deepEqual(list.json.results.map((x) => x.outcome), ['already', 'confirmed', 'unsubscribed', 'invalid', 'added']);
  assert.deepEqual([list.json.mailed, list.json.notMailed], [0, 0]);
  assert.equal(mayobe.people().find((x) => x.email === 'm4@example.com').status, 'unsubscribed', 'a list never subscribes someone who left');
  const again = await call(env, 'POST', '/v1/subscribers/add', { token: owner, body: { emails: ['m4@example.com'], welcome: false, source: 'manual', again: true } });
  assert.deepEqual(again.json.results.map((x) => x.outcome), ['resubscribed']);
  const rows = await audits(env, 'subscriber.%');
  assert.deepEqual(rows.map((x) => [x.action, x.target]), [['subscriber.added', 'subscribers'], ['subscriber.added', 'subscribers'], ['subscriber.added', 'subscribers']]);
  assert.deepEqual(JSON.parse(rows[1].detail_json), { source: 'import', asked: 5, added: 2, already: 1, leftOut: 2, mailed: 0 });
  assert.doesNotMatch(JSON.stringify(rows), /@|example\.com/);
});

test('adding: what is not a request is refused before any readers\' Worker is asked', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const ok = { emails: ['a@example.com'], welcome: false, source: 'manual' };
  const bad = [
    { ...ok, emails: [] }, { ...ok, emails: 'a@example.com' }, { ...ok, emails: Array(51).fill('a@example.com') }, { ...ok, emails: [7] }, { ...ok, emails: ['x'.repeat(255)] },
    { ...ok, welcome: 'yes' }, { ...ok, source: 'site' }, { ...ok, again: 'yes' }, { ...ok, extra: 1 },
    { emails: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com'], welcome: true, source: 'import' },
  ];
  for (const body of bad) assert.equal((await call(env, 'POST', '/v1/subscribers/add', { token: owner, body })).status, 400, JSON.stringify(body).slice(0, 60));
  assert.deepEqual(mayobe.log, []);
});

test('unsubscribing and removing one person: audited by id; someone who is not there is 404', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const [a, b] = mayobe.people();
  assert.deepEqual((await call(env, 'POST', `/v1/subscribers/${a.id}/unsubscribe`, { token: owner, body: {} })).json, { ok: true });
  assert.equal(mayobe.people().find((x) => x.id === a.id).status, 'unsubscribed');
  assert.deepEqual((await call(env, 'POST', `/v1/subscribers/${b.id}/remove`, { token: owner })).json, { ok: true });
  assert.equal(mayobe.people().some((x) => x.id === b.id), false);
  const missing = await call(env, 'POST', '/v1/subscribers/99999/remove', { token: owner });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error, 'not_found');
  const rows = await audits(env, 'subscriber.%');
  assert.deepEqual(rows.map((x) => [x.action, x.target, JSON.parse(x.detail_json)]), [
    ['subscriber.unsubscribed', `subscriber:${a.id}`, { id: a.id }],
    ['subscriber.removed', `subscriber:${b.id}`, { id: b.id }],
  ]);
});

test('not connected is 503 subscribers_off; a readers\' Worker that refuses, fails or answers nonsense is 502, and the token is in no answer', async () => {
  for (const over of [{ ENGAGE_ORIGIN: '' }, { ENGAGE_ADMIN_TOKEN: '' }, { ENGAGE_ORIGIN: 'http://engage.example.com' }, { ENGAGE_ORIGIN: 'https://engage.example.com/path' }]) {
    const { env, mayobe } = setup(over);
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    const r = await call(env, 'GET', '/v1/subscribers', { token: owner });
    assert.equal(r.status, 503, JSON.stringify(over));
    assert.equal(r.json.error, 'subscribers_off');
    assert.deepEqual(mayobe.log, []);
  }
  const answers = [() => new Response('{"error":"unauthorized"}', { status: 401 }), () => new Response('oops', { status: 500 }), () => new Response('<html>', { status: 200 }), () => new Response('{"rows":"no"}', { status: 200 }), () => Promise.reject(new Error('down'))];
  for (const answer of answers) {
    const { env } = setup({ ENGAGE: { fetch: answer } });
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    for (const [m, p, body] of ROUTES) {
      const r = await call(env, m, `/v1${p}`, { token: owner, body });
      assert.equal(r.status, 502, `${m} ${p}`);
      assert.equal(r.json.error, 'subscribers_unavailable');
      assert.doesNotMatch(JSON.stringify(r.json), new RegExp(M_TOKEN));
    }
  }
});

// ---------- two websites, never mixed ----------

test('each website\'s subscribers come from its own readers\' Worker, with its own token', async () => {
  const { env, mayobe, wNews, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const w = await call(env, 'GET', `${W}/subscribers`, { token: owner });
  assert.deepEqual(w.json.rows.map((x) => x.email), ['w1@example.org']);
  assert.deepEqual([mayobe.log.length, wEngage.log.length, wNews.log.length], [0, 0, 1]);
  const m = await call(env, 'GET', '/v1/sites/mayobe/subscribers', { token: owner });
  assert.deepEqual(m.json.rows.map((x) => x.email), ['m2@example.com', 'm1@example.com']);
  assert.deepEqual([mayobe.log.length, wNews.log.length], [1, 1]);
  await call(env, 'POST', `${W}/subscribers/add`, { token: owner, body: { emails: ['ranger@example.org'], welcome: true, source: 'manual' } });
  assert.deepEqual([mayobe.people().some((x) => x.email === 'ranger@example.org'), wNews.people().some((x) => x.email === 'ranger@example.org')], [false, true]);
  assert.deepEqual([mayobe.mails, wNews.mails], [[], ['ranger@example.org']]);
  const rows = await audits(env, 'subscriber.%');
  assert.deepEqual(rows.map((x) => x.target), ['wildlife:subscribers'], 'the audit says which website');
  const first = (await call(env, 'GET', '/v1/sites/mayobe/subscribers/feed', { token: owner })).json;
  const second = (await call(env, 'GET', `${W}/subscribers/feed`, { token: owner })).json;
  assert.deepEqual([first.total, second.total], [2, 2]);
});

test('a second website with no readers\' Worker set up answers "not connected" and NEVER falls back to the first website\'s', async () => {
  const bare = { ...WILDLIFE };
  delete bare.engageOrigin;
  delete bare.newsOrigin;
  const cases = [
    [{}, bare, 'no address in SITES'],
    [{ SITE_WILDLIFE_NEWS_TOKEN: '', SITE_WILDLIFE_ENGAGE_TOKEN: '' }, WILDLIFE, 'no token'],
    [{ SITE_WILDLIFE_NEWS_TOKEN: undefined, SITE_WILDLIFE_ENGAGE_TOKEN: undefined, SITE_WILDLIFE_NEWS: undefined, SITE_WILDLIFE_ENGAGE: undefined }, bare, 'nothing at all'],
  ];
  for (const [over, wild, why] of cases) {
    const { env, mayobe, wNews, wEngage } = setup(over, wild);
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    // the menu follows the addresses in SITES: a website with no address for its readers' Workers is not offered them at all
    const offered = (await call(env, 'GET', '/v1/sites', { token: owner })).json.sites.find((s) => s.id === 'wildlife').features;
    assert.deepEqual(offered, wild === bare ? ['posts', 'audience', 'settings', 'media', 'ai', 'ads'] : ['posts', 'audience', 'comments', 'subscribers', 'settings', 'media', 'ai', 'ads'], why);
    for (const [m, p, body] of ROUTES) {
      const r = await call(env, m, `${W}${p}`, { token: owner, body });
      assert.equal(r.status, 503, `${why}: ${m} ${p}`);
      assert.equal(r.json.error, 'subscribers_off');
    }
    for (const [m, p, body] of [['GET', '/comments/feed'], ['GET', '/comments'], ['POST', '/comments/101/approve', {}], ['POST', '/comments/103/reply', { body: 'Thank you.' }]]) {
      const r = await call(env, m, `${W}${p}`, { token: owner, body });
      assert.equal(r.status, 503, `${why}: ${m} ${p}`);
      assert.equal(r.json.error, 'comments_off');
    }
    assert.deepEqual([mayobe.log, wNews.log, wEngage.log], [[], [], []], `${why}: nobody was asked, least of all the first website's Worker`);
  }
});

test('the environment of a second website holds nothing of the first website\'s readers\' Worker', () => {
  const { env, mayobe } = setup();
  const second = siteEnv(env, sitesOf(env)[1]);
  assert.equal(second.ENGAGE, undefined);
  assert.equal(second.ENGAGE_ORIGIN, '');
  assert.equal(second.ENGAGE_ADMIN_TOKEN, '');
  assert.notEqual(env.ENGAGE, undefined, 'the Worker\'s own environment is not changed');
  assert.equal(siteEnv(env, sitesOf(env)[0]).ENGAGE, mayobe);
});

test('upstreamOf: the first website uses the Worker\'s own names, every other website only its own', async () => {
  const { env, mayobe, wEngage, wNews } = setup();
  const [first, second] = sitesOf(env);
  for (const e of [env, siteEnv(env, first)]) {
    for (const which of ['comments', 'subscribers']) assert.deepEqual(await upstreamOf(e, which), { origin: 'https://engage.example.com', token: M_TOKEN, binding: mayobe });
  }
  const e2 = siteEnv(env, second);
  assert.deepEqual(await upstreamOf(e2, 'comments'), { origin: 'https://api-engage.wildlifeuniverse.org', token: WE_TOKEN, binding: wEngage });
  assert.deepEqual(await upstreamOf(e2, 'subscribers'), { origin: 'https://api-news.wildlifeuniverse.org', token: WN_TOKEN, binding: wNews });
  assert.equal(await upstreamOf(e2, 'something-else'), null);
});

// ---------- the second website's comments ----------

test('the second website\'s comments: its own Worker, its own titles and addresses, and an audit that names the website', async () => {
  const { env, mayobe, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const onlyFirst = await member(env, 'first@example.com', 'Femi First', 'admin', ['mayobe']);
  assert.equal((await call(env, 'GET', `${W}/comments`, { token: pub })).status, 403);
  assert.equal((await call(env, 'GET', `${W}/comments`, { token: onlyFirst })).status, 404, 'not their website');
  const list = await call(env, 'GET', `${W}/comments?status=pending`, { token: admin });
  assert.equal(list.status, 200);
  assert.equal(list.json.rows.length, 3);
  assert.deepEqual([list.json.rows[0].slug, list.json.rows[0].postTitle, list.json.rows[0].postPath], ['lion', 'Lion', '/animals/mammals/lion/']);
  assert.doesNotMatch(JSON.stringify(list.json), /@example|Kelvin|Rita|Sam/);
  const id = list.json.rows[0].id;
  assert.equal((await call(env, 'POST', `${W}/comments/${id}/approve`, { token: owner, body: { slug: 'lion' } })).status, 200);
  assert.equal(wEngage.state().find((c) => c.id === id).status, 'approved');
  const reply = await call(env, 'POST', `${W}/comments/${id}/reply`, { token: owner, body: { body: 'Thank you for reading.' } });
  assert.equal(reply.status, 200);
  assert.deepEqual(mayobe.log, [], 'the first website\'s Worker was never asked');
  const rows = await audits(env, 'comment.%');
  assert.deepEqual(rows.map((x) => [x.action, x.target]), [['comment.approved', `wildlife:comment:${id}`], ['comment.replied', `wildlife:comment:${id}`]]);
});

test('the comment feed kept for a moment is kept per website: one website\'s answer is never given for the other', async () => {
  const { env, mayobe, wEngage } = setup({ COMMENTS_CACHE_MS: 60_000 });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  mayobe.arrive();
  const m = await call(env, 'GET', '/v1/comments/feed', { token: owner });
  const w = await call(env, 'GET', `${W}/comments/feed`, { token: owner });
  assert.deepEqual([m.json.counts.pending, w.json.counts.pending], [4, 3]);
  assert.deepEqual([mayobe.log.length, wEngage.log.length], [1, 1]);
  const m2 = await call(env, 'GET', '/v1/sites/mayobe/comments/feed', { token: owner });
  const w2 = await call(env, 'GET', `${W}/comments/feed`, { token: owner });
  assert.deepEqual([m2.json.counts.pending, w2.json.counts.pending], [4, 3]);
  assert.deepEqual([mayobe.log.length, wEngage.log.length], [1, 1], 'both came from what was kept, each from its own');
});
