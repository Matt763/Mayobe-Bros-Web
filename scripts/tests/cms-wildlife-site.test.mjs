// CMS Worker: what the second website ("wildlife") offers beside its posts: the website's settings (src/wildlife-site.js: a few
// keys of content/site.json, content/categories.json and content/videos.json, each save one commit that leaves every other byte of
// the file as it was), the pictures library of /media/inline (src/wildlife-media.js), the readers' reactions
// (src/wildlife-reactions.js, from that website's own readers' Worker only) and the Red List check (src/iucn.js).
// The server refuses every wrong role; a website a person does not work on answers like one that does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createFakeEngage } from '../../cms-worker/test/fake-engage.mjs';
import { vp8l, vp8x, padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret, sha256Hex } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetCommentsCache } from '../../cms-worker/src/comments.js';
import { resetWildlifeCache } from '../../cms-worker/src/wildlife.js';
import { pyJson, checkWildlifeGroup, readWildlifeGroup, WILDLIFE_GROUP_NAMES } from '../../cms-worker/src/wildlife-site.js';
import { resetMediaCache, MEDIA_MAX } from '../../cms-worker/src/wildlife-media.js';
import { pickAssessment } from '../../cms-worker/src/iucn.js';
import { wildlifeHub, redListFake } from '../../cms-worker/dev-wildlife.mjs';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const ORIGIN = 'https://www.wildlifeuniverse.org';
const M_TOKEN = 'mayobe-engage-token-0123456789';
const WE_TOKEN = 'wildlife-engage-token-0123456789';
const IUCN_TOKEN = 'iucn-token-never-shown-0123456789';
const WILDLIFE = {
  id: 'wildlife', name: 'Wildlife Universe', origin: ORIGIN, kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main',
  engageOrigin: 'https://api-engage.wildlifeuniverse.org',
};
const W = '/v1/sites/wildlife';

// ---------- the repository's files, shaped and written as the real ones ----------

const SITE = {
  name: 'Wildlife Universe',
  url: ORIGIN,
  tagline: 'Animals, plants, birds and insects, written up properly',
  description: 'Species profiles, conservation stories and travel guides covering animals, plants, birds and insects.',
  email: 'info@wildlifeuniverse.org',
  newsletter: { api: 'https://api-news.wildlifeuniverse.org', title: 'Field notes' },
  analytics: { cloudflare: 'abc123' },
  turnstile: '0x4AAAAAAA',
  engage: { api: 'https://api-engage.wildlifeuniverse.org' },
  byline: 'Wildlife Universe Editorial Team',
  spotlightSpecies: ['lion', 'midwife-toad'],
  spotlightPool: ['lion', 'midwife-toad', 'barn-owl'],
  popularPosts: ['barn-owl', 'lion'],
  social: [
    { name: 'Facebook', href: 'https://www.facebook.com/wildlifeuniverse', icon: 'facebook' },
    { name: 'Instagram', href: 'https://www.instagram.com/wildlifeuniiverse/', icon: 'instagram' },
    { name: 'Threads', href: 'https://www.threads.com/@wildlifeuniiverse', icon: 'threads' },
    { name: 'YouTube', href: 'https://www.youtube.com/@wildlifeuniverse', icon: 'youtube' },
    { name: 'TikTok', href: 'https://www.tiktok.com/@wildlifeuniverse', icon: 'tiktok' },
  ],
  slides: [
    { id: 'africa', image: 'elephants', alt: 'A family of five African elephants walking through golden grass', kicker: 'One planet, every creature', title: 'Africa', text: 'Elephants, lions and the grasslands they share.', cta: { label: 'Watch the film', href: 'https://www.youtube.com/watch?v=WW0ibGA57jw', video: 'WW0ibGA57jw' }, focus: 0.445, layout: 'poster' },
    { id: 'serengeti', image: 'lions', alt: 'Two male lions resting on a granite outcrop in Serengeti National Park', kicker: 'The lions of', cardLabel: 'Lions of the savanna', title: 'Serengeti', text: 'Male lions rest on granite outcrops above the plains.', cta: { label: 'Discover animals', href: '/animals/' }, focus: 0.415, layout: 'poster' },
    { id: 'birds', image: 'flamingos', alt: 'Thousands of flamingos wading in Lake Nakuru, Kenya', title: 'Birds', headline: ['Birds', 'of every feather'], text: 'Flamingos, waterfowl, game birds and songbirds.', cta: { label: 'Explore birds', href: '/birds/' }, focus: 0.32, layout: 'bird', cutout: 'kingfisher' },
  ],
  categoryInfo: { animals: { hero: 'lions' } },
  labelInfo: {},
  iucn: { VU: 'Vulnerable' },
  faq: [{ q: 'Who writes this?', a: 'The team. It costs < 1 "coffee" a day.' }],
  readerGlass: true,
};
const SITE_TEXT = `${JSON.stringify(SITE, null, 2)}\n`;
const siteText = (over) => `${JSON.stringify({ ...SITE, ...over }, null, 2)}\n`;

const CATS = [
  {
    slug: 'animals', name: 'Animals', labels: [{ name: 'Mammals', slug: 'mammals' }, { name: 'Amphibians', slug: 'amphibians' }, { name: 'IUCN Red List', slug: 'iucn-redlist' }],
    short: 'Mammals, reptiles, amphibians and fish, each with its range and its Red List status.', seoTitle: 'Animals: Species Profiles and Field Notes', seoDescription: 'Profiles of mammals, reptiles, amphibians and fish with their range, their behaviour and their status.',
    keywords: 'animals, mammals, reptiles', description: '<p>Hand-written <strong>HTML</strong> that is never edited here.</p>',
  },
  {
    slug: 'birds', name: 'Birds', labels: [{ name: 'Raptors', slug: 'raptors' }],
    short: 'Raptors, waterfowl and songbirds, with where they live and how they are doing.', seoTitle: 'Birds: Species Profiles of Every Feather', seoDescription: 'Profiles of raptors, waterfowl, coastal birds and songbirds, with range, behaviour and status.',
    keywords: 'birds, raptors', description: '<p>Birds.</p>',
  },
];
const CATS_TEXT = `${JSON.stringify(CATS, null, 2)}\n`;

// one line, as Python's json.dumps(list, ensure_ascii=False) writes it, with a new line at the end
const VIDEOS_TEXT = '[{"id": "v_short_1", "provider": "tiktok", "section": "shorts", "title": "Spotted Hyena of the Serengeti", "description": "\\"The painted wolves\\" of Africa — it’s brutal, real, and beautiful.", "videoId": "7627565675602578709", "handle": "wildlifeuniverse", "src": "/media/shorts/hyena.mp4", "still": "/media/shorts/hyena.webp", "seconds": 162.2, "width": 576, "height": 1024, "card": "/media/shorts/hyena-card.webp"}, '
  + '{"id": "v_doc_1", "provider": "youtube", "section": "documentaries", "title": "Smart insects", "description": "Bumblebees can use tools.", "videoId": "Iy6eAE3hmas", "handle": "", "channel": "DW Documentary", "seconds": 2546, "uploadDate": "2024-09-18", "topic": "insects", "thumbs": ["sd", "maxres"]}, '
  + '{"id": "v_doc_2", "provider": "youtube", "section": "documentaries", "title": "AFRICA WILDLIFE", "description": "Explore the natural wilderness of Africa.", "videoId": "WW0ibGA57jw", "handle": "", "channel": "Wildlife Universe", "seconds": 2812, "uploadDate": "2021-04-04", "featured": true, "thumbs": [], "topic": "africa"}]\n';
const VIDEOS = JSON.parse(VIDEOS_TEXT);

const INDEX = JSON.stringify([
  ['Midwife Toad', 'Alytes obstetricans', 'Animals · Amphibians', '/animals/amphibians/midwife-toad/', 'LC', 'midwife toad', '/img/covers/midwife-toad-480.webp'],
  ['Lion', 'Panthera leo', 'Animals · Mammals', '/animals/mammals/lion/', 'VU', 'lion', '/img/covers/lion-480.webp'],
]);
const PICTURE = vp8l(1200, 800);

function twoRepos(mayobe, wildlife) {
  wildlife.tokens = mayobe.tokens;
  wildlife.tokenExpiry = mayobe.tokenExpiry;
  return {
    fetch(url, init = {}) {
      const u = new URL(url);
      if (u.origin === ORIGIN) {
        return Promise.resolve(u.pathname === '/search-index.json' ? new Response(INDEX, { headers: { 'content-type': 'application/json' } }) : new Response('Not found', { status: 404 }));
      }
      if (u.hostname !== 'api.github.com') return mayobe.fetch(url, init);
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      const v = body?.variables ?? {};
      const named = v.input?.branch?.repositoryNameWithOwner ?? (v.owner && v.name ? `${v.owner}/${v.name}` : /^\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1]);
      return (named === 'Matt763/Wildlife-Universe-Static' ? wildlife : mayobe).fetch(url, init);
    },
  };
}

