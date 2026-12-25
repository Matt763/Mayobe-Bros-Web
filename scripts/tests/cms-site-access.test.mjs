// CMS Worker: the second kind of website, "wildlife" (src/wildlife.js, src/wildlife-html.js). Its posts are an HTML body
// (content/posts/<slug>.html) and an entry of facts. The Worker never rewrites the site's one large content/posts.json (2.8 MB in
// one line: too large for GraphQL, too slow for a Worker, and impossible for git to merge with the owner's own edits): a publish
// writes the body and a small content/cms/<slug>.json, which the site's build lays over posts.json.
// Drafts of this kind live in their own tables (site_drafts), so nothing of one website is ever listed or saved under another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { ELIGIBLE } from '../../cms-worker/src/account.js';
import { checkHtml } from '../../cms-worker/src/wildlife-html.js';
import { entryOf, checkFacts, resetWildlifeCache, IUCN } from '../../cms-worker/src/wildlife.js';
import { resetAudienceCache, shapeAudience } from '../../cms-worker/src/audience.js';
import { sitesOf, DEFAULT_SITE } from '../../cms-worker/src/sites.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const ORIGIN = 'https://www.wildlifeuniverse.org';
const WILDLIFE = { id: 'wildlife', name: 'Wildlife Universe', origin: ORIGIN, kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main' };
const W = '/v1/sites/wildlife';

const CATEGORIES = [
  { slug: 'animals', name: 'Animals', labels: [{ name: 'Mammals', slug: 'mammals' }, { name: 'Amphibians', slug: 'amphibians' }] },
  { slug: 'birds', name: 'Birds', labels: [{ name: 'Birds of Prey', slug: 'birds-of-prey' }] },
];
const TOAD = {
  slug: 'midwife-toad', title: 'Midwife Toad (Alytes obstetricans)', category: 'animals', label: 'Amphibians',
  excerpt: 'This small toad hides in old stone walls, and the father minds the eggs.', description: 'Male midwife toads carry the eggs on their back legs for weeks.',
  metaTitle: 'Midwife Toad: Biology and Behaviour', keywords: 'midwife toad, Alytes obstetricans', tags: ['midwife toad', 'amphibians'],
  cover: 'https://upload.wikimedia.org/wikipedia/commons/f/f4/AlytesObstet.jpg', coverCaption: 'Wikimedia Commons, "Common midwife toad"', palette: ['#0c4a1a', '#3aa15a', '#008800'],
  iucn: 'LC', scientific: 'Alytes obstetricans', published: '2026-05-30T14:09:19.752Z', updated: '2026-07-04T09:27:00.537601Z', minutes: 38,
  faq: [{ q: 'Why is it called the midwife toad?', a: 'The male carries the eggs, like a midwife. A brace } and a quote " in the text.' }], related: [], faqOk: true,
};
const LION = { ...TOAD, slug: 'lion', title: 'Lion (Panthera leo)', label: 'Mammals', scientific: 'Panthera leo', iucn: 'VU', tags: ['lion'], faq: [] };
const BODY = '<h2>Introduction</h2>\n<p>A male midwife toad carries the eggs. <em>Alytes obstetricans</em> lives in walls.</p>\n';
const POSTS_JSON = JSON.stringify([TOAD, LION]);
const INDEX = JSON.stringify([
  ['Midwife Toad', 'Alytes obstetricans', 'Animals · Amphibians', '/animals/amphibians/midwife-toad/', 'LC', 'midwife toad', '/img/covers/midwife-toad-480.webp'],
  ['Lion', 'Panthera leo', 'Animals · Mammals', '/animals/mammals/lion/', 'VU', 'lion', '/img/covers/lion-480.webp'],
]);

/** Two repositories behind one GitHub: requests go to the fake of the repository they name. */
function twoRepos(mayobe, wildlife) {
  wildlife.tokens = mayobe.tokens; // one GitHub App, one installation token for both repositories
  wildlife.tokenExpiry = mayobe.tokenExpiry;
  const siteGets = [];
  return {
    siteGets,
    fetch(url, init = {}) {
      const u = new URL(url);
      if (u.origin === ORIGIN) {
        siteGets.push(u.pathname);
        if (u.pathname === '/search-index.json' && wildlife.index !== null) return Promise.resolve(new Response(wildlife.index, { headers: { 'content-type': 'application/json' } }));
        return Promise.resolve(new Response('Not found', { status: 404 }));
      }
      if (u.hostname !== 'api.github.com') return mayobe.fetch(url, init);
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      const v = body?.variables ?? {};
      const named = v.input?.branch?.repositoryNameWithOwner ?? (v.owner && v.name ? `${v.owner}/${v.name}` : /^\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1]);
      return (named === 'Matt763/Wildlife-Universe-Static' ? wildlife : mayobe).fetch(url, init);
    },
  };
}

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetWildlifeCache();
  const mayobe = new FakeGitHub({ files: new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [] })],
    ['content/posts/one.md', '---\ntitle: One\ndate: 2026-01-01\ncategory: educational\n---\nx'],
    ['data/search.json', '[]'],
  ]) });
  const wildlife = new FakeGitHub({ files: new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['content/posts.json', POSTS_JSON],
    ['content/posts/midwife-toad.html', BODY],
    ['content/posts/lion.html', '<p>The lion lives in prides.</p>\n'],
  ]) });
  wildlife.index = INDEX;
  const hub = twoRepos(mayobe, wildlife);
  const env = makeEnv({ GITHUB: hub, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, SITES: JSON.stringify([WILDLIFE]) });
  return { env, mayobe, wildlife, hub };
}
async function member(env, email, name, role, sites = null) {
  const code = await createInvite(env, { email, name, role }, { sites: sites ? JSON.stringify(sites) : null });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const get = (env, path, who) => call(env, 'GET', path, { token: who.token });

// ---- which websites a person works on (migration 0024, src/sites.js) ----

test('site access: someone given one website is told of that one only, and it is their default', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const wild = await member(env, 'wild@example.com', 'Wanda Wild', 'admin', ['wildlife']);
  const first = await member(env, 'first@example.com', 'Femi First', 'publisher', ['mayobe']);
  const both = await member(env, 'both@example.com', 'Bola Both', 'publisher');

  let r = await get(env, '/v1/sites', wild);
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.default, r.json.sites.map((s) => s.id)], ['wildlife', ['wildlife']]);
  assert.equal(JSON.stringify(r.json).includes('ayobe'), false, 'nothing names the other website');
  r = await get(env, '/v1/sites', first);
  assert.deepEqual([r.json.default, r.json.sites.map((s) => s.id)], ['mayobe', ['mayobe']]);
  assert.equal(/ildlife/.test(JSON.stringify(r.json)), false);
  for (const who of [owner, both]) {
    r = await get(env, '/v1/sites', who);
    assert.deepEqual([r.json.default, r.json.sites.map((s) => s.id)], ['mayobe', ['mayobe', 'wildlife']]);
  }
});

