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
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return r.json.token;
}
const FACTS = {
  title: 'Barn Owl (Tyto alba)', category: 'birds', label: 'Birds of Prey', excerpt: 'A pale owl that hunts over fields at dusk.', description: 'How the barn owl hunts by sound.',
  metaTitle: 'Barn Owl: Hunting by Sound', keywords: 'barn owl, Tyto alba', tags: ['barn owl', 'owls'], cover: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Barn_owl.jpg',
  coverCaption: 'Wikimedia Commons, CC BY-SA 4.0, Jane Doe', palette: ['#102030'], iucn: 'LC', scientific: 'Tyto alba', faq: [{ q: 'Where do barn owls nest?', a: 'In barns and hollow trees.' }], related: ['lion'],
};
const OWL_BODY = '<h2>Introduction</h2>\n<p>The barn owl hunts by sound.</p>\n<blockquote class="wu-funfact"><p>Its face works like a dish.</p></blockquote>';

// ---------- the body: an allow-list, checked and refused, never rewritten ----------

test('body: what the site\'s articles use is accepted', () => {
  const ok = [
    BODY,
    '<div class="table-wrap"><table class="wu-comparison">\n<thead><tr><th scope="col">A</th><th colspan="2">B</th></tr></thead><tbody><tr><td rowspan="2">1</td><td>2</td><td>3</td></tr></tbody></table></div>',
    '<figure class="inline-figure"><img src="/media/inline/toad-1.webp" alt="A toad on a wall" width="1200" height="800" loading="lazy" decoding="async"><figcaption>A toad. <cite>Jane Doe, CC BY 4.0</cite></figcaption></figure>',
    '<p>See <a href="https://www.iucnredlist.org/species/55268/87541047" target="_blank" rel="noopener">the Red List</a>.<br>2 &lt; 3 &amp; 4 &gt; 1<sup>1</sup></p>',
    '<blockquote class="wu-story"><p>A story.</p></blockquote><ul><li>One</li><li>Two <strong>bold</strong></li></ul><h3>Sub</h3>',
    '',
  ];
  for (const html of ok) assert.deepEqual(checkHtml(html), [], html.slice(0, 60));
});

test('body: scripts, handlers, odd addresses, unknown tags and broken markup are refused, each with a reason', () => {
  const bad = {
    '<p>Hi</p><script>alert(1)</script>': /script/,
    '<p onclick="x()">Hi</p>': /onclick/,
    '<p style="color:red">Hi</p>': /style/,
    '<a href="javascript:alert(1)">x</a>': /link/i,
    '<a href="http://example.com/">x</a>': /link/i,
    '<a href="https://example.com/" target="_top">x</a>': /target/,
    '<a href="https://example.com/" target="_blank">x</a>': /noopener/,
    '<img src="https://evil.example/x.png" alt="x">': /picture/i,
    '<img src="/media/inline/../../x.webp" alt="x">': /picture/i,
    '<img src="/media/inline/x.webp">': /alt/,
    '<img src="/media/inline/x.webp" alt="the "big" one">': /attribute/,
    '<iframe src="https://example.com/"></iframe>': /iframe/,
    '<div class="other">x</div>': /class/,
    '<span class="x">x</span>': /class/,
    '<p>Hi': /closed/,
    '<p>Hi</div>': /closed|match/,
    '<p>2 < 3</p>': /&lt;/,
    '<!-- note --><p>x</p>': /comment/i,
    '<p>x</p><h1>Title</h1>': /h1/,
    '<P>x</P>': /lower/i,
    "<a href='https://example.com/'>x</a>": /attribute/,
    '<svg><circle/></svg>': /svg/,
    '<p>\u202Ehidden</p>': /hidden/i,
  };
  for (const [html, why] of Object.entries(bad)) {
    const errors = checkHtml(html);
    assert.ok(errors.length >= 1, `accepted: ${html}`);
    assert.match(errors.join(' | '), why, html);
    for (const e of errors) assert.ok(e.length <= 200 && !/[<>]/.test(e.replace(/&lt;/g, '')), `message echoes markup: ${e}`);
  }
  assert.match(checkHtml('<p>x</p>'.repeat(60000)).join(' '), /too long/i);
});

// ---------- one post's facts out of the large file, without reading all of it as JSON ----------