function setup(over = {}, files = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetCommentsCache();
  resetWildlifeCache();
  resetMediaCache();
  const mayobe = new FakeGitHub({ files: new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [] })],
    ['content/posts/one.md', '---\ntitle: One\ndate: 2026-01-01\ncategory: educational\n---\nx'],
    ['data/search.json', '[]'],
  ]) });
  const map = new Map([
    ['content/site.json', SITE_TEXT],
    ['content/categories.json', CATS_TEXT],
    ['content/videos.json', VIDEOS_TEXT],
    ['content/posts.json', '[]'],
    ['content/posts/midwife-toad.html', '<p>A toad.</p>\n'],
    ['content/posts/lion.html', '<p>The lion lives in prides.</p>\n'],
    ['content/posts/barn-owl.html', '<p>An owl.</p>\n'],
    ['static/media/inline/toad-1.webp', PICTURE],
    ['static/media/inline/lion_2.old.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])],
    ['static/media/inline/Not A Name.webp', PICTURE],
    ['static/media/inline/notes.txt', 'not a picture'],
    ['static/media/inline/deep/inside.webp', PICTURE],
  ]);
  for (const [k, v] of Object.entries(files)) {
    if (v === null) map.delete(k);
    else map.set(k, v);
  }
  const wildlife = new FakeGitHub({ files: map });
  const mEngage = createFakeEngage(['one'], { token: M_TOKEN });
  const wEngage = createFakeEngage(['lion', 'midwife-toad'], { token: WE_TOKEN, team: 'Wildlife Universe Team' });
  const env = makeEnv({
    GITHUB: twoRepos(mayobe, wildlife), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, SITES: JSON.stringify([WILDLIFE]),
    ENGAGE: mEngage, ENGAGE_ORIGIN: 'https://engage.example.com', ENGAGE_ADMIN_TOKEN: M_TOKEN, COMMENTS_CACHE_MS: 0,
    SITE_WILDLIFE_ENGAGE: wEngage, SITE_WILDLIFE_ENGAGE_TOKEN: WE_TOKEN,
    ...over,
  });
  return { env, mayobe, wildlife, mEngage, wEngage };
}
async function member(env, email, name, role, sites) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ?, sites = ? WHERE id = ?')
    .bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, sites ? JSON.stringify(sites) : null, r.json.me.id).run();
  return r.json.token;
}
const stepUpNow = async (env) => {
  const s = await env.DB.prepare("SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role = 'owner' ORDER BY s.id DESC LIMIT 1").first();
  await env.DB.prepare('INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at').bind(s.id, Date.now()).run();
};
const audits = async (env, like) => (await env.DB.prepare('SELECT action, target, detail_json FROM audit WHERE action LIKE ? ORDER BY id').bind(like).all()).results;
const revOf = async (values) => (await sha256Hex(JSON.stringify(values))).slice(0, 32);
const textOf = (fake, path) => fake.files.get(path);
const lastCommit = (fake) => fake.commits[fake.commits.length - 1];
const decoded = (addition) => Buffer.from(addition.contents, 'base64');

/** Opens the form (GET) and saves `change(values)` for one group. The per-person budget is emptied first: these tests save
 * far more often than the 30 times in ten minutes a person may (that budget has its own test). */
async function save(env, token, group, change) {
  await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:%'").run();
  const got = await call(env, 'GET', `${W}/site/settings`, { token });
  assert.equal(got.status, 200, JSON.stringify(got.json));
  const g = got.json.groups[group];
  const values = structuredClone(g.values);
  const next = change(values) ?? values;
  return call(env, 'PUT', `${W}/site/settings/${group}`, { token, body: { rev: g.rev, values: next } });
}
const NO_WORDS = /\bcode\b|sorry|please|!/i;
function assertCalm(fields) {
  for (const [k, v] of Object.entries(fields)) {
    assert.equal(typeof v, 'string', k);
    assert.ok(!NO_WORDS.test(v), `${k}: ${v}`);
    assert.ok(!/<[a-z/]/i.test(v), `${k} repeats markup: ${v}`);
  }
}

// ---------- who may ----------

test('roles: a publisher is refused on settings, pictures and reactions; another website\'s member sees no website; the first website has no pictures library', async () => {
  const { env, wildlife, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const first = await member(env, 'first@example.com', 'Femi First', 'admin', ['mayobe']);
  const routes = [
    ['GET', '/site/settings'],
    ['PUT', '/site/settings/details', { rev: 'x', values: {} }],
    ['GET', '/media'],
    ['PUT', '/media/new-one.webp', undefined, PICTURE],
    ['DELETE', '/media/toad-1.webp'],
    ['GET', '/audience/reactions'],
    ['GET', '/audience/live'],
  ];
  const commits = wildlife.commits.length;
  for (const [m, p, body, raw] of routes) {
    const opts = raw ? { headers: { 'Content-Type': 'image/webp' } } : { body };
    const send = (token) => (raw
      ? env && fetchRaw(env, m, `${W}${p}`, token, raw)
      : call(env, m, `${W}${p}`, { token, ...opts }));
    const r = await send(pub);
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.equal(r.json.error, 'forbidden');
    const x = await send(first);
    assert.equal(x.status, 404, `${m} ${p}`);
    assert.equal(x.json.error, 'site_not_found');
    const none = await (raw ? fetchRaw(env, m, `${W}${p}`, null, raw) : call(env, m, `${W}${p}`, opts));
    assert.equal(none.status, 401, `signed out: ${m} ${p}`);
  }
  assert.equal(wildlife.commits.length, commits, 'nothing was written');
  assert.deepEqual(wEngage.log, [], 'nothing reached the readers\' Worker');
  // the Red List check is for everyone who works on the website, and for nobody else
  assert.equal((await call(env, 'POST', `${W}/iucn/verify`, { token: first, body: { scientific: 'Panthera leo' } })).json.error, 'site_not_found');
  assert.equal((await call(env, 'POST', `${W}/iucn/verify`, { token: pub, body: { scientific: 'Panthera leo' } })).status, 503);

  // the first website: no pictures library, no reactions, no Red List check
  for (const [m, p] of [['GET', '/media'], ['PUT', '/media/x.webp'], ['DELETE', '/media/x.webp']]) {
    const r = await call(env, m, `/v1/sites/mayobe${p}`, { token: owner });
    assert.equal(r.status, 404, `${m} ${p}`);
    assert.equal(r.json.error, 'not_for_this_site');
  }
  assert.equal((await call(env, 'GET', '/v1/sites/mayobe/audience/reactions', { token: owner })).json.error, 'not_for_this_site');
  assert.equal((await call(env, 'GET', '/v1/sites/mayobe/audience/live', { token: owner })).json.error, 'not_for_this_site');
  assert.equal((await call(env, 'POST', '/v1/sites/mayobe/iucn/verify', { token: owner, body: { scientific: 'Panthera leo' } })).status, 404);
  assert.equal((await call(env, 'GET', '/v1/media', { token: owner })).status, 404);

  const feats = async (token) => Object.fromEntries((await call(env, 'GET', '/v1/sites', { token })).json.sites.map((s) => [s.id, s.features]));
  assert.deepEqual(await feats(owner), { mayobe: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers', 'ai', 'ads'], wildlife: ['posts', 'audience', 'comments', 'settings', 'media', 'ai', 'ads'] });
  assert.deepEqual((await feats(admin)).wildlife, ['posts', 'audience', 'comments', 'settings', 'media', 'ai']);
  assert.deepEqual((await feats(pub)).wildlife, ['posts', 'ai']);
  assert.deepEqual((await feats(pub)).mayobe, ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'ai'], 'the first website offers what it always did');
});

async function fetchRaw(env, method, path, token, bytes, type = 'image/webp') {
  const headers = { 'CF-Connecting-IP': '203.0.113.7' };
  if (type) headers['Content-Type'] = type;
  if (token) headers.Authorization = `Bearer ${token}`;
  const worker = (await import('../../cms-worker/src/index.js')).default;
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers, body: method === 'DELETE' ? undefined : bytes }), env, { waitUntil() {}, passThroughOnException() {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// ---------- settings: the form ----------

test('GET settings: every group with its values and their fingerprint, and the live articles to choose from', async () => {
  const { env, mayobe } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const before = mayobe.requests.filter((q) => q.op).length;
  const r = await call(env, 'GET', `${W}/site/settings`, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(mayobe.requests.filter((q) => q.op).length, before, 'the first website\'s repository is not read');
  assert.equal(r.json.kind, 'wildlife');
  assert.deepEqual(Object.keys(r.json.groups), ['details', 'social', 'home', 'slides', 'videos', 'categories']);
  // the ads manager is one more group, shown to the owner only (scripts/tests/cms-ads.test.mjs)
  assert.deepEqual(WILDLIFE_GROUP_NAMES, [...Object.keys(r.json.groups), 'ads']);
  assert.deepEqual(Object.fromEntries(Object.entries(r.json.groups).map(([k, g]) => [k, g.label])), {
    details: 'Site details', social: 'Social links', home: 'Home page', slides: 'Home page slides', videos: 'Videos', categories: 'Categories and labels',
  });
  for (const g of Object.values(r.json.groups)) {
    assert.deepEqual(Object.keys(g), ['label', 'values', 'rev', 'stepUp']);
    assert.equal(g.stepUp, false);
    assert.equal(g.rev, await revOf(g.values));
    assert.match(g.rev, /^[0-9a-f]{32}$/);
  }
  const v = (g) => r.json.groups[g].values;
  assert.deepEqual(v('details'), { tagline: SITE.tagline, description: SITE.description, email: SITE.email, byline: SITE.byline });
  assert.deepEqual(v('social'), { social: SITE.social.map(({ name, href }) => ({ name, href })) });
  assert.deepEqual(v('home'), { spotlightSpecies: ['lion', 'midwife-toad'], popularPosts: ['barn-owl', 'lion'] });
  assert.deepEqual(v('slides').slides[0], { id: 'africa', alt: SITE.slides[0].alt, kicker: 'One planet, every creature', title: 'Africa', text: SITE.slides[0].text, cta: { label: 'Watch the film', href: 'https://www.youtube.com/watch?v=WW0ibGA57jw' } });
  assert.equal(v('slides').slides[2].kicker, '', 'a slide without a small heading shows an empty one');
  assert.deepEqual(v('videos').videos, VIDEOS.map((x) => ({ id: x.id, title: x.title, description: x.description, featured: x.featured === true })));
  assert.deepEqual(v('categories').categories[0], {
    slug: 'animals', short: CATS[0].short, seoTitle: CATS[0].seoTitle, seoDescription: CATS[0].seoDescription, keywords: CATS[0].keywords, labels: CATS[0].labels,
  });
  assert.ok(!JSON.stringify(r.json).includes('Hand-written'), 'the hand-written description is not part of the form');
  assert.deepEqual(r.json.options.posts, [
    { slug: 'barn-owl', title: 'barn-owl', category: null, label: null },
    { slug: 'lion', title: 'Lion', category: 'animals', label: 'mammals' },
    { slug: 'midwife-toad', title: 'Midwife Toad', category: 'animals', label: 'amphibians' },
  ]);
  assert.deepEqual(r.json.options.videos, VIDEOS.map((x) => ({ id: x.id, provider: x.provider, section: x.section, videoId: x.videoId })));
  assert.deepEqual(r.json.options.categories, [{ slug: 'animals', name: 'Animals' }, { slug: 'birds', name: 'Birds' }]);
  assert.deepEqual(r.json.options.slides, [{ id: 'africa', image: 'elephants' }, { id: 'serengeti', image: 'lions' }, { id: 'birds', image: 'flamingos' }]);
  assert.deepEqual(r.json.options.social, [{ name: 'Facebook', icon: 'facebook' }, { name: 'Instagram', icon: 'instagram' }, { name: 'Threads', icon: 'threads' }, { name: 'YouTube', icon: 'youtube' }, { name: 'TikTok', icon: 'tiktok' }]);
});

test('settings: GitHub cannot be read or a file is gone: 503, never a stack', async () => {
  const a = setup();
  const owner = await member(a.env, 'owner@example.com', 'Olu Owner', 'owner');
  a.wildlife.failNext = 'boom at line 12 of secret-token-file';
  const r = await call(a.env, 'GET', `${W}/site/settings`, { token: owner });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: 'catalog_unavailable' });
  const b = setup({}, { 'content/videos.json': null });
  const owner2 = await member(b.env, 'owner@example.com', 'Olu Owner', 'owner');
  assert.equal((await call(b.env, 'GET', `${W}/site/settings`, { token: owner2 })).status, 503);
  const c = setup({}, { 'content/site.json': '{ not json' });
  const owner3 = await member(c.env, 'owner@example.com', 'Olu Owner', 'owner');
  assert.equal((await call(c.env, 'GET', `${W}/site/settings`, { token: owner3 })).status, 503);
});

test('PUT settings: an unknown group and a request that is not a form are refused before anything is read', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const n = wildlife.requests.length;
  for (const g of ['pictures', 'switches', 'contact', 'nothing']) {
    const r = await call(env, 'PUT', `${W}/site/settings/${g}`, { token: owner, body: { rev: 'a', values: {} } });
    assert.equal(r.status, 400, g);
    assert.equal(r.json.error, 'bad_group');
  }
  for (const body of [{ values: {} }, { rev: 1, values: {} }, { rev: 'a' }, { rev: 'a', values: [] }, { rev: 'a', values: 'x' }, { rev: 'a'.repeat(65), values: {} }]) {
    const r = await call(env, 'PUT', `${W}/site/settings/details`, { token: owner, body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error, 'bad_request');
  }
  assert.equal(wildlife.requests.length, n);
});

// ---------- settings: details ----------

test('details: one commit that changes the one key and leaves every other byte; the same values again change nothing', async () => {
  const { env, wildlife, mayobe } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const r = await save(env, admin, 'details', (v) => { v.tagline = '  Every creature,\u00a0written   up properly '; });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(Object.keys(r.json), ['state', 'commit', 'group']);
  assert.equal(r.json.state, 'published');
  assert.equal(r.json.group, 'details');
  assert.equal(r.json.commit, wildlife.head);
  assert.equal(wildlife.commits.length, 1);
  assert.equal(mayobe.commits.length, 0);
  const c = lastCommit(wildlife);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path), ['content/site.json']);
  assert.deepEqual(c.fileChanges.deletions, []);
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ tagline: 'Every creature, written up properly' }));
  assert.equal(c.message.headline, 'Settings: Site details');
  assert.equal(c.message.body, 'Published-by: Ada Admin (admin)');
  assert.deepEqual((await audits(env, 'site.settings')).map((a) => [a.target, JSON.parse(a.detail_json)]), [
    ['wildlife:settings:details', { group: 'details', keys: ['tagline'], commit: r.json.commit, site: 'wildlife' }],
  ]);

  const again = await save(env, admin, 'details', () => {});
  assert.deepEqual(again.json, { state: 'unchanged', group: 'details' });
  assert.equal(wildlife.commits.length, 1);
  assert.equal((await audits(env, 'site.settings')).length, 1);

  const all = await save(env, admin, 'details', () => ({ tagline: 'Ten letters at least', description: 'd'.repeat(50), email: 'hello@wildlifeuniverse.org', byline: 'The Team' }));
  assert.equal(all.json.state, 'published');
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ tagline: 'Ten letters at least', description: 'd'.repeat(50), email: 'hello@wildlifeuniverse.org', byline: 'The Team' }));
  assert.deepEqual(JSON.parse((await audits(env, 'site.settings'))[1].detail_json).keys, ['tagline', 'description', 'email', 'byline']);
});