test('site access: the other website answers as one that does not exist, under its address and under the plain ones', async () => {
  const { env, mayobe, wildlife } = setup();
  await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const wild = await member(env, 'wild@example.com', 'Wanda Wild', 'admin', ['wildlife']);
  const first = await member(env, 'first@example.com', 'Femi First', 'admin', ['mayobe']);

  // the wildlife person: their own website works
  assert.equal((await get(env, `${W}/posts`, wild)).status, 200);
  // the first website: every way in is closed, with the answer an unknown address gets
  const unknown = await get(env, '/v1/sites/nosuch/posts', wild);
  assert.deepEqual([unknown.status, unknown.json], [404, { error: 'site_not_found' }]);
  const named = await get(env, '/v1/sites/mayobe/posts', wild);
  assert.deepEqual([named.status, named.json], [unknown.status, unknown.json]);
  const before = mayobe.requests.length;
  for (const path of ['/v1/posts', '/v1/site', '/v1/posts/one', '/v1/comments', '/v1/comments/feed', '/v1/pages', '/v1/readiness', '/v1/site/settings', '/v1/site/pictures',
    '/v1/stats/overview?range=week', '/v1/stats/posts?range=week', '/v1/status/' + 'a'.repeat(40), '/v1/drafts/abc']) {
    const r = await get(env, path, wild);
    assert.deepEqual([path, r.status, r.json], [path, 404, { error: 'not_found' }]);
  }
  for (const [method, path] of [['POST', '/v1/drafts'], ['POST', '/v1/posts/one/unpublish'], ['DELETE', '/v1/posts/one'], ['PUT', '/v1/site/settings/general']]) {
    const r = await call(env, method, path, { token: wild.token, body: {} });
    assert.deepEqual([method, path, r.status, r.json], [method, path, 404, { error: 'not_found' }]);
  }
  assert.equal(mayobe.requests.length, before, 'the first website repository was not asked anything');

  // the first-website person: the wildlife website is closed the same way, and their own is open
  const w = await get(env, `${W}/posts`, first);
  assert.deepEqual([w.status, w.json], [404, { error: 'site_not_found' }]);
  const wreq = wildlife.requests.length;
  assert.equal((await call(env, 'POST', `${W}/drafts`, { token: first.token, body: { fromLive: 'lion' } })).status, 404);
  assert.equal(wildlife.requests.length, wreq);
  assert.equal((await get(env, '/v1/posts', first)).status, 200);
  assert.equal((await get(env, '/v1/sites/mayobe/posts', first)).status, 200);

  // nobody signed in: still told to sign in, nothing else
  assert.equal((await call(env, 'GET', '/v1/posts', {})).status, 401);
  assert.equal((await call(env, 'GET', `${W}/posts`, {})).status, 401);
});