test('entryOf: finds one entry in the one-line posts.json by its slug', () => {
  assert.deepEqual(entryOf(POSTS_JSON, 'midwife-toad'), TOAD); // braces and quotes inside its text do not end it early
  assert.deepEqual(entryOf(POSTS_JSON, 'lion'), LION);
  assert.equal(entryOf(POSTS_JSON, 'tiger'), null);
  assert.equal(entryOf(POSTS_JSON, 'midwife'), null); // a slug that only starts another
  assert.equal(entryOf('not json', 'lion'), null);
  assert.equal(entryOf('[{"slug":"lion","title":"cut off', 'lion'), null);
  // an entry whose text mentions another post's opening is not mistaken for it
  const tricky = JSON.stringify([{ slug: 'a', title: 'x', note: '{"slug":"lion",' }, LION]);
  assert.deepEqual(entryOf(tricky, 'lion'), LION);
});

test('checkFacts: the facts of an article, field by field', () => {
  assert.deepEqual(checkFacts(FACTS, CATEGORIES), {});
  assert.deepEqual(checkFacts({}, CATEGORIES), {}); // a draft may be empty; publish asks for what is required
  const f = (over) => checkFacts({ ...FACTS, ...over }, CATEGORIES);
  assert.ok(f({ category: 'fish' }).category);
  assert.ok(f({ label: 'Mammals' }).label); // a label of another category
  // as the site's build matches a label: by the slug made from its name (11 live articles say "IUCN Redlist" for "IUCN Red List")
  assert.deepEqual(checkFacts({ category: 'animals', label: 'amphibians' }, CATEGORIES), {});
  assert.deepEqual(checkFacts({ category: 'birds', label: 'Birds Of Prey' }, CATEGORIES), {});
  assert.ok(f({ iucn: 'XX' }).iucn);
  assert.ok(f({ cover: 'http://example.com/a.jpg' }).cover);
  assert.ok(f({ cover: 'https://user:pw@example.com/a.jpg' }).cover);
  assert.ok(f({ palette: ['red'] }).palette);
  assert.ok(f({ tags: Array.from({ length: 31 }, (_, i) => `t${i}`) }).tags);
  assert.ok(f({ faq: [{ q: 'Only a question', a: '' }] }).faq);
  // a save takes a question that still waits for its answer (the draft is being written); a publish does not
  assert.deepEqual(checkFacts({ faq: [{ q: 'Only a question', a: '' }] }, CATEGORIES, { complete: false }), {});
  assert.ok(f({ related: ['Not A Slug'] }).related);
  assert.ok(f({ title: 'two\nlines' }).title);
  assert.throws(() => checkFacts({ ...FACTS, published: '2020-01-01' }, CATEGORIES)); // not the app's to set
  assert.throws(() => checkFacts({ ...FACTS, tags: 'owl' }, CATEGORIES));
  assert.throws(() => checkFacts([], CATEGORIES));
  assert.deepEqual(IUCN, ['', 'NE', 'DD', 'LC', 'NT', 'VU', 'EN', 'CR', 'EW', 'EX']);
});

// ---------- the routes ----------

test('GET /v1/sites: the wildlife site has posts, its audience, its settings and its pictures (comments and subscribers only once their addresses are in SITES), and nothing else', async () => {
  const { env } = setup();
  const token = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const r = await call(env, 'GET', '/v1/sites', { token });
  assert.deepEqual(r.json.sites.find((s) => s.id === 'wildlife').features, ['posts', 'audience', 'settings', 'media', 'ai', 'ads']);
  for (const path of ['pages', 'stats/summary', 'readiness', 'site/pictures', 'drafts/abc/media/x.webp']) {
    const x = await call(env, path.startsWith('drafts') ? 'PUT' : 'GET', `${W}/${path}`, { token });
    assert.equal(x.status, 404, path);
  }
});

test('GET site: the categories with their labels, from the wildlife repository', async () => {
  const { env, mayobe } = setup();
  const token = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const before = mayobe.requests.filter((q) => q.op).length;
  const r = await call(env, 'GET', `${W}/site`, { token });
  assert.equal(r.status, 200);
  assert.equal(r.json.kind, 'wildlife');
  assert.deepEqual(r.json.categories, CATEGORIES);
  assert.deepEqual(r.json.iucn, IUCN);
  assert.match(r.json.headOid, /^[0-9a-f]{40}$/);
  assert.equal(mayobe.requests.filter((q) => q.op).length, before); // the other repository is not asked
  assert.equal((await call(env, 'GET', `${W}/site`)).status, 401);
});