test('details: every rule, field by field; nothing is written', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const cases = [
    [{ tagline: 'too short' }, 'tagline'],
    [{ tagline: 't'.repeat(201) }, 'tagline'],
    [{ tagline: 'A tagline with <b>markup</b> in it' }, 'tagline'],
    [{ tagline: 'A tagline with a hidden\u200b character' }, 'tagline'],
    [{ tagline: 7 }, 'tagline'],
    [{ description: 'd'.repeat(49) }, 'description'],
    [{ description: 'd'.repeat(301) }, 'description'],
    [{ email: 'not an address' }, 'email'],
    [{ email: `${'a'.repeat(120)}@example.org` }, 'email'],
    [{ email: 'a@b' }, 'email'],
    [{ byline: 'x' }, 'byline'],
    [{ byline: 'b'.repeat(81) }, 'byline'],
  ];
  for (const [over, field] of cases) {
    const r = await save(env, owner, 'details', (v) => Object.assign(v, over));
    assert.equal(r.status, 422, JSON.stringify(over));
    assert.equal(r.json.error, 'invalid');
    assert.deepEqual(Object.keys(r.json.fields), [field], JSON.stringify(over));
    assertCalm(r.json.fields);
  }
  const two = await save(env, owner, 'details', (v) => Object.assign(v, { tagline: 'x', byline: '' }));
  assert.deepEqual(Object.keys(two.json.fields).sort(), ['byline', 'tagline']);
  assert.equal(wildlife.commits.length, 0);
});

test('a save on values that changed on the website since the form was opened: 409 with the live values, nothing written', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const got = await call(env, 'GET', `${W}/site/settings`, { token: owner });
  const g = got.json.groups.details;
  wildlife.moveHead({ 'content/site.json': siteText({ byline: 'Someone Else Wrote This' }) });
  const r = await call(env, 'PUT', `${W}/site/settings/details`, { token: owner, body: { rev: g.rev, values: { ...g.values, tagline: 'A new tagline of mine' } } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.deepEqual(r.json.live, { ...g.values, byline: 'Someone Else Wrote This' });
  assert.equal(r.json.rev, await revOf(r.json.live));
  assert.equal(wildlife.commits.length, 0);
  // another group of the same file did not change: its form still saves
  const home = await call(env, 'PUT', `${W}/site/settings/home`, { token: owner, body: { rev: got.json.groups.home.rev, values: { spotlightSpecies: ['lion'], popularPosts: ['barn-owl', 'lion'] } } });
  assert.equal(home.json.state, 'published');
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ byline: 'Someone Else Wrote This', spotlightSpecies: ['lion'] }));
  // with the live fingerprint the first form saves too
  const retry = await call(env, 'PUT', `${W}/site/settings/details`, { token: owner, body: { rev: r.json.rev, values: { ...r.json.live, tagline: 'A new tagline of mine' } } });
  assert.equal(retry.json.state, 'published');
});

test('a push that lands during the save: the save is made again on the new head; a second one is try_again', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  wildlife.moveHeadOnCommit = 1;
  const r = await save(env, owner, 'details', (v) => { v.byline = 'The Editorial Team'; });
  assert.equal(r.json.state, 'published');
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ byline: 'The Editorial Team' }));
  wildlife.moveHeadOnCommit = 2;
  const again = await save(env, owner, 'details', (v) => { v.byline = 'Another Team'; });
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'try_again');
});

test('settings and pictures count on the person\'s publishing budget', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  let last;
  for (let i = 0; i < 31; i++) last = await call(env, 'GET', `${W}/site/settings`, { token: owner });
  assert.equal(last.status, 429);
  assert.equal(last.json.error, 'rate_limited');
  for (const [m, p] of [['PUT', '/site/settings/details'], ['DELETE', '/media/toad-1.webp']]) {
    const r = await call(env, m, `${W}${p}`, { token: owner, body: m === 'PUT' ? { rev: 'x', values: {} } : undefined });
    assert.equal(r.status, 429, `${m} ${p}`);
  }
  assert.equal(wildlife.commits.length, 0);
});

// ---------- settings: social links ----------