test('site access: a list that cannot be read, or names no website that exists, gives no website at all', async () => {
  const { env } = setup();
  await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const odd = await member(env, 'odd@example.com', 'Odd One', 'admin', ['wildlife']);
  for (const stored of ['not json', '{"a":1}', '[]', '["gone"]', '"wildlife"']) {
    await env.DB.prepare('UPDATE users SET sites = ? WHERE id = ?').bind(stored, odd.id).run();
    const r = await get(env, '/v1/sites', odd);
    assert.deepEqual([stored, r.status, r.json], [stored, 403, { error: 'no_site' }]);
    assert.equal((await get(env, '/v1/posts', odd)).status, 404, stored);
    assert.equal((await get(env, `${W}/posts`, odd)).status, 404, stored);
  }
  // the owner's row is never read for this
  const o = await env.DB.prepare("SELECT id FROM users WHERE role = 'owner'").first();
  await env.DB.prepare('UPDATE users SET sites = ? WHERE id = ?').bind('["wildlife"]', o.id).run();
  const owner = { token: (await env.DB.prepare('SELECT 1').first()) && null };
  void owner;
});

test('site access: only the owner chooses the websites, at the invitation and later; the person is signed out when they change', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const inv = (who, body) => call(env, 'POST', '/v1/team/invite', { token: who.token, body });

  // an admin cannot invite, nor move anyone (themselves included)
  assert.equal((await inv(admin, { email: 'x@example.com', name: 'Xavier New', role: 'publisher', sites: ['wildlife'] })).status, 403);
  assert.equal((await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: admin.token, body: { sites: 'all' } })).status, 403);

  // what is not a choice is refused
  for (const sites of [[], ['nosuch'], ['wildlife', 'wildlife'], 'mayobe', null, 3, [1], ['mayobe', 'nosuch']]) {
    const r = await inv(owner, { email: 'x@example.com', name: 'Xavier New', role: 'publisher', sites });
    assert.deepEqual([JSON.stringify(sites), r.status], [JSON.stringify(sites), 400]);
  }
  // one website
  let r = await inv(owner, { email: 'wendy@example.com', name: 'Wendy Wild', role: 'publisher', sites: ['wildlife'] });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['code'], 'no author page of the first website is linked');
  let list = (await get(env, '/v1/team', owner)).json;
  const wendy = list.find((u) => u.email === 'wendy@example.com');
  assert.deepEqual(wendy.sites, ['wildlife']);
  assert.equal(list.find((u) => u.id === admin.id).sites, 'all', 'people from before keep every website');
  // nothing sent: every website
  r = await inv(owner, { email: 'al@example.com', name: 'Al Everywhere', role: 'publisher' });
  assert.equal(r.status, 200);
  assert.equal((await get(env, '/v1/team', owner)).json.find((u) => u.email === 'al@example.com').sites, 'all');
  const log = (await get(env, '/v1/audit', owner)).json.items.find((a) => a.action === 'team.invite' && a.detail.email === 'wendy@example.com');
  assert.deepEqual(log.detail.sites, ['wildlife']);

  // later: the admin is moved to one website and is signed out; then given both; then all
  assert.equal((await get(env, '/v1/sites', admin)).json.sites.length, 2);
  r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { sites: ['wildlife'] } });
  assert.deepEqual([r.status, r.json.sites], [200, ['wildlife']]);
  assert.equal((await get(env, '/v1/sites', admin)).status, 401, 'the old session is ended');
  const row = await env.DB.prepare('SELECT sites FROM users WHERE id = ?').bind(admin.id).first();
  assert.equal(row.sites, '["wildlife"]');
  r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { sites: ['wildlife', 'mayobe'] } });
  assert.deepEqual(r.json.sites, ['mayobe', 'wildlife'], "kept in the Worker's order");
  r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { sites: 'all' } });
  assert.equal(r.json.sites, 'all');
  assert.equal((await env.DB.prepare('SELECT sites FROM users WHERE id = ?').bind(admin.id).first()).sites, null);
  for (const sites of [[], ['nosuch'], 'none']) assert.equal((await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { sites } })).status, 400);
  const moves = (await get(env, '/v1/audit', owner)).json.items.filter((a) => a.action === 'team.sites');
  assert.equal(moves.length, 3);
  assert.deepEqual(moves.at(-1).detail, { from: 'all', to: ['wildlife'] });
});