test('GET posts: the files of the repository, named by the deployed search index; the large posts.json is not read', async () => {
  const { env, wildlife, hub } = setup();
  const token = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const r = await call(env, 'GET', `${W}/posts`, { token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((p) => p.slug).sort(), ['lion', 'midwife-toad']);
  const toad = r.json.find((p) => p.slug === 'midwife-toad');
  assert.deepEqual({ title: toad.title, url: toad.url, status: toad.status, category: toad.category, label: toad.label, readOnly: toad.readOnly },
    { title: 'Midwife Toad', url: `${ORIGIN}/animals/amphibians/midwife-toad/`, status: 'live', category: 'animals', label: 'amphibians', readOnly: false });
  assert.match(toad.blob, /^[0-9a-f]{40}$/);
  assert.ok(hub.siteGets.includes('/search-index.json'));
  assert.equal(wildlife.requests.filter((q) => q.url.includes('/contents/')).length, 0);
  // the search index cannot be read: the list still answers, with the slugs as titles
  resetWildlifeCache();
  wildlife.index = null;
  const r2 = await call(env, 'GET', `${W}/posts`, { token });
  assert.deepEqual(r2.json.map((p) => p.title).sort(), ['lion', 'midwife-toad']);
  // the first website's list is its own
  const m = await call(env, 'GET', '/v1/sites/mayobe/posts', { token });
  assert.deepEqual(m.json.map((p) => p.slug), ['one']);
});

test('GET posts/:slug: the body and the facts (from posts.json, read raw, or from the CMS\'s own file once there is one)', async () => {
  const { env, wildlife } = setup();
  const token = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const r = await call(env, 'GET', `${W}/posts/midwife-toad`, { token });
  assert.equal(r.status, 200);
  assert.equal(r.json.live.body, BODY);
  assert.equal(r.json.live.data.title, TOAD.title);
  assert.deepEqual(r.json.live.data.faq, TOAD.faq);
  assert.equal(r.json.live.data.published, undefined); // kept by the server, not a field to edit
  assert.equal(r.json.draft, null);
  assert.equal(r.json.readOnly, false);
  const raw = wildlife.requests.filter((q) => q.url.includes('/contents/content/posts.json'));
  assert.equal(raw.length, 1);
  assert.match(raw[0].headers.accept, /vnd\.github\.raw/);
  // the CMS's own file wins over posts.json
  wildlife.moveHead({ 'content/cms/midwife-toad.json': JSON.stringify({ ...TOAD, title: 'Midwife Toad, edited' }) });
  resetWildlifeCache();
  const r2 = await call(env, 'GET', `${W}/posts/midwife-toad`, { token });
  assert.equal(r2.json.live.data.title, 'Midwife Toad, edited');
  assert.equal((await call(env, 'GET', `${W}/posts/tiger`, { token })).status, 404);
  assert.equal((await call(env, 'GET', `${W}/posts/..%2Fx`, { token })).status, 404);
});

test('drafts: made from a live post, saved with a rev, versions kept; never visible under the other website', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pili Publisher', 'publisher');
  const pub2 = await member(env, 'pub2@example.com', 'Paulo Publisher', 'publisher');
  const c = await call(env, 'POST', `${W}/drafts`, { token: pub, body: { fromLive: 'midwife-toad' } });
  assert.equal(c.status, 201);
  const d = c.json;
  assert.equal(d.slug, 'midwife-toad');
  assert.equal(d.liveSlug, 'midwife-toad');
  assert.equal(d.rev, 1);
  assert.equal(d.body, BODY);
  assert.equal(d.data.title, TOAD.title);
  assert.match(d.baseBlob, /^[0-9a-f]{40}$/);
  assert.deepEqual(d.media, []);
  // one open draft per live post
  const again = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { fromLive: 'midwife-toad' } });
  assert.equal(again.status, 409);
  assert.deepEqual(again.json, { error: 'draft_exists', draftId: d.id });
  assert.deepEqual((await call(env, 'POST', `${W}/drafts`, { token: pub2, body: { fromLive: 'midwife-toad' } })).json, { error: 'draft_exists' });
  // save
  const s = await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: pub, body: { rev: 1, data: { ...d.data, title: 'Midwife Toad, new' }, body: `${BODY}<p>More.</p>` } });
  assert.deepEqual([s.status, s.json], [200, { rev: 2 }]);
  const stale = await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: pub, body: { rev: 1, data: d.data, body: BODY } });
  assert.deepEqual([stale.status, stale.json], [409, { error: 'newer_version', rev: 2 }]);
  // a body the site would not take is refused at the save, with the reason
  const bad = await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: pub, body: { rev: 2, data: d.data, body: '<p>x</p><script>1</script>' } });
  assert.equal(bad.status, 422);
  assert.match(bad.json.fields.body, /script/);
  const badFact = await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: pub, body: { rev: 2, data: { ...d.data, iucn: 'XX' }, body: BODY } });
  assert.equal(badFact.status, 422);
  assert.ok(badFact.json.fields.iucn);
  // read, versions, restore
  const g = await call(env, 'GET', `${W}/drafts/${d.id}`, { token: owner });
  assert.equal(g.json.data.title, 'Midwife Toad, new');
  const v = await call(env, 'GET', `${W}/drafts/${d.id}/versions`, { token: pub });
  assert.deepEqual(v.json.map((x) => x.n), [2, 1]);
  const back = await call(env, 'POST', `${W}/drafts/${d.id}/restore/1`, { token: pub, body: { rev: 2 } });
  assert.deepEqual([back.status, back.json.rev], [200, 3]);
  assert.equal((await call(env, 'GET', `${W}/drafts/${d.id}`, { token: pub })).json.data.title, TOAD.title);
  // another publisher: as if it did not exist
  assert.equal((await call(env, 'GET', `${W}/drafts/${d.id}`, { token: pub2 })).status, 404);
  assert.equal((await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: pub2, body: { rev: 3, data: {}, body: '' } })).status, 404);
  // the other website: the same id is nothing there, in every form of the address
  for (const base of ['/v1', '/v1/sites/mayobe']) {
    assert.equal((await call(env, 'GET', `${base}/drafts/${d.id}`, { token: owner })).status, 404, base);
    assert.equal((await call(env, 'PUT', `${base}/drafts/${d.id}`, { token: owner, body: { rev: 3, data: {}, body: '' } })).status, 404, base);
    assert.equal((await call(env, 'POST', `${base}/drafts/${d.id}/publish`, { token: owner, body: { rev: 3 } })).status, 404, base);
    assert.equal((await call(env, 'GET', `${base}/posts`, { token: owner })).json.some((p) => p.draftId === d.id), false, base);
  }
  // the list: the live post now has a draft, for those who may see it
  const list = await call(env, 'GET', `${W}/posts`, { token: pub });
  const row = list.json.find((p) => p.slug === 'midwife-toad');
  assert.deepEqual([row.status, row.draftId, row.rev], ['live+draft', d.id, 3]);
  assert.equal((await call(env, 'GET', `${W}/posts`, { token: pub2 })).json.find((p) => p.slug === 'midwife-toad').status, 'live');
  const one = await call(env, 'GET', `${W}/posts/midwife-toad`, { token: pub });
  assert.equal(one.json.draft.id, d.id);
});