test('social: only the addresses change; names, icons, order and count are the website\'s', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await save(env, owner, 'social', (v) => { v.social[1].href = 'https://www.instagram.com/wildlifeuniverse/'; });
  assert.equal(r.json.state, 'published', JSON.stringify(r.json));
  const want = structuredClone(SITE.social);
  want[1].href = 'https://www.instagram.com/wildlifeuniverse/';
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ social: want }));
  assert.deepEqual(JSON.parse((await audits(env, 'site.settings'))[0].detail_json).keys, ['social']);

  const bad = [
    ['', 'social.0.href'],
    ['http://www.facebook.com/x', 'social.0.href'],
    ['www.facebook.com/x', 'social.0.href'],
    ['https://user:pw@www.facebook.com/x', 'social.0.href'],
    ['https://www.facebook.com:8443/x', 'social.0.href'],
    ['https://www.facebook.com/a b', 'social.0.href'],
    ['https://www.facebook.com/"><script>', 'social.0.href'],
    [`https://www.facebook.com/${'a'.repeat(200)}`, 'social.0.href'],
    ['javascript:alert(1)', 'social.0.href'],
    [5, 'social.0.href'],
  ];
  for (const [href, field] of bad) {
    const x = await save(env, owner, 'social', (v) => { v.social[0].href = href; });
    assert.equal(x.status, 422, String(href));
    assert.deepEqual(x.json.fields, { [field]: 'Give the full address, starting with https://' });
  }
  const renamed = await save(env, owner, 'social', (v) => { v.social[2].name = 'Mastodon'; });
  assert.deepEqual(Object.keys(renamed.json.fields), ['social.2.name']);
  const fewer = await save(env, owner, 'social', (v) => { v.social.pop(); });
  assert.deepEqual(Object.keys(fewer.json.fields), ['social']);
  const more = await save(env, owner, 'social', (v) => { v.social.push({ name: 'X', href: 'https://x.com/wildlife' }); });
  assert.deepEqual(Object.keys(more.json.fields), ['social']);
  const swapped = await save(env, owner, 'social', (v) => { v.social.reverse(); });
  assert.equal(swapped.status, 422);
  const icon = await save(env, owner, 'social', (v) => { v.social[0].icon = 'evil'; v.social[0].href = 'https://www.facebook.com/wildlife'; });
  assert.equal(icon.json.state, 'published');
  assert.equal(JSON.parse(textOf(wildlife, 'content/site.json')).social[0].icon, 'facebook', 'an icon is never taken from the form');
  assert.equal(wildlife.commits.length, 2);
});

// ---------- settings: home page ----------

test('home: the featured species and the popular posts are live articles, without repeats', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await save(env, owner, 'home', (v) => { v.spotlightSpecies = ['barn-owl', 'lion', 'midwife-toad']; });
  assert.equal(r.json.state, 'published', JSON.stringify(r.json));
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ spotlightSpecies: ['barn-owl', 'lion', 'midwife-toad'] }));
  assert.deepEqual(JSON.parse((await audits(env, 'site.settings'))[0].detail_json).keys, ['spotlightSpecies']);
  const cases = [
    [{ spotlightSpecies: [] }, 'spotlightSpecies'],
    [{ spotlightSpecies: ['lion', 'lion'] }, 'spotlightSpecies'],
    [{ spotlightSpecies: ['lion', 'not-on-the-site'] }, 'spotlightSpecies'],
    [{ spotlightSpecies: ['lion', 'Bad Slug'] }, 'spotlightSpecies'],
    [{ spotlightSpecies: ['lion', 7] }, 'spotlightSpecies'],
    [{ spotlightSpecies: 'lion' }, 'spotlightSpecies'],
    [{ spotlightSpecies: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'spotlightSpecies'],
    [{ popularPosts: [] }, 'popularPosts'],
    [{ popularPosts: ['lion', 'barn-owl', 'lion'] }, 'popularPosts'],
    [{ popularPosts: ['gone'] }, 'popularPosts'],
    [{ popularPosts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, 'popularPosts'],
  ];
  for (const [over, field] of cases) {
    const x = await save(env, owner, 'home', (v) => Object.assign(v, over));
    assert.equal(x.status, 422, JSON.stringify(over));
    assert.deepEqual(Object.keys(x.json.fields), [field], JSON.stringify(over));
    assertCalm(x.json.fields);
  }
  assert.equal(wildlife.commits.length, 1);
});

// ---------- settings: slides ----------

test('slides: the words and the order change; pictures, layout and every other key of a slide stay', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await save(env, owner, 'slides', (v) => {
    const [africa, serengeti, birds] = v.slides;
    serengeti.title = 'The Serengeti';
    serengeti.cta = { label: 'Meet the lions', href: '/animals/mammals/lion/#range' };
    africa.cta.href = 'https://www.youtube.com/watch?v=abcdefghijk&t=10';
    v.slides = [birds, serengeti, africa];
  });
  assert.equal(r.json.state, 'published', JSON.stringify(r.json));
  const [africa, serengeti, birds] = structuredClone(SITE.slides);
  serengeti.title = 'The Serengeti';
  serengeti.cta = { label: 'Meet the lions', href: '/animals/mammals/lion/#range' };
  africa.cta = { label: 'Watch the film', href: 'https://www.youtube.com/watch?v=abcdefghijk&t=10', video: 'WW0ibGA57jw' };
  assert.equal(textOf(wildlife, 'content/site.json'), siteText({ slides: [birds, serengeti, africa] }));
  assert.ok(!('kicker' in JSON.parse(textOf(wildlife, 'content/site.json')).slides[0]), 'an empty small heading is not added to a slide that had none');
  assert.deepEqual(JSON.parse((await audits(env, 'site.settings'))[0].detail_json).keys, ['slides']);

  const cases = [
    [(s) => { s[0].alt = 'short'; }, 'slides.0.alt'],
    [(s) => { s[0].alt = 'a'.repeat(301); }, 'slides.0.alt'],
    [(s) => { s[1].kicker = 'k'.repeat(61); }, 'slides.1.kicker'],
    [(s) => { s[1].title = 'x'; }, 'slides.1.title'],
    [(s) => { s[1].title = 't'.repeat(61); }, 'slides.1.title'],
    [(s) => { s[2].text = 'too short'; }, 'slides.2.text'],
    [(s) => { s[2].text = 'A text with <i>markup</i> inside it'; }, 'slides.2.text'],
    [(s) => { s[2].cta.label = 'x'; }, 'slides.2.cta.label'],
    [(s) => { s[2].cta.label = 'l'.repeat(41); }, 'slides.2.cta.label'],
    [(s) => { s[0].cta.href = '//evil.example/x'; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = '/animals/?q=1'; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = '/a b/'; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = 'http://example.org/'; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = 'javascript:alert(1)'; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = `/${'a'.repeat(200)}`; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta.href = `https://example.org/${'a'.repeat(300)}`; }, 'slides.0.cta.href'],
    [(s) => { s[0].cta = null; }, 'slides.0.cta.label'],
    [(s) => { s.pop(); }, 'slides'],
    [(s) => { s.push({ ...s[0], id: 'new-one' }); }, 'slides'],
    [(s) => { s[0].id = 'renamed'; }, 'slides'],
    [(s) => { s[1] = { ...s[0] }; }, 'slides'],
  ];
  for (const [change, field] of cases) {
    const x = await save(env, owner, 'slides', (v) => { change(v.slides); });
    assert.equal(x.status, 422, field);
    assert.ok(Object.keys(x.json.fields).includes(field), `${field}: ${JSON.stringify(x.json.fields)}`);
    assertCalm(x.json.fields);
  }
  const notAList = await save(env, owner, 'slides', () => ({ slides: 'x' }));
  assert.deepEqual(Object.keys(notAList.json.fields), ['slides']);
  assert.equal(wildlife.commits.length, 1);
});

// ---------- settings: videos ----------

test('pyJson: one line as Python\'s json.dumps(…, ensure_ascii=False) writes it', () => {
  assert.equal(`${pyJson(VIDEOS)}\n`, VIDEOS_TEXT);
  assert.equal(pyJson({ a: [1, 2.5, 'x'], b: { c: null, d: true, e: false }, f: [], g: {} }), '{"a": [1, 2.5, "x"], "b": {"c": null, "d": true, "e": false}, "f": [], "g": {}}');
  assert.equal(pyJson('é — "q" \\ \n\t\u0001 ’'), '"é — \\"q\\" \\\\ \\n\\t\\u0001 ’"');
  assert.throws(() => pyJson({ a: undefined }));
  assert.throws(() => pyJson(NaN));
});