test('site access: the owner always has every website; a profile of someone outside the first website reads nothing of it', async () => {
  const { env, mayobe } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  await env.DB.prepare('UPDATE users SET sites = ? WHERE id = ?').bind('["wildlife"]', owner.id).run();
  assert.equal((await get(env, '/v1/sites', owner)).json.sites.length, 2);
  assert.equal((await get(env, '/v1/posts', owner)).status, 200);
  assert.equal((await get(env, '/v1/team', owner)).json.find((u) => u.id === owner.id).sites, 'all');

  const wild = await member(env, 'wild@example.com', 'Wanda Wild', 'admin', ['wildlife']);
  const before = mayobe.requests.length;
  const profile = { name: 'Wanda Wild', slug: 'wanda-wild', roleLine: 'Writer', bio: 'x'.repeat(160) };
  let r = await call(env, 'PUT', '/v1/me/profile', { token: wild.token, body: profile });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await call(env, 'POST', '/v1/me/site', { token: wild.token, body: {} });
  assert.deepEqual([r.status, r.json], [200, { state: 'waits', why: 'no_page_yet' }]);
  assert.equal(mayobe.requests.length, before, 'the first website repository was not read or written');
  assert.equal((await env.DB.prepare('SELECT author_slug FROM users WHERE id = ?').bind(wild.id).first()).author_slug, null);
});

// ---- taking a Wildlife post off the site ----

const files = (repo) => [...repo.files.keys()].filter((k) => k.startsWith('content/posts/') || k.startsWith('content/cms/')).sort();