test('a new article: made once per request key, its slug checked against the site and the other drafts', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const key = 'k'.repeat(24);
  const c = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'barn-owl', data: FACTS, body: OWL_BODY, clientKey: key } });
  assert.equal(c.status, 201);
  assert.equal(c.json.liveSlug, null);
  assert.equal(c.json.clientKey, key);
  const twice = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'barn-owl', data: FACTS, body: OWL_BODY, clientKey: key } });
  assert.deepEqual([twice.status, twice.json.id], [200, c.json.id]);
  for (const slug of ['lion', 'barn-owl']) {
    const x = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug, data: {}, body: '' } });
    assert.equal(x.status, 422, slug);
    assert.match(x.json.fields.slug, /already used/);
  }
  assert.equal((await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'Bad Slug', data: {}, body: '' } })).status, 422);
  // the same slug on the first website is another matter: that site has no such post
  const list = await call(env, 'GET', `${W}/posts`, { token: owner });
  const row = list.json.find((p) => p.slug === 'barn-owl');
  assert.deepEqual([row.status, row.title, row.category, row.label, row.draftId], ['draft', FACTS.title, 'birds', 'birds-of-prey', c.json.id]);
});

test('publish: one commit to the wildlife repository with the body and the CMS\'s own file; posts.json is never written', async () => {
  const { env, mayobe, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pili Publisher', 'publisher');
  const c = await call(env, 'POST', `${W}/drafts`, { token: pub, body: { slug: 'barn-owl', data: FACTS, body: OWL_BODY } });
  assert.equal(c.status, 201);
  // a publisher writes, an owner or admin publishes
  assert.equal((await call(env, 'POST', `${W}/drafts/${c.json.id}/publish`, { token: pub, body: { rev: 1 } })).status, 403);
  assert.equal((await call(env, 'POST', `${W}/drafts/${c.json.id}/publish`, { token: owner, body: {} })).status, 400);
  const changed = await call(env, 'POST', `${W}/drafts/${c.json.id}/publish`, { token: owner, body: { rev: 9 } });
  assert.deepEqual([changed.status, changed.json], [409, { error: 'draft_changed', rev: 1 }]);
  const before = Date.now();
  const p = await call(env, 'POST', `${W}/drafts/${c.json.id}/publish`, { token: owner, body: { rev: 1 } });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.match(p.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(p.json.url, `${ORIGIN}/birds/birds-of-prey/barn-owl/`);
  assert.equal(mayobe.commits.length, 0);
  assert.equal(wildlife.commits.length, 1);
  const commit = wildlife.commits[0];
  assert.equal(commit.branch.repositoryNameWithOwner, 'Matt763/Wildlife-Universe-Static');
  assert.deepEqual(commit.fileChanges.additions.map((a) => a.path).sort(), ['content/cms/barn-owl.json', 'content/posts/barn-owl.html']);
  assert.deepEqual(commit.fileChanges.deletions, []);
  assert.match(commit.message.headline, /^Publish: Barn Owl/);
  assert.match(commit.message.body, /Published-by: Olivia Owner \(owner\)/);
  assert.equal(wildlife.files.get('content/posts.json'), POSTS_JSON);
  assert.equal(wildlife.files.get('content/posts/barn-owl.html'), `${OWL_BODY}\n`);
  const entry = JSON.parse(wildlife.files.get('content/cms/barn-owl.json'));
  assert.deepEqual(Object.keys(entry), ['slug', 'title', 'category', 'label', 'excerpt', 'description', 'metaTitle', 'keywords', 'tags', 'cover', 'coverCaption', 'palette', 'iucn', 'scientific', 'published', 'updated', 'minutes', 'faq', 'related', 'faqOk']);
  assert.equal(entry.slug, 'barn-owl');
  assert.equal(entry.title, FACTS.title);
  assert.deepEqual(entry.faq, FACTS.faq);
  assert.equal(entry.published, entry.updated);
  assert.ok(Date.parse(entry.published) >= before - 1000 && Date.parse(entry.published) <= Date.now() + 1000);
  assert.equal(entry.minutes, 1);
  assert.equal(entry.faqOk, true);
  assert.ok(wildlife.files.get('content/cms/barn-owl.json').endsWith('}\n'));
  // done once: the draft is closed
  assert.equal((await call(env, 'POST', `${W}/drafts/${c.json.id}/publish`, { token: owner, body: { rev: 1 } })).json.error, 'already_published');
  assert.equal((await call(env, 'PUT', `${W}/drafts/${c.json.id}`, { token: owner, body: { rev: 1, data: FACTS, body: OWL_BODY } })).json.error, 'not_open');
  const audit = await env.DB.prepare("SELECT target, detail_json FROM audit WHERE action = 'post.published'").first();
  assert.equal(audit.target, 'wildlife:post:barn-owl');
  // the list shows it at once (its file is in the repository), before the search index knows its name
  resetWildlifeCache();
  const row = (await call(env, 'GET', `${W}/posts`, { token: owner })).json.find((x) => x.slug === 'barn-owl');
  assert.equal(row.status, 'live');
});

test('publish an edit of a live article: its first date and its flags are kept, "updated" moves', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const d = (await call(env, 'POST', `${W}/drafts`, { token: owner, body: { fromLive: 'midwife-toad' } })).json;
  await call(env, 'PUT', `${W}/drafts/${d.id}`, { token: owner, body: { rev: 1, data: { ...d.data, excerpt: 'A new excerpt.' }, body: `${BODY}<p>More.</p>` } });
  const p = await call(env, 'POST', `${W}/drafts/${d.id}/publish`, { token: owner, body: { rev: 2 } });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.match(wildlife.commits[0].message.headline, /^Update: Midwife Toad/);
  const entry = JSON.parse(wildlife.files.get('content/cms/midwife-toad.json'));
  assert.equal(entry.published, TOAD.published);
  assert.notEqual(entry.updated, TOAD.updated);
  assert.equal(entry.excerpt, 'A new excerpt.');
  assert.equal(entry.faqOk, true);
  assert.equal(wildlife.files.get('content/posts/midwife-toad.html'), `${BODY}<p>More.</p>\n`);
  assert.equal(wildlife.files.get('content/posts.json'), POSTS_JSON);
});

test('publish: refused when something required is missing, and when the live article changed since the draft was made', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const empty = (await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'empty-one', data: { title: 'Only a title' }, body: '' } })).json;
  const r = await call(env, 'POST', `${W}/drafts/${empty.id}/publish`, { token: owner, body: { rev: 1 } });
  assert.equal(r.status, 422);
  for (const k of ['category', 'excerpt', 'description', 'cover', 'coverCaption', 'body']) assert.ok(r.json.fields[k], k);
  assert.equal(wildlife.commits.length, 0);
  // the draft is open again after a refusal
  assert.equal((await call(env, 'GET', `${W}/drafts/${empty.id}`, { token: owner })).status, 200);
  assert.equal((await call(env, 'PUT', `${W}/drafts/${empty.id}`, { token: owner, body: { rev: 1, data: { title: 'Still open' }, body: '' } })).status, 200);

  const d = (await call(env, 'POST', `${W}/drafts`, { token: owner, body: { fromLive: 'lion' } })).json;
  wildlife.moveHead({ 'content/posts/lion.html': '<p>Someone else changed the lion.</p>\n' });
  resetWildlifeCache();
  const conflict = await call(env, 'POST', `${W}/drafts/${d.id}/publish`, { token: owner, body: { rev: 1 } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error, 'live_changed');
  assert.equal(conflict.json.live.body, '<p>Someone else changed the lion.</p>\n');
  assert.equal(wildlife.commits.length, 0);
  // "use my version": the person saw the new live text and publishes over it
  const over = await call(env, 'POST', `${W}/drafts/${d.id}/publish`, { token: owner, body: { rev: 1, baseBlob: conflict.json.live.oid } });
  assert.equal(over.status, 200, JSON.stringify(over.json));
  assert.equal(wildlife.commits.length, 1);
});