test('videos: titles, descriptions, the order and the featured film change; every other key and the file\'s one-line style stay', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await save(env, owner, 'videos', (v) => {
    const [short, doc1, doc2] = v.videos;
    doc1.featured = true;
    doc1.title = 'Smart insects, "clever" bees';
    doc2.featured = false;
    short.description = '';
    v.videos = [doc2, short, doc1];
  });
  assert.equal(r.json.state, 'published', JSON.stringify(r.json));
  assert.deepEqual(lastCommit(wildlife).fileChanges.additions.map((a) => a.path), ['content/videos.json']);
  const want = '[{"id": "v_doc_2", "provider": "youtube", "section": "documentaries", "title": "AFRICA WILDLIFE", "description": "Explore the natural wilderness of Africa.", "videoId": "WW0ibGA57jw", "handle": "", "channel": "Wildlife Universe", "seconds": 2812, "uploadDate": "2021-04-04", "thumbs": [], "topic": "africa"}, '
    + '{"id": "v_short_1", "provider": "tiktok", "section": "shorts", "title": "Spotted Hyena of the Serengeti", "description": "", "videoId": "7627565675602578709", "handle": "wildlifeuniverse", "src": "/media/shorts/hyena.mp4", "still": "/media/shorts/hyena.webp", "seconds": 162.2, "width": 576, "height": 1024, "card": "/media/shorts/hyena-card.webp"}, '
    + '{"id": "v_doc_1", "provider": "youtube", "section": "documentaries", "title": "Smart insects, \\"clever\\" bees", "description": "Bumblebees can use tools.", "videoId": "Iy6eAE3hmas", "handle": "", "channel": "DW Documentary", "seconds": 2546, "uploadDate": "2024-09-18", "topic": "insects", "thumbs": ["sd", "maxres"], "featured": true}]\n';
  assert.equal(textOf(wildlife, 'content/videos.json'), want);
  assert.equal(lastCommit(wildlife).message.headline, 'Settings: Videos');
  assert.deepEqual((await audits(env, 'site.settings')).map((a) => [a.target, JSON.parse(a.detail_json).keys]), [['wildlife:settings:videos', ['videos']]]);

  // one documentary is taken off: left out of the form
  const less = await save(env, owner, 'videos', (v) => { v.videos = v.videos.filter((x) => x.id !== 'v_doc_2'); });
  assert.equal(less.json.state, 'published');
  assert.deepEqual(JSON.parse(textOf(wildlife, 'content/videos.json')).map((x) => x.id), ['v_short_1', 'v_doc_1']);
  assert.ok(textOf(wildlife, 'content/videos.json').endsWith('}]\n'));
  const same = await save(env, owner, 'videos', () => {});
  assert.deepEqual(same.json, { state: 'unchanged', group: 'videos' });

  const cases = [
    [(l) => l.filter((x) => x.id !== 'v_short_1'), 'videos'], // the last one of its section
    [(l) => l.filter((x) => x.id !== 'v_doc_1'), 'videos'],
    [() => [], 'videos'],
    [(l) => [...l, { id: 'v_new', title: 'A new video', description: '', featured: false }], 'videos'],
    [(l) => [l[0], { ...l[1], id: 'v_unknown' }], 'videos.1.id'],
    [(l) => [l[0], l[1], l[1]], 'videos'],
    [(l) => [l[0], l[0]], 'videos.1.id'],
    [(l) => { l[0].title = 'x'; return l; }, 'videos.0.title'],
    [(l) => { l[0].title = 't'.repeat(121); return l; }, 'videos.0.title'],
    [(l) => { l[1].description = 'd'.repeat(601); return l; }, 'videos.1.description'],
    [(l) => { l[1].description = 'With <b>markup</b>'; return l; }, 'videos.1.description'],
    [(l) => { l[0].featured = true; return l; }, 'videos.0.featured'], // a short
    [(l) => { l[1].featured = 'yes'; return l; }, 'videos.1.featured'],
  ];
  for (const [change, field] of cases) {
    const x = await save(env, owner, 'videos', (v) => { v.videos = change(v.videos); });
    assert.equal(x.status, 422, field);
    assert.ok(Object.keys(x.json.fields).includes(field), `${field}: ${JSON.stringify(x.json.fields)}`);
    assertCalm(x.json.fields);
  }
  assert.equal(wildlife.commits.length, 2);
});

test('videos: at most one featured film; a file without a last new line keeps none; a file written another way is not rewritten', async () => {
  const a = setup({}, { 'content/videos.json': VIDEOS_TEXT.slice(0, -1) });
  const owner = await member(a.env, 'owner@example.com', 'Olu Owner', 'owner');
  const two = await save(a.env, owner, 'videos', (v) => { v.videos[1].featured = true; });
  assert.deepEqual(Object.keys(two.json.fields), ['videos.2.featured']);
  const r = await save(a.env, owner, 'videos', (v) => { v.videos[2].title = 'Africa Wildlife'; });
  assert.equal(r.json.state, 'published');
  assert.equal(textOf(a.wildlife, 'content/videos.json'), VIDEOS_TEXT.slice(0, -1).replace('AFRICA WILDLIFE', 'Africa Wildlife'));

  const b = setup({}, { 'content/videos.json': `${JSON.stringify(VIDEOS, null, 2)}\n` });
  const owner2 = await member(b.env, 'owner@example.com', 'Olu Owner', 'owner');
  assert.equal((await call(b.env, 'GET', `${W}/site/settings`, { token: owner2 })).status, 200, 'it can still be read');
  const x = await save(b.env, owner2, 'videos', (v) => { v.videos[2].title = 'Africa Wildlife'; });
  assert.equal(x.status, 503);
  assert.equal(x.json.error, 'catalog_unavailable');
  assert.equal(b.wildlife.commits.length, 0);
});

// ---------- settings: categories and labels ----------

test('categories: the short texts change and a label is added; names, descriptions and existing labels stay, byte for byte', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  await call(env, 'GET', `${W}/site`, { token: owner }); // the editor's category list is in memory now
  const r = await save(env, owner, 'categories', (v) => {
    v.categories[1].short = 'Raptors, waterfowl and songbirds of every continent.';
    v.categories[1].keywords = '';
    v.categories[1].labels.push({ name: '  Birds of   Prey ' });
    v.categories[0].labels = [v.categories[0].labels[2], v.categories[0].labels[0], { name: 'Fish', slug: '' }, v.categories[0].labels[1]];
  });
  assert.equal(r.json.state, 'published', JSON.stringify(r.json));
  const want = structuredClone(CATS);
  want[1].short = 'Raptors, waterfowl and songbirds of every continent.';
  want[1].keywords = '';
  want[1].labels.push({ name: 'Birds of Prey', slug: 'birds-of-prey' });
  want[0].labels = [CATS[0].labels[2], CATS[0].labels[0], { name: 'Fish', slug: 'fish' }, CATS[0].labels[1]];
  assert.equal(textOf(wildlife, 'content/categories.json'), `${JSON.stringify(want, null, 2)}\n`);
  assert.deepEqual(lastCommit(wildlife).fileChanges.additions.map((a) => a.path), ['content/categories.json']);
  assert.deepEqual((await audits(env, 'site.settings')).map((a) => [a.target, JSON.parse(a.detail_json).keys]), [['wildlife:settings:categories', ['categories']]]);
  // the editor's list is fresh at once
  const site = await call(env, 'GET', `${W}/site`, { token: owner });
  assert.deepEqual(site.json.categories[1].labels.map((l) => l.slug), ['raptors', 'birds-of-prey']);

  const cases = [
    [(c) => { c[0].short = 'too short'; }, 'categories.0.short'],
    [(c) => { c[0].short = 's'.repeat(221); }, 'categories.0.short'],
    [(c) => { c[0].seoTitle = 'Short title'; }, 'categories.0.seoTitle'],
    [(c) => { c[0].seoTitle = 't'.repeat(91); }, 'categories.0.seoTitle'],
    [(c) => { c[1].seoDescription = 'd'.repeat(59); }, 'categories.1.seoDescription'],
    [(c) => { c[1].seoDescription = 'd'.repeat(221); }, 'categories.1.seoDescription'],
    [(c) => { c[1].keywords = 'k'.repeat(401); }, 'categories.1.keywords'],
    [(c) => { c[1].keywords = 'birds, <script>'; }, 'categories.1.keywords'],
    [(c) => { c[0].labels.pop(); }, 'categories.0.labels'], // an existing label left out
    [(c) => { c[0].labels[0].name = 'Red List'; }, 'categories.0.labels'], // renamed: the label the website has is missing
    [(c) => { c[0].labels[0].slug = 'other'; }, 'categories.0.labels.0'],
    [(c) => { c[0].labels.push({ name: 'Mammals' }); }, `categories.0.labels.${4}`],
    [(c) => { c[0].labels.push({ name: 'MAMMALS' }); }, 'categories.0.labels.4'], // the same slug
    [(c) => { c[0].labels.push({ name: 'x' }); }, 'categories.0.labels.4'],
    [(c) => { c[0].labels.push({ name: 'l'.repeat(41) }); }, 'categories.0.labels.4'],
    [(c) => { c[0].labels.push({ name: 'Reptiles <b>' }); }, 'categories.0.labels.4'],
    [(c) => { c[0].labels.push({ name: 'Reptiles; snakes' }); }, 'categories.0.labels.4'],
    [(c) => { c[0].labels.push({ name: "&'-" }); }, 'categories.0.labels.4'], // no slug comes out of it
    [(c) => { c[0].labels.push({ name: 7 }); }, 'categories.0.labels.4'],
    [(c) => { c[0].labels = 'x'; }, 'categories.0.labels'],
    [(c) => { for (let i = 0; i < 6; i++) c[i % 2].labels.push({ name: `New label ${i}` }); }, 'categories.1.labels'], // 6 new in one save
    [(c) => { c.pop(); }, 'categories'],
    [(c) => { c.reverse(); }, 'categories'],
    [(c) => { c[0].slug = 'beasts'; }, 'categories'],
    [(c) => { c.push({ ...c[0], slug: 'insects' }); }, 'categories'],
  ];
  for (const [change, field] of cases) {
    const x = await save(env, owner, 'categories', (v) => { change(v.categories); });
    assert.equal(x.status, 422, field);
    assert.ok(Object.keys(x.json.fields).includes(field), `${field}: ${JSON.stringify(x.json.fields)}`);
    assertCalm(x.json.fields);
  }
  // a name or a description sent by the form is never taken
  const sneaky = await save(env, owner, 'categories', (v) => { v.categories[0].name = 'Beasts'; v.categories[0].description = '<script>x</script>'; v.categories[0].keywords = 'animals, mammals'; });
  assert.equal(sneaky.json.state, 'published');
  const now = JSON.parse(textOf(wildlife, 'content/categories.json'));
  assert.equal(now[0].name, 'Animals');
  assert.equal(now[0].description, CATS[0].description);
  assert.equal(now[0].keywords, 'animals, mammals');
  assert.equal(wildlife.commits.length, 2);
});