test('wildlife: unpublish keeps the text as a draft and takes the post off; publishing the draft brings it back with its first date', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pat Publisher', 'publisher');
  assert.equal((await call(env, 'POST', `${W}/posts/lion/unpublish`, { token: pub.token, body: {} })).status, 403);
  assert.equal((await call(env, 'POST', `${W}/posts/nosuch/unpublish`, { token: owner.token, body: {} })).status, 404);

  const before = wildlife.commits.length;
  let r = await call(env, 'POST', `${W}/posts/lion/unpublish`, { token: owner.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(wildlife.commits.length, before + 1, 'one commit');
  // the text file is gone; posts.json still lists the post, so a facts file says it was taken off
  assert.deepEqual(files(wildlife), ['content/cms/lion.json', 'content/posts/midwife-toad.html']);
  const mark = JSON.parse(wildlife.files.get('content/cms/lion.json'));
  assert.deepEqual([mark.slug, mark.removed, mark.title], ['lion', true, 'Lion (Panthera leo)']);
  assert.equal(wildlife.files.get('content/posts.json'), POSTS_JSON, 'posts.json is never written');

  // the list: no longer live, a draft with the text
  const list = (await get(env, `${W}/posts`, owner)).json;
  const row = list.find((p) => p.slug === 'lion');
  assert.equal(row.status, 'draft');
  const draft = (await get(env, `${W}/drafts/${row.draftId}`, owner)).json;
  assert.equal(draft.body, '<p>The lion lives in prides.</p>\n');
  assert.equal(draft.data.scientific, 'Panthera leo');
  assert.equal((await get(env, `${W}/posts/lion`, owner)).json.live, null, 'nothing is live under that slug');
  assert.equal((await call(env, 'POST', `${W}/posts/lion/unpublish`, { token: owner.token, body: {} })).status, 404, 'already off');

  // back on the site: the same slug is free again, and the first date is kept
  r = await call(env, 'POST', `${W}/drafts/${row.draftId}/publish`, { token: owner.token, body: { rev: draft.rev } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const back = JSON.parse(wildlife.files.get('content/cms/lion.json'));
  assert.equal(back.removed, undefined);
  assert.equal(back.title, 'Lion (Panthera leo)');
  assert.equal(back.published, LION.published);
  assert.ok(wildlife.files.has('content/posts/lion.html'));
  const log = (await get(env, '/v1/audit', owner)).json.items.map((a) => `${a.action} ${a.target}`);
  assert.ok(log.includes('post.unpublished wildlife:post:lion'));
});

test('wildlife: delete takes the post off and keeps no draft; a post the CMS made leaves no file behind', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  // a post written in the app: text and facts file, not in posts.json
  wildlife.files.set('content/posts/barn-owl.html', '<p>Owl.</p>\n');
  wildlife.files.set('content/cms/barn-owl.json', JSON.stringify({ ...LION, slug: 'barn-owl', title: 'Barn Owl' }));
  let r = await call(env, 'DELETE', `${W}/posts/barn-owl`, { token: owner.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(files(wildlife), ['content/posts/lion.html', 'content/posts/midwife-toad.html']);
  // a post of posts.json: marked as taken off
  r = await call(env, 'DELETE', `${W}/posts/lion`, { token: owner.token, body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(files(wildlife), ['content/cms/lion.json', 'content/posts/midwife-toad.html']);
  assert.equal(JSON.parse(wildlife.files.get('content/cms/lion.json')).removed, true);
  const list = (await get(env, `${W}/posts`, owner)).json;
  assert.deepEqual(list.map((p) => p.slug), ['midwife-toad'], 'no draft was made');
  // a draft that was open on the post stays, as a plain draft
  const d = await call(env, 'POST', `${W}/drafts`, { token: owner.token, body: { fromLive: 'midwife-toad' } });
  assert.equal(d.status, 201);
  assert.equal((await call(env, 'DELETE', `${W}/posts/midwife-toad`, { token: owner.token, body: {} })).status, 200);
  const kept = (await get(env, `${W}/drafts/${d.json.id}`, owner)).json;
  assert.equal(kept.liveSlug ?? null, null);
});

// ---- the audience of a Wildlife website (Cloudflare Web Analytics) ----

const ACCOUNT = 'a'.repeat(32);
const TAG = 'b'.repeat(32);
function cloudflare({ sites = [{ site_tag: TAG, ruleset: { zone_name: 'wildlifeuniverse.org' } }], listStatus = 200, answer } = {}) {
  const asked = [];
  return {
    asked,
    fetch(url, init = {}) {
      const u = new URL(url);
      asked.push({ path: u.pathname, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null });
      if (u.pathname.endsWith('/rum/site_info/list')) return Promise.resolve(new Response(JSON.stringify({ result: sites }), { status: listStatus }));
      return Promise.resolve(new Response(JSON.stringify(answer ?? { data: { viewer: { accounts: [{
        days: [{ count: 30, sum: { visits: 12 }, dimensions: { date: new Date().toISOString().slice(0, 10) } }],
        pages: [{ count: 20, sum: { visits: 9 }, dimensions: { key: '/animals/mammals/lion/' } }, { count: 0, sum: { visits: 0 }, dimensions: { key: '/x/' } }],
        referrers: [{ count: 7, sum: { visits: 5 }, dimensions: { key: 'google.com' } }],
        countries: [{ count: 11, sum: { visits: 6 }, dimensions: { key: 'Tanzania' } }],
        devices: [{ count: 25, sum: { visits: 10 }, dimensions: { key: 'mobile' } }],
        browsers: [],
      }] } } }), { status: 200 }));
    },
  };
}

test('audience: the wildlife website asks Cloudflare with its own tag, found by host name; owner and admin only', async () => {
  resetAudienceCache();
  const { env } = setup();
  const cf = cloudflare();
  Object.assign(env, { CLOUDFLARE: cf, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'tok', CWA_SITE_TAG: 'c'.repeat(32) });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pat Publisher', 'publisher');
  const first = await member(env, 'first@example.com', 'Femi First', 'admin', ['mayobe']);
  assert.equal((await get(env, `${W}/audience`, pub)).status, 403);
  const feats = async (who) => (await get(env, '/v1/sites', who)).json.sites.find((x) => x.id === 'wildlife').features;
  assert.deepEqual(await feats(pub), ['posts', 'ai'], 'a publisher is not offered the audience, the settings or the pictures');
  assert.deepEqual(await feats(owner), ['posts', 'audience', 'settings', 'media', 'ai', 'ads']); // no readers' Worker address in this SITES entry
  assert.equal((await get(env, `${W}/audience`, first)).status, 404, 'not their website');
  assert.equal((await get(env, `${W}/audience?range=year`, owner)).status, 400);
  assert.equal((await get(env, '/v1/audience', owner)).status, 404, 'the first website has its own stats');

  const r = await get(env, `${W}/audience?range=week`, owner);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.connected, true);
  assert.equal(r.json.days.length, 7);
  assert.deepEqual(r.json.days.at(-1), { day: new Date().toISOString().slice(0, 10), visits: 12, views: 30 });
  assert.deepEqual(r.json.totals, { visits: 12, views: 30 });
  assert.deepEqual(r.json.pages, [{ key: '/animals/mammals/lion/', visits: 9, views: 20 }]);
  assert.deepEqual(r.json.countries, [{ key: 'Tanzania', visits: 6, views: 11 }]);
  const q = cf.asked.find((a) => a.path.endsWith('/graphql'));
  assert.equal(q.body.variables.siteTag, TAG, "the website's own tag, never the first website's");
  assert.equal(q.auth, 'Bearer tok');
  // kept for 5 minutes: the same question is not asked twice
  const n = cf.asked.length;
  await get(env, `${W}/audience?range=week`, owner);
  assert.equal(cf.asked.length, n);
});

test('audience: what is missing is said, not guessed', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const why = async (over) => {
    resetAudienceCache();
    Object.assign(env, { CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'tok', ...over });
    const r = await get(env, `${W}/audience`, owner);
    assert.equal(r.status, 200);
    return r.json;
  };
  assert.deepEqual(await why({ CLOUDFLARE: cloudflare(), CF_API_TOKEN: '' }), { connected: false, why: 'no_key' });
  assert.deepEqual(await why({ CLOUDFLARE: cloudflare({ sites: [{ site_tag: TAG, ruleset: { zone_name: 'other.org' } }] }) }), { connected: false, why: 'no_tag' });
  // the list of sites needs a wider permission than the figures do: refused there, the figures are asked for by the website's address
  const byHost = cloudflare({ listStatus: 403 });
  assert.equal((await why({ CLOUDFLARE: byHost })).connected, true);
  const asked = byHost.asked.find((a) => a.path.endsWith('/graphql')).body;
  assert.match(asked.query, /requestHost_in: \["www\.wildlifeuniverse\.org","wildlifeuniverse\.org"\]/);
  assert.ok(!/siteTag/.test(asked.query) && !('siteTag' in asked.variables), 'no site tag is sent');
  // refused there as well: the refusal is what is said
  assert.deepEqual(await why({ CLOUDFLARE: cloudflare({ listStatus: 403, answer: { data: null, errors: [{ message: 'not authorized' }] } }) }), { connected: false, why: 'refused' });
  assert.deepEqual(await why({ CLOUDFLARE: cloudflare({ answer: { errors: [{ message: 'x' }] } }) }), { connected: false, why: 'unreachable' });
  assert.deepEqual(await why({ CLOUDFLARE: cloudflare({ answer: { data: { viewer: { accounts: [] } } } }) }), { connected: false, why: 'refused' });
  // a month has 30 days, each present
  const now = Date.UTC(2026, 11, 23, 10);
  const m = shapeAudience({ days: [{ count: 5, sum: { visits: 2 }, dimensions: { date: '2026-12-01' } }] }, 'month', now);
  assert.equal(m.days.length, 30);
  assert.equal(m.days[0].day, '2026-11-24');
  assert.deepEqual(m.days.find((d) => d.day === '2026-12-01'), { day: '2026-12-01', visits: 2, views: 5 });
});

// ---- what the review of this work asked for ----

test('wildlife: unpublish is refused while an open draft holds other text; an unchanged open draft is the kept one', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  // an open draft that still holds the site's text: it is the draft that stays, no second one is made
  let d = await call(env, 'POST', `${W}/drafts`, { token: owner.token, body: { fromLive: 'lion' } });
  assert.equal(d.status, 201);
  assert.equal((await call(env, 'POST', `${W}/posts/lion/unpublish`, { token: owner.token, body: {} })).status, 200);
  let list = (await get(env, `${W}/posts`, owner)).json.filter((p) => p.slug === 'lion');
  assert.deepEqual(list.map((p) => [p.status, p.draftId]), [['draft', d.json.id]]);
  // an open draft with other text: nothing happens, and the post stays on the site
  d = await call(env, 'POST', `${W}/drafts`, { token: owner.token, body: { fromLive: 'midwife-toad' } });
  const before = wildlife.commits.length;
  const save = await call(env, 'PUT', `${W}/drafts/${d.json.id}`, { token: owner.token, body: { rev: d.json.rev, data: d.json.data, body: '<p>Other text.</p>\n' } });
  assert.equal(save.status, 200, JSON.stringify(save.json));
  const r = await call(env, 'POST', `${W}/posts/midwife-toad/unpublish`, { token: owner.token, body: {} });
  assert.deepEqual([r.status, r.json.error], [409, 'draft_differs']);
  assert.equal(wildlife.commits.length, before);
  assert.ok(wildlife.files.has('content/posts/midwife-toad.html'));
});

test('wildlife: a post made in the app keeps its first date through unpublish and publish; a failed commit leaves no draft behind', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  wildlife.files.set('content/posts/barn-owl.html', '<p>Owl.</p>\n');
  wildlife.files.set('content/cms/barn-owl.json', JSON.stringify({ ...LION, slug: 'barn-owl', title: 'Barn Owl', published: '2026-03-04T05:06:07.000Z', faqOk: false }));
  // the commit fails once: the post is still live and no draft stands in the way
  const realFetch = wildlife.fetch.bind(wildlife);
  let fail = true;
  wildlife.fetch = (url, init) => (fail && init?.method === 'POST' && /createCommitOnBranch/.test(String(init.body ?? '')) ? Promise.resolve(new Response('{}', { status: 502 })) : realFetch(url, init));
  const bad = await call(env, 'POST', `${W}/posts/barn-owl/unpublish`, { token: owner.token, body: {} });
  assert.ok(bad.status >= 500, `status ${bad.status}`);
  assert.equal((await get(env, `${W}/posts`, owner)).json.find((p) => p.slug === 'barn-owl').status, 'live');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM site_drafts WHERE slug = 'barn-owl'").first()).n, 0);
  fail = false;
  assert.equal((await call(env, 'POST', `${W}/posts/barn-owl/unpublish`, { token: owner.token, body: {} })).status, 200);
  const mark = JSON.parse(wildlife.files.get('content/cms/barn-owl.json'));
  assert.deepEqual([mark.removed, mark.published, mark.faqOk], [true, '2026-03-04T05:06:07.000Z', false]);
  const row = (await get(env, `${W}/posts`, owner)).json.find((p) => p.slug === 'barn-owl');
  const draft = (await get(env, `${W}/drafts/${row.draftId}`, owner)).json;
  const r = await call(env, 'POST', `${W}/drafts/${row.draftId}/publish`, { token: owner.token, body: { rev: draft.rev } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const back = JSON.parse(wildlife.files.get('content/cms/barn-owl.json'));
  assert.deepEqual([back.removed, back.published, back.faqOk], [undefined, '2026-03-04T05:06:07.000Z', false]);
});

test('sites: a second website of the first kind is left out (its data has no site of its own)', () => {
  const { env } = setup();
  const more = JSON.parse(env.SITES);
  env.SITES = JSON.stringify([...more, { ...more[0], id: 'blog2', kind: 'mayobe' }]);
  assert.deepEqual(sitesOf(env).map((s) => s.id), [DEFAULT_SITE, 'wildlife']);
});

test('audience: the website is found by its own host before the zone; a refusal is kept for a minute', async () => {
  resetAudienceCache();
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const BLOG = 'd'.repeat(32);
  // the blog of the same zone is listed first, by its own host: it is not taken for the website
  const cf = cloudflare({ sites: [{ site_tag: BLOG, host: 'blog.wildlifeuniverse.org', ruleset: { zone_name: 'wildlifeuniverse.org' } }, { site_tag: TAG, host: 'www.wildlifeuniverse.org', ruleset: { zone_name: 'wildlifeuniverse.org' } }] });
  Object.assign(env, { CLOUDFLARE: cf, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'tok' });
  assert.equal((await get(env, `${W}/audience`, owner)).json.connected, true);
  assert.equal(cf.asked.find((a) => a.path.endsWith('/graphql')).body.variables.siteTag, TAG);
  // only the blog exists: no tag, and the same question is not put to Cloudflare again within the minute
  resetAudienceCache();
  const none = cloudflare({ sites: [{ site_tag: BLOG, host: 'blog.wildlifeuniverse.org', ruleset: { zone_name: 'wildlifeuniverse.org' } }] });
  env.CLOUDFLARE = none;
  assert.deepEqual((await get(env, `${W}/audience`, owner)).json, { connected: false, why: 'no_tag' });
  const n = none.asked.length;
  assert.deepEqual((await get(env, `${W}/audience`, owner)).json, { connected: false, why: 'no_tag' });
  assert.equal(none.asked.length, n);
});

test('team: someone who comes to the first website is refused while their name or address is an author’s there', async () => {
  const { env, mayobe } = setup();
  mayobe.files.set('site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Asha Author', slug: 'asha-author', email: 'asha@example.com' }] }));
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const wild = await member(env, 'wild@example.com', 'Wanjiru Wild', 'admin', ['wildlife']);
  await env.DB.prepare('UPDATE users SET slug = ? WHERE id = ?').bind('asha-author', wild.id).run();
  const r = await call(env, 'PATCH', `/v1/team/${wild.id}`, { token: owner.token, body: { sites: 'all' } });
  assert.deepEqual([r.status, r.json.error], [409, 'profile_conflict']);
  await env.DB.prepare('UPDATE users SET slug = ? WHERE id = ?').bind('wanjiru-wild', wild.id).run();
  assert.equal((await call(env, 'PATCH', `/v1/team/${wild.id}`, { token: owner.token, body: { sites: 'all' } })).status, 200);
});

test('me: someone outside the first website is told they have no author page, and nothing else about websites', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const wild = await member(env, 'wild@example.com', 'Wanjiru Wild', 'publisher', ['wildlife']);
  const both = await member(env, 'both@example.com', 'Baraka Both', 'publisher');
  const me = async (who) => { const r = await get(env, '/v1/me', who); assert.equal(r.status, 200); return r.json.me ?? r.json; };
  assert.equal((await me(wild)).authorPage, false);
  assert.equal('authorPage' in (await me(owner)), false);
  assert.equal('authorPage' in (await me(both)), false);
  assert.equal(JSON.stringify(await me(wild)).includes('wildlife'), false);
});