test('publish: another push lands first; the publish is tried once more on the new head', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const c = (await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'barn-owl', data: FACTS, body: OWL_BODY } })).json;
  wildlife.moveHeadOnCommit = 1;
  const p = await call(env, 'POST', `${W}/drafts/${c.id}/publish`, { token: owner, body: { rev: 1 } });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(wildlife.commits.length, 1);
});

test('status of a publish: this website has no build set up yet, and the answer says so', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  wildlife.noWorkflow = true;
  const r = await call(env, 'GET', `${W}/status/${wildlife.head}?slug=lion`, { token: owner });
  assert.equal(r.status, 200);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.noBuild, true);
});

test('a person with open wildlife drafts is not removed from the team by mistake (their drafts point at them)', async () => {
  const { env } = setup();
  await member(env, 'owner@example.com', 'Olivia Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pili Publisher', 'publisher');
  await call(env, 'POST', `${W}/drafts`, { token: pub, body: { slug: 'barn-owl', data: FACTS, body: OWL_BODY } });
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = 'pub@example.com'").first();
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(u.id).run();
  const may = () => env.DB.prepare(`SELECT ${ELIGIBLE} AS ok`).bind(u.id).first();
  assert.equal((await may()).ok, 0); // the delete of a team member uses this same condition in every statement
  await env.DB.prepare('DELETE FROM site_drafts WHERE author_id = ?').bind(u.id).run();
  assert.equal((await may()).ok, 1);
});