test('categories: at most 20 labels in a category, and a label can be written with & and an apostrophe', async () => {
  const many = structuredClone(CATS);
  many[1].labels = Array.from({ length: 19 }, (_, i) => ({ name: `Group ${i}`, slug: `group-${i}` }));
  const { env, wildlife } = setup({}, { 'content/categories.json': `${JSON.stringify(many, null, 2)}\n` });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const two = await save(env, owner, 'categories', (v) => { v.categories[1].labels.push({ name: 'One more' }, { name: 'And another' }); });
  assert.deepEqual(Object.keys(two.json.fields), ['categories.1.labels']);
  const one = await save(env, owner, 'categories', (v) => { v.categories[1].labels.push({ name: "Bird's Nests&Eggs" }); });
  assert.equal(one.json.state, 'published', JSON.stringify(one.json));
  assert.deepEqual(JSON.parse(textOf(wildlife, 'content/categories.json'))[1].labels.at(-1), { name: "Bird's Nests&Eggs", slug: 'birds-nestseggs' });
});

test('the pure checks: a value the file already has is kept as it is, whatever today\'s rules say', () => {
  const live = { site: { ...SITE, tagline: 'Short', popularPosts: ['gone-from-the-site'] }, categories: CATS, videos: VIDEOS };
  const ctx = { posts: new Set(['lion', 'midwife-toad', 'barn-owl']) };
  const d = checkWildlifeGroup('details', { ...readWildlifeGroup('details', live), byline: 'The New Team' }, live, ctx);
  assert.deepEqual(d.fields, {});
  assert.equal(d.values.tagline, 'Short');
  assert.equal(d.values.byline, 'The New Team');
  const h = checkWildlifeGroup('home', { spotlightSpecies: ['lion'], popularPosts: ['gone-from-the-site'] }, live, ctx);
  assert.deepEqual(h.fields, {});
  assert.deepEqual(h.values, { spotlightSpecies: ['lion'], popularPosts: ['gone-from-the-site'] });
  assert.deepEqual(checkWildlifeGroup('home', [], live, ctx).fields, { form: 'The form could not be read.' });
  for (const g of WILDLIFE_GROUP_NAMES) assert.deepEqual(checkWildlifeGroup(g, readWildlifeGroup(g, live), live, ctx).fields, {}, g);
});

// ---------- the pictures library ----------

test('pictures: the list of /media/inline, by name, with the address of each', async () => {
  const { env, wildlife } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const r = await call(env, 'GET', `${W}/media`, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.max, 1_500_000);
  assert.equal(MEDIA_MAX, 1_500_000);
  assert.deepEqual(r.json.items.map((i) => i.name), ['lion_2.old.jpg', 'toad-1.webp']);
  assert.deepEqual(Object.keys(r.json.items[1]), ['name', 'path', 'url', 'oid']);
  assert.equal(r.json.items[1].path, '/media/inline/toad-1.webp');
  assert.equal(r.json.items[1].url, `${ORIGIN}/media/inline/toad-1.webp`);
  assert.match(r.json.items[1].oid, /^[0-9a-f]{40}$/);
  const n = wildlife.requests.length;
  await call(env, 'GET', `${W}/media`, { token: admin });
  assert.equal(wildlife.requests.length, n, 'kept for five minutes');
  const empty = setup({}, Object.fromEntries(['toad-1.webp', 'lion_2.old.jpg', 'Not A Name.webp', 'notes.txt', 'deep/inside.webp'].map((x) => [`static/media/inline/${x}`, null])));
  const owner = await member(empty.env, 'owner@example.com', 'Olu Owner', 'owner');
  assert.deepEqual((await call(empty.env, 'GET', `${W}/media`, { token: owner })).json.items, []);
  empty.wildlife.failNext = 'boom';
  resetMediaCache();
  assert.equal((await call(empty.env, 'GET', `${W}/media`, { token: owner })).status, 503);
});