test('body: an item outside its list, an entity in a link and a no-break space in a tag are refused (review 2026-12-23)', () => {
  // a browser closes the first item (and the div in it) when the second starts: the </div> left over would close a part of the page
  assert.match(checkHtml('<ul><li><div><li></li></div></li></ul><p>outside</p>').join(' '), /"li" must be directly inside its list/);
  assert.match(checkHtml('<dl><dd><div><dd></dd></div></dd></dl>').join(' '), /"dd" must be directly inside its list/);
  assert.deepEqual(checkHtml('<ul>\n<li>One <strong>two</strong></li>\n<li>Three</li>\n</ul><ol><li>x</li></ol><dl><dt>a</dt><dd>b</dd></dl>'), []);
  // decoded by the browser to https://example.org@evil.example/
  assert.match(checkHtml('<p><a href="https://example.org&commat;evil.example/">x</a></p>').join(' '), /A link must be a web address/);
  assert.deepEqual(checkHtml('<p><a href="https://example.org/?a=1&amp;b=2">x</a></p>'), []);
  assert.notDeepEqual(checkHtml('<p\u00a0class="x">a</p>'), []);
  assert.notDeepEqual(checkHtml('<p\u00a0>a</p>'), []);
});

test('entryOf: an object inside another entry is not taken for the entry (review 2026-12-23)', () => {
  const raw = JSON.stringify([{ slug: 'a', title: 'A', series: [{ slug: 'b', n: 1 }] }, { slug: 'b', title: 'T' }]);
  assert.deepEqual(entryOf(raw, 'b'), { slug: 'b', title: 'T' });
  assert.equal(entryOf(JSON.stringify([{ slug: 'a', title: 'A', series: [{ slug: 'b', n: 1 }] }]), 'b'), null);
});