test('pictures: an upload is a real, still WebP under a free, well-formed name; one commit adds its bytes', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  await call(env, 'GET', `${W}/media`, { token: owner });
  const put = (name, bytes, type) => fetchRaw(env, 'PUT', `${W}/media/${name}`, owner, bytes, type);
  const refused = [
    ['Barn-Owl.webp', PICTURE, 'image/webp', 422, 'bad_name'],
    ['barn owl.webp', PICTURE, 'image/webp', 422, 'bad_name'],
    ['barn-owl.jpg', PICTURE, 'image/jpeg', 422, 'bad_name'],
    ['barn-owl.png', PICTURE, 'image/webp', 422, 'bad_name'],
    ['-barn.webp', PICTURE, 'image/webp', 422, 'bad_name'],
    ['barn..owl.webp', PICTURE, 'image/webp', 422, 'bad_name'],
    [`${'a'.repeat(100)}.webp`, PICTURE, 'image/webp', 422, 'bad_name'],
    ['barn-owl.webp', PICTURE, 'image/png', 415, 'unsupported_type'],
    ['barn-owl.webp', PICTURE, 'application/json', 415, 'unsupported_type'],
    ['barn-owl.webp', PICTURE, '', 415, 'unsupported_type'],
    ['barn-owl.webp', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]), 'image/webp', 415, 'unsupported_type'],
    ['barn-owl.webp', new Uint8Array(0), 'image/webp', 415, 'unsupported_type'],
    ['barn-owl.webp', vp8x(800, 600, 0x02), 'image/webp', 422, 'picture_not_allowed'], // animated
    ['barn-owl.webp', padded(64, MEDIA_MAX + 6), 'image/webp', 413, 'too_large'], // two bytes over
    ['toad-1.webp', vp8l(10, 10), 'image/webp', 409, 'name_taken'],
    ['toad-1.webp', PICTURE, 'image/webp', 409, 'name_taken'], // also the very same bytes: nothing is overwritten without a word
  ];
  for (const [name, bytes, type, status, err] of refused) {
    const r = await put(encodeURIComponent(name), bytes, type);
    assert.equal(r.status, status, `${name} ${type}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.error, err, name);
  }
  assert.equal(wildlife.commits.length, 0);

  const big = padded(64, MEDIA_MAX + 4); // exactly the most that is taken
  assert.equal(big.length, MEDIA_MAX);
  const r = await put('barn-owl.2.webp', big, 'image/webp; charset=binary');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(r.json, { commit: wildlife.head, name: 'barn-owl.2.webp', path: '/media/inline/barn-owl.2.webp', url: `${ORIGIN}/media/inline/barn-owl.2.webp` });
  const c = lastCommit(wildlife);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path), ['static/media/inline/barn-owl.2.webp']);
  assert.deepEqual(c.fileChanges.deletions, []);
  assert.ok(decoded(c.fileChanges.additions[0]).equals(Buffer.from(big)), 'the bytes as they were sent');
  assert.equal(c.message.headline, 'Add picture: barn-owl.2.webp');
  assert.deepEqual((await audits(env, 'media.%')).map((a) => [a.action, a.target, JSON.parse(a.detail_json)]), [
    ['media.added', 'wildlife:media:barn-owl.2.webp', { bytes: MEDIA_MAX, commit: r.json.commit, site: 'wildlife' }],
  ]);
  // the list is fresh at once, and the name is taken now
  assert.deepEqual((await call(env, 'GET', `${W}/media`, { token: owner })).json.items.map((i) => i.name), ['barn-owl.2.webp', 'lion_2.old.jpg', 'toad-1.webp']);
  assert.equal((await put('barn-owl.2.webp', PICTURE, 'image/webp')).json.error, 'name_taken');
});

test('pictures: one is removed in one commit, unless an open draft of this website still shows it', async () => {
  const { env, wildlife } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const del = (name) => call(env, 'DELETE', `${W}/media/${name}`, { token: owner });
  for (const name of ['nothing-here.webp', 'Not%20A%20Name.webp', 'notes.txt', 'deep']) {
    const r = await del(name);
    assert.equal(r.status, 404, name);
    assert.equal(r.json.error, 'not_found');
  }
  const body = '<figure class="inline-figure"><img src="/media/inline/toad-1.webp" alt="A toad"></figure>';
  const draft = await call(env, 'POST', `${W}/drafts`, { token: owner, body: { slug: 'new-toad', data: { title: 'New toad' }, body } });
  assert.equal(draft.status, 201, JSON.stringify(draft.json));
  // a draft of ANOTHER website with the same text does not count
  await env.DB.prepare("INSERT INTO site_drafts (id, site, slug, author_id, data_json, body, status, rev, updated_at) SELECT 'other-site-draft', 'elsewhere', 'x', author_id, '{}', ?, 'draft', 1, 1 FROM site_drafts LIMIT 1")
    .bind('<img src="/media/inline/lion_2.old.jpg" alt="x">').run();
  const used = await del('toad-1.webp');
  assert.equal(used.status, 409);
  assert.deepEqual(used.json, { error: 'in_use', drafts: 1 });
  assert.equal(wildlife.commits.length, 0);

  const r = await del('lion_2.old.jpg');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { commit: wildlife.head });
  const c = lastCommit(wildlife);
  assert.deepEqual(c.fileChanges.additions, []);
  assert.deepEqual(c.fileChanges.deletions, [{ path: 'static/media/inline/lion_2.old.jpg' }]);
  assert.equal(c.message.headline, 'Remove picture: lion_2.old.jpg');
  assert.deepEqual((await audits(env, 'media.removed')).map((a) => [a.target, JSON.parse(a.detail_json)]), [['wildlife:media:lion_2.old.jpg', { commit: r.json.commit, site: 'wildlife' }]]);
  assert.deepEqual((await call(env, 'GET', `${W}/media`, { token: owner })).json.items.map((i) => i.name), ['toad-1.webp']);
  // a draft that is published or discarded no longer holds a picture back
  await env.DB.prepare("UPDATE site_drafts SET status = 'published' WHERE site = 'wildlife'").run();
  assert.equal((await del('toad-1.webp')).status, 200);
});

// ---------- who is reading now ----------

test('live: the readers of this website now, rebuilt field by field, with each page\'s title', async () => {
  const { env, wEngage, mEngage } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  wEngage.setLive({
    now: 2, last30: 5, today: 12, secret: 'never shown',
    pages: [{ path: '/animals/mammals/lion/', readers: 1, secret: 'never shown' }, { path: '/', readers: 1 }, { path: '/not-in-the-index/', readers: 1 }],
    days: [{ day: '2026-12-22', readers: 30 }, { day: '2026-12-23', readers: 41, secret: 'x' }],
  });
  const r = await call(env, 'GET', `${W}/audience/live`, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, {
    now: 2, last30: 5, today: 12,
    pages: [{ path: '/animals/mammals/lion/', title: 'Lion', readers: 1 }, { path: '/', title: 'Home page', readers: 1 }, { path: '/not-in-the-index/', title: '/not-in-the-index/', readers: 1 }],
    days: [{ day: '2026-12-22', readers: 30 }, { day: '2026-12-23', readers: 41 }],
  });
  assert.deepEqual(wEngage.log, ['GET /v1/admin/live']);
  assert.deepEqual(mEngage.log, [], 'the first website\'s readers\' Worker is never asked');
  wEngage.setLive(null);
  const own = await call(env, 'GET', `${W}/audience/live`, { token: admin });
  assert.equal(own.status, 200, JSON.stringify(own.json));
  assert.equal(own.json.now, 3);
});

test('live: page views come with it when the readers\' Worker counts them, checked and titled the same way', async () => {
  const { env, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const base = { now: 0, last30: 0, today: 0, pages: [], days: [] };
  const views = { today: 7, pages: [{ path: '/animals/mammals/lion/', views: 5, secret: 'x' }, { path: '/', views: 2 }], days: [{ day: '2026-12-25', views: 300, secret: 'x' }] };
  wEngage.setLive({ ...base, views });
  const r = await call(env, 'GET', `${W}/audience/live`, { token: owner });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.views, {
    today: 7, pages: [{ path: '/animals/mammals/lion/', title: 'Lion', views: 5 }, { path: '/', title: 'Home page', views: 2 }], days: [{ day: '2026-12-25', views: 300 }],
  });
  for (const bad of [{ ...views, today: -1 }, { ...views, pages: 'x' }, { ...views, pages: [{ path: 'https://evil.test/', views: 1 }] }, { ...views, days: [{ day: 'x', views: 1 }] }, 'x', []]) {
    wEngage.setLive({ ...base, views: bad });
    assert.equal((await call(env, 'GET', `${W}/audience/live`, { token: owner })).status, 502, JSON.stringify(bad).slice(0, 60));
  }
});

test('live: a readers\' Worker that does not count yet says so; a wrong answer is refused whole', async () => {
  const { env, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  wEngage.setLive({ error: 'Not found.' }, 404);
  const old = await call(env, 'GET', `${W}/audience/live`, { token: owner });
  assert.equal(old.status, 503);
  assert.equal(old.json.error, 'live_off');
  const good = { now: 0, last30: 0, today: 0, pages: [], days: [] };
  const bad = [
    'text', [], {},
    { ...good, now: -1 }, { ...good, today: 1.5 }, { ...good, last30: '3' }, { ...good, pages: 'x' }, { ...good, days: null },
    { ...good, pages: [null] }, { ...good, pages: [{ path: 'https://evil.test/', readers: 1 }] }, { ...good, pages: [{ path: '/a/', readers: -1 }] },
    { ...good, pages: Array.from({ length: 11 }, () => ({ path: '/a/', readers: 1 })) },
    { ...good, days: [{ day: 'yesterday', readers: 1 }] }, { ...good, days: [{ day: '2026-12-23', readers: null }] },
    { ...good, days: Array.from({ length: 32 }, () => ({ day: '2026-12-23', readers: 1 })) },
  ];
  for (const b of bad) {
    wEngage.setLive(b);
    const r = await call(env, 'GET', `${W}/audience/live`, { token: owner });
    assert.equal(r.status, 502, JSON.stringify(b).slice(0, 80));
    assert.equal(r.json.error, 'bad_upstream');
  }
});

// ---------- readers' reactions ----------

test('reactions: the figures of this website\'s own readers\' Worker, with each post\'s title and address', async () => {
  const { env, wEngage, mEngage } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  wEngage.setPostStats({
    totals: { comments: 7, like: 30, amazed: 9, sad: 2, angry: 1 },
    posts: [
      { slug: 'lion', comments: 5, like: 20, amazed: 8, sad: 1, angry: 1, secret: 'never shown' },
      { slug: 'not-in-the-index', comments: 2, like: 10, amazed: 1, sad: 1, angry: 0 },
    ],
    extra: 'never shown',
  });
  const r = await call(env, 'GET', `${W}/audience/reactions`, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, {
    totals: { comments: 7, like: 30, amazed: 9, sad: 2, angry: 1 },
    posts: [
      { slug: 'lion', title: 'Lion', url: `${ORIGIN}/animals/mammals/lion/`, comments: 5, like: 20, amazed: 8, sad: 1, angry: 1 },
      { slug: 'not-in-the-index', title: 'not-in-the-index', url: null, comments: 2, like: 10, amazed: 1, sad: 1, angry: 0 },
    ],
  });
  assert.deepEqual(wEngage.log, ['GET /v1/admin/post-stats']);
  assert.deepEqual(mEngage.log, [], 'the first website\'s readers\' Worker is never asked');
  // the fake's own answer (what the dev server shows) is a valid one
  wEngage.setPostStats(null);
  const own = await call(env, 'GET', `${W}/audience/reactions`, { token: admin });
  assert.equal(own.status, 200, JSON.stringify(own.json));
  assert.ok(own.json.posts.length >= 1);
  assert.deepEqual(Object.keys(own.json.posts[0]), ['slug', 'title', 'url', 'comments', 'like', 'amazed', 'sad', 'angry']);
});

test('reactions: an answer that is not the agreed one is refused whole', async () => {
  const { env, wEngage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const totals = { comments: 1, like: 1, amazed: 0, sad: 0, angry: 0 };
  const row = { slug: 'lion', comments: 1, like: 1, amazed: 0, sad: 0, angry: 0 };
  const bad = [
    'text',
    [],
    {},
    { totals, posts: 'x' },
    { totals: null, posts: [] },
    { totals: { ...totals, like: -1 }, posts: [] },
    { totals: { ...totals, sad: 1.5 }, posts: [] },
    { totals: { ...totals, angry: '3' }, posts: [] },
    { totals: { comments: 1, like: 1, amazed: 0, sad: 0 }, posts: [] },
    { totals, posts: [{ ...row, slug: 'Not A Slug' }] },
    { totals, posts: [{ ...row, slug: '../x' }] },
    { totals, posts: [{ ...row, like: Number.MAX_SAFE_INTEGER + 2 }] },
    { totals, posts: [{ ...row, comments: null }] },
    { totals, posts: [null] },
    { totals, posts: Array.from({ length: 201 }, (_, i) => ({ ...row, slug: `post-${i}` })) },
  ];
  for (const b of bad) {
    wEngage.setPostStats(b);
    const r = await call(env, 'GET', `${W}/audience/reactions`, { token: owner });
    assert.equal(r.status, 502, JSON.stringify(b).slice(0, 80));
    assert.deepEqual(r.json, { error: 'bad_upstream' });
  }
  wEngage.setPostStats({ totals, posts: Array.from({ length: 200 }, (_, i) => ({ ...row, slug: `post-${i}` })) });
  assert.equal((await call(env, 'GET', `${W}/audience/reactions`, { token: owner })).json.posts.length, 200);
});

test('reactions: a website without a readers\' Worker of its own says so, and never asks the first website\'s', async () => {
  const bare = { ...WILDLIFE };
  delete bare.engageOrigin;
  const cases = [
    [{}, bare],
    [{ SITE_WILDLIFE_ENGAGE_TOKEN: '' }, WILDLIFE],
    [{ SITE_WILDLIFE_ENGAGE_TOKEN: undefined, SITE_WILDLIFE_ENGAGE: undefined }, bare],
  ];
  for (const [over, wild] of cases) {
    const { env, mEngage, wEngage } = setup({ ...over, SITES: JSON.stringify([wild]) });
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    const r = await call(env, 'GET', `${W}/audience/reactions`, { token: owner });
    const comments = await call(env, 'GET', `${W}/comments`, { token: owner });
    assert.equal(r.status, 503);
    assert.deepEqual(r.json, comments.json, 'the same answer as the comments of a website that is not connected');
    assert.equal(r.json.error, 'comments_off');
    assert.deepEqual([mEngage.log, wEngage.log], [[], []]);
  }
  // a wrong token at the readers' Worker, or one that does not answer: 502, and the session is untouched
  const { env, mEngage } = setup({ SITE_WILDLIFE_ENGAGE_TOKEN: 'another-token-0123456789' });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const r = await call(env, 'GET', `${W}/audience/reactions`, { token: owner });
  assert.equal(r.status, 502);
  assert.equal(r.json.error, 'bad_upstream');
  assert.ok(!JSON.stringify(r.json).includes('another-token'));
  env.SITE_WILDLIFE_ENGAGE = { fetch: () => Promise.reject(new Error('down')) };
  const down = await call(env, 'GET', `${W}/audience/reactions`, { token: owner });
  assert.equal(down.status, 502);
  assert.equal(down.json.error, 'comments_unavailable');
  assert.deepEqual(mEngage.log, []);
  assert.equal((await call(env, 'GET', '/v1/me', { token: owner })).status, 200);
});

// ---------- the Red List check ----------

const ASSESSMENTS = {
  taxon: { sis_id: 15951, scientific_name: 'Panthera leo', genus_name: 'Panthera', species_name: 'leo' },
  assessments: [
    { year_published: '2016', latest: false, url: 'https://www.iucnredlist.org/species/15951/115130419', red_list_category_code: 'VU', scopes: [{ code: '1' }] },
    { year_published: '2023', latest: true, url: 'https://www.iucnredlist.org/species/15951/231696234', red_list_category_code: 'VU', scopes: [{ code: '1' }] },
    { year_published: '2024', latest: true, url: 'https://www.iucnredlist.org/species/15951/999', red_list_category_code: 'CR', scopes: [{ code: '2' }] }, // a regional one
  ],
};
function redList(answer = () => new Response(JSON.stringify(ASSESSMENTS), { status: 200, headers: { 'content-type': 'application/json' } })) {
  const asked = [];
  return { asked, fetch: async (url, init = {}) => { asked.push({ url: String(url), auth: init.headers?.Authorization, signal: init.signal }); return answer(String(url)); } };
}
const verify = (env, token, scientific) => call(env, 'POST', `${W}/iucn/verify`, { token, body: { scientific } });

test('Red List: a name that is not a binomial is refused; without the key the check says it is not set up', async () => {
  const list = redList();
  const { env } = setup({ IUCN: list });
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  for (const s of ['', 'lion', 'panthera leo', 'Panthera Leo', 'Panthera', 'Panthera leo persica asiatica', 'Panthera l', 'P leo', 'Panthera leo<script>', 'Panthera  leo2', 7, null, 'Panthera leo&x=1']) {
    const r = await verify(env, pub, s);
    assert.equal(r.status, 422, String(s));
    assert.deepEqual(r.json, { error: 'invalid', fields: { scientific: 'Write the scientific name as Genus species.' } });
  }
  assert.equal((await call(env, 'POST', `${W}/iucn/verify`, { token: pub, body: {} })).status, 422);
  const off = await verify(env, pub, 'Panthera leo');
  assert.equal(off.status, 503);
  assert.deepEqual(off.json, { error: 'not_set_up' });
  assert.deepEqual(list.asked, [], 'nothing is asked without the key');
  assert.equal((await call(env, 'POST', `${W}/iucn/verify`, { body: { scientific: 'Panthera leo' } })).status, 401);
});

test('Red List: the latest global assessment of the species; the key travels in the header and nowhere else', async () => {
  const list = redList();
  const { env } = setup({ IUCN: list, IUCN_API_TOKEN: IUCN_TOKEN });
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const r = await verify(env, pub, '  Panthera   leo ');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { status: 'VU', year: 2023, url: 'https://www.iucnredlist.org/species/15951/231696234', scientific: 'Panthera leo' });
  assert.equal(list.asked.length, 1);
  assert.equal(list.asked[0].url, 'https://api.iucnredlist.org/api/v4/taxa/scientific_name?genus_name=Panthera&species_name=leo');
  assert.equal(list.asked[0].auth, `Bearer ${IUCN_TOKEN}`);
  assert.ok(list.asked[0].signal instanceof AbortSignal, 'the request can be cut off');
  assert.ok(!JSON.stringify(r.json).includes(IUCN_TOKEN));
  await verify(env, pub, 'Panthera leo persica');
  assert.equal(list.asked[1].url, 'https://api.iucnredlist.org/api/v4/taxa/scientific_name?genus_name=Panthera&species_name=leo&infra_name=persica');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE detail_json LIKE '%iucn-token%' OR target LIKE '%iucn-token%'").first()).n, 0);
});

test('Red List: not found, and everything unexpected', async () => {
  const answers = [];
  const list = redList(() => answers.shift()());
  const { env } = setup({ IUCN: list, IUCN_API_TOKEN: IUCN_TOKEN });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const reply = (status, body) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const ask = async (a) => { answers.push(a); return verify(env, owner, 'Panthera leo'); };

  const none = await ask(reply(404, { error: 'Not found' }));
  assert.equal(none.status, 404);
  assert.deepEqual(none.json, { error: 'not_found' });

  const unexpected = [
    reply(401, { error: `Token ${IUCN_TOKEN} is not valid` }),
    reply(500, 'Internal error'),
    reply(200, '<html>not json</html>'),
    reply(200, []),
    reply(200, { taxon: null, assessments: [] }),
    reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: 'x' }),
    reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: [{ year_published: '2023', latest: true, red_list_category_code: 'ZZ' }] }),
    reply(302, ''),
    () => { throw new Error(`network down ${IUCN_TOKEN}`); },
  ];
  for (const a of unexpected) {
    const r = await ask(a);
    assert.equal(r.status, 502);
    assert.deepEqual(r.json, { error: 'bad_upstream' });
  }
  // a species the Red List knows but has not assessed
  const ne = await ask(reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: [] }));
  assert.deepEqual(ne.json, { status: 'NE', year: null, url: null, scientific: 'Panthera leo' });
  // an address that is not the Red List's own is not passed on; a year that is not one is left out
  const odd = await ask(reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: [{ year_published: 'soon', latest: true, red_list_category_code: 'EN', url: 'https://evil.example/species/1' }] }));
  assert.deepEqual(odd.json, { status: 'EN', year: null, url: null, scientific: 'Panthera leo' });
});

test('Red List: which assessment counts', () => {
  const a = (year, latest, code, scope = '1') => ({ year_published: String(year), latest, red_list_category_code: code, scopes: [{ code: scope }] });
  assert.equal(pickAssessment([a(2008, false, 'EN'), a(2020, true, 'VU')]).red_list_category_code, 'VU');
  assert.equal(pickAssessment([a(2022, true, 'CR', '2'), a(2020, true, 'VU', '1')]).red_list_category_code, 'VU', 'the global one before a regional one');
  assert.equal(pickAssessment([a(2008, false, 'EN'), a(2015, false, 'NT'), a(1996, false, 'LC')]).red_list_category_code, 'NT', 'without a latest one, the newest');
  assert.equal(pickAssessment([]), null);
  assert.equal(pickAssessment([null, 'x']), null);
});

// ---------- the development server's made-up website ----------

test('the dev server\'s made-up Wildlife repository works with every one of these routes', async () => {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetWildlifeCache();
  resetMediaCache();
  const first = new FakeGitHub({ files: new Map([['content/categories.json', '[]'], ['site.config.json', '{"authors":[]}'], ['data/search.json', '[]']]) });
  const hub = wildlifeHub(first, [WILDLIFE], first);
  const engage = createFakeEngage(['dev-lion', 'dev-barn-owl'], { token: WE_TOKEN });
  const env = makeEnv({
    GITHUB: hub, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, SITES: JSON.stringify([WILDLIFE]),
    SITE_WILDLIFE_ENGAGE: engage, SITE_WILDLIFE_ENGAGE_TOKEN: WE_TOKEN, IUCN: redListFake(), IUCN_API_TOKEN: 'dev-iucn-token-not-real',
  });
  const fake = hub.fakes.get('wildlife').fake;
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const got = await call(env, 'GET', `${W}/site/settings`, { token: owner });
  assert.equal(got.status, 200, JSON.stringify(got.json));
  assert.equal(got.json.groups.slides.values.slides.length, 3);
  assert.equal(got.json.groups.social.values.social.length, 5);
  assert.deepEqual(got.json.options.videos.map((v) => `${v.provider}/${v.section}`), ['tiktok/shorts', 'youtube/documentaries', 'youtube/documentaries']);
  assert.deepEqual(got.json.groups.videos.values.videos.map((v) => v.featured), [false, false, true]);
  assert.deepEqual(got.json.options.posts.map((p) => p.title), ['Dev Baobab (Adansonia digitata)', 'Dev Barn Owl (Tyto alba)', 'Dev Lion (Panthera leo)']);
  // every form, sent back as it was opened, is within the rules and changes nothing
  for (const g of WILDLIFE_GROUP_NAMES) {
    if (g === 'ads') await stepUpNow(env); // the one group that asks for a fresh authenticator OTP
    const r = await save(env, owner, g, () => {});
    assert.deepEqual(r.json, { state: 'unchanged', group: g }, g);
  }
  // each file is in the style a save can write
  const before = { videos: fake.files.get('content/videos.json'), categories: fake.files.get('content/categories.json') };
  assert.equal((await save(env, owner, 'videos', (v) => { v.videos[0].title = 'Dev Hyena'; })).json.state, 'published');
  assert.equal(fake.files.get('content/videos.json'), before.videos.replace('Dev Hyena of the Plains', 'Dev Hyena'));
  assert.equal((await save(env, owner, 'categories', (v) => { v.categories[3].labels.push({ name: 'Field Notes' }); })).json.state, 'published');
  assert.equal(fake.files.get('content/categories.json'), before.categories.replace('"labels": [],', '"labels": [\n      {\n        "name": "Field Notes",\n        "slug": "field-notes"\n      }\n    ],'));
  assert.equal((await save(env, owner, 'home', (v) => { v.popularPosts = ['dev-barn-owl']; })).json.state, 'published');

  assert.deepEqual((await call(env, 'GET', `${W}/media`, { token: owner })).json.items.map((i) => i.name), ['dev-baobab-1.webp', 'dev-barn-owl-1.webp', 'dev-lion-1.webp']);
  const reactions = await call(env, 'GET', `${W}/audience/reactions`, { token: owner });
  assert.equal(reactions.status, 200);
  assert.equal(reactions.json.posts[0].title, 'Dev Lion (Panthera leo)');
  assert.ok(reactions.json.totals.like > 0);
  const lion = await call(env, 'POST', `${W}/iucn/verify`, { token: owner, body: { scientific: 'Panthera leo' } });
  assert.deepEqual(lion.json, { status: 'VU', year: 2023, url: 'https://www.iucnredlist.org/species/15951/231696234', scientific: 'Panthera leo' });
  assert.equal((await call(env, 'POST', `${W}/iucn/verify`, { token: owner, body: { scientific: 'Nothing here' } })).status, 404);
});