test('publish: cut off after its commit, the next try marks the draft published and makes no second commit (review 2026-12-23)', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'own@example.com', 'Olu Owner', 'owner');
  const made = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { fromLive: 'midwife-toad' } });
  const save = await call(env, 'PUT', `${W}/drafts/${made.json.id}`, { token: owner, body: { rev: made.json.rev, data: { ...made.json.data, excerpt: 'A new excerpt for the toad.' }, body: made.json.body } });
  assert.equal(save.status, 200);
  const first = await call(env, 'POST', `${W}/drafts/${made.json.id}/publish`, { token: owner, body: { rev: save.json.rev } });
  assert.equal(first.status, 200);
  assert.equal(wildlife.commits.length, 1);
  // the commit landed but the row was never marked: it is still "publishing", from more than two minutes ago
  await env.DB.prepare("UPDATE site_drafts SET status = 'publishing', commit_oid = NULL, updated_at = ? WHERE id = ?").bind(Date.now() - 5 * 60 * 1000, made.json.id).run();
  const again = await call(env, 'POST', `${W}/drafts/${made.json.id}/publish`, { token: owner, body: { rev: save.json.rev } });
  assert.equal(again.status, 200);
  assert.equal(again.json.url, `${ORIGIN}/animals/amphibians/midwife-toad/`);
  assert.equal(wildlife.commits.length, 1);
  const row = await env.DB.prepare('SELECT status FROM site_drafts WHERE id = ?').bind(made.json.id).first();
  assert.equal(row.status, 'published');
});

test('publish: posts.json names the post but its entry cannot be read: refused, the first date is not lost (review 2026-12-23)', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'own@example.com', 'Olu Owner', 'owner');
  const made = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { fromLive: 'lion' } });
  wildlife.files.set('content/posts.json', JSON.stringify([TOAD, LION], null, 2)); // written another way now
  const r = await call(env, 'POST', `${W}/drafts/${made.json.id}/publish`, { token: owner, body: { rev: made.json.rev } });
  assert.equal(r.status, 503);
  assert.equal(wildlife.commits.length, 0);
  const row = await env.DB.prepare('SELECT status FROM site_drafts WHERE id = ?').bind(made.json.id).first();
  assert.equal(row.status, 'draft');
});
