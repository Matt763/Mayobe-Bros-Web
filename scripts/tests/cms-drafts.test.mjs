// CMS Worker: the posts list, drafts with optimistic saves and versions, and draft pictures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8, vp8l, vp8x, padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { webpInfo } from '../../cms-worker/src/webp.js';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const CATEGORIES = [
  { name: 'Education', slug: 'educational', labels: [{ name: 'Study Tips', slug: 'study-tips' }, { name: 'Results', slug: 'results' }] },
  { name: 'Business Ideas', slug: 'business-ideas', labels: [] },
];
const FIRST_MD = `---
title: First post about Kiswahili
date: 2026-04-13
author: Mclean Mbaga
category: educational
label: study-tips
excerpt: An excerpt.
image: assets/posts/first-post.webp
imageAlt: A desk
tags: [study tips, revision]
featured: true
---

Body of the first post.
`;
const RESULTS_MD = `---
title: NECTA CSEE RESULTS 2025 | MAYOBE BROS
date: 2026-11-09
author: Mclean Mbaga
category: educational
label: results
app: results
section: [csee]
excerpt: Form Four results.
image: assets/posts/necta-csee-results-2025.webp
imageAlt: Flag
tags: [necta, csee]
---
`;
const EXISTING = vp8l(800, 600);
const SEARCH = [
  { s: 'first-post', t: 'First post about Kiswahili', u: '/post/educational/study-tips/first-post/', e: 'An excerpt.', c: 'Education', l: 'Study Tips', d: '2026-04-13' },
  { s: 'necta-csee-results-2025', t: 'NECTA CSEE RESULTS 2025 | MAYOBE BROS', u: '/post/educational/results/necta-csee-results-2025/', e: 'Form Four results.', c: 'Education', l: 'Results', d: '2026-11-09' },
];

function setup(extra = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }] })],
    ['data/search.json', JSON.stringify(SEARCH)],
    ['data/tags.json', JSON.stringify([['study tips', 'study-tips', 4], ['necta', 'necta', 2]])],
    ['content/posts/first-post.md', FIRST_MD],
    ['content/posts/necta-csee-results-2025.md', RESULTS_MD],
    ['assets/posts/existing.webp', EXISTING],
    ...Object.entries(extra),
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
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

const NEW_DATA = { title: 'Habari za leo', category: 'educational', tags: ['students'] };

async function newDraft(env, who, extra = {}) {
  const r = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug: 'habari-za-leo', data: NEW_DATA, body: 'Hello.\n', ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

// A raw (bytes) request to the Worker, for pictures.
async function raw(env, method, path, { token, bytes, type = 'image/webp', headers = {} } = {}) {
  const h = { 'CF-Connecting-IP': '203.0.113.7', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (bytes) h['Content-Type'] = type;
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers: h, body: bytes }), env, { waitUntil() {} });
  const buf = new Uint8Array(await res.arrayBuffer());
  let json = null;
  if ((res.headers.get('content-type') || '').startsWith('application/json') && buf.length) json = JSON.parse(new TextDecoder().decode(buf));
  return { status: res.status, json, bytes: buf, headers: res.headers };
}

const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);

test('cms webp: webpInfo reads VP8, VP8L and VP8X sizes, null for anything else', () => {
  assert.deepEqual(webpInfo(vp8(1400, 788)), { width: 1400, height: 788 });
  assert.deepEqual(webpInfo(vp8l(800, 600)), { width: 800, height: 600 });
  assert.deepEqual(webpInfo(vp8x(1500, 900)), { width: 1500, height: 900 });
  assert.equal(webpInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new Array(30).fill(0)])), null);
});

test('cms site: GET /v1/site gives the head, categories, authors, tags and the cover names in assets/posts', async () => {
  const { env, fake } = setup();
  const { pub } = await team(env);
  const r = await call(env, 'GET', '/v1/site', { token: pub.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.headOid, fake.head);
  assert.deepEqual(r.json.categories, CATEGORIES);
  assert.deepEqual(r.json.authors.map((a) => a.slug), ['mclean-mbaga']);
  assert.deepEqual(r.json.tags, ['study tips', 'necta']);
  // the editor's checks need to know which pictures exist (checkPost's exists), sorted, names only
  assert.deepEqual(r.json.assetNames, ['existing.webp']);
});

test('cms posts: list shows live posts with readOnly for app posts, without fetching every post file', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const before = fake.requests.length;
  const r = await call(env, 'GET', '/v1/posts', { token: owner.token });
  assert.equal(r.status, 200);
  // 3 + the deployed data/post-index.json for the aliases (cached 5 minutes like search.json; Plan 1b Task 8 fix 1)
  assert.ok(fake.requests.length - before <= 4, 'at most 4 subrequests');
  assert.ok(!fake.requests.slice(before).some((q) => q.op === 'File'), 'no post file is fetched');
  const bySlug = Object.fromEntries(r.json.map((p) => [p.slug, p]));
  // blob: the post file's blob id, from the tree the list already reads (the quality report keys its cache on it)
  const one = await call(env, 'GET', '/v1/posts/first-post', { token: owner.token });
  assert.match(bySlug['first-post'].blob, /^[0-9a-f]{40}$/);
  assert.deepEqual(bySlug['first-post'], {
    slug: 'first-post', title: 'First post about Kiswahili', url: 'https://mayobebros.com/post/educational/study-tips/first-post/',
    status: 'live', category: 'educational', label: 'study-tips', date: '2026-04-13', author: null, readOnly: false, blob: one.json.live.oid,
  });
  assert.equal(bySlug['necta-csee-results-2025'].readOnly, true);
});

test('cms posts: live rows carry the aliases of the deployed post index when its blob matches; never fails the list', async () => {
  const oid = createHash('sha1').update(`blob ${Buffer.byteLength(FIRST_MD)}\0`).update(FIRST_MD).digest('hex');
  const index = { 'first-post': { b: oid, a: ['old-first', 'older-first'] }, 'necta-csee-results-2025': { b: 'f'.repeat(40), a: ['stale-alias'] } };
  const { env } = setup({ 'data/post-index.json': JSON.stringify(index) });
  const { owner } = await team(env);
  const r = await call(env, 'GET', '/v1/posts', { token: owner.token });
  assert.equal(r.status, 200);
  const bySlug = Object.fromEntries(r.json.map((p) => [p.slug, p]));
  assert.deepEqual(bySlug['first-post'].aliases, ['old-first', 'older-first']);
  // a post file changed since the deploy: its old aliases are not trusted (no extra read for them)
  assert.equal(bySlug['necta-csee-results-2025'].aliases, undefined);
  // an index that is not JSON: the list still answers, without aliases
  const bad = setup({ 'data/post-index.json': 'not json' });
  const t2 = await team(bad.env);
  const r2 = await call(bad.env, 'GET', '/v1/posts', { token: t2.owner.token });
  assert.equal(r2.status, 200);
  assert.ok(r2.json.every((p) => p.aliases === undefined));
});

test('cms posts: a publisher sees live posts and only their own drafts; owner and admin see every draft', async () => {
  const { env } = setup();
  const { owner, admin, pub, pub2 } = await team(env);
  const own = await newDraft(env, pub);
  const live = (await call(env, 'POST', '/v1/drafts', { token: pub2.token, body: { fromLive: 'first-post' } })).json;
  // the copy counts as a draft once it is saved (an unsaved copy is ignored, see the empty-copy tests at the end)
  live.rev = (await call(env, 'PUT', `/v1/drafts/${live.id}`, { token: owner.token, body: { data: live.data, body: `${live.body}\nEdited.\n`, rev: 1 } })).json.rev;
  live.updatedAt = (await call(env, 'GET', `/v1/drafts/${live.id}`, { token: owner.token })).json.updatedAt;
  const list = async (who) => (await call(env, 'GET', '/v1/posts', { token: who.token })).json;

  const forPub = await list(pub);
  assert.deepEqual(forPub.filter((p) => p.status !== 'live').map((p) => [p.slug, p.status, p.draftId]), [['habari-za-leo', 'draft', own.id]]);
  assert.equal(forPub.find((p) => p.slug === 'first-post').status, 'live');
  assert.equal(forPub.find((p) => p.slug === 'first-post').draftId, undefined);

  const forPub2 = await list(pub2);
  assert.deepEqual(forPub2.find((p) => p.slug === 'first-post').draftId, live.id);
  // a draft's rev travels with its row (the quality report keys a draft by id + rev)
  assert.equal(forPub2.find((p) => p.slug === 'first-post').rev, 2);
  assert.equal(forPub.find((p) => p.slug === 'habari-za-leo').rev, 1);
  assert.equal(forPub2.find((p) => p.slug === 'first-post').status, 'live+draft');
  assert.equal(forPub2.some((p) => p.slug === 'habari-za-leo'), false);

  for (const who of [owner, admin]) {
    const all = await list(who);
    assert.equal(all.find((p) => p.slug === 'first-post').status, 'live+draft');
    const d = all.find((p) => p.slug === 'habari-za-leo');
    assert.deepEqual(d, { slug: 'habari-za-leo', title: 'Habari za leo', url: null, status: 'draft', category: 'educational', label: null, date: null, author: 'Peter Pub', draftId: own.id, updatedAt: own.updatedAt, rev: 1, readOnly: false });
    // a live post with an open draft says when that draft was last saved (the app's newest-first order)
    assert.equal(all.find((p) => p.slug === 'first-post').updatedAt, live.updatedAt);
  }
  assert.equal(forPub.find((p) => p.slug === 'first-post').updatedAt, undefined);
});

test('cms posts: GET /v1/posts/:slug gives the live data, body and blob oid; app posts are read-only', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const r = await call(env, 'GET', '/v1/posts/first-post', { token: pub.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.live.data.title, 'First post about Kiswahili');
  assert.deepEqual(r.json.live.data.tags, ['study tips', 'revision']);
  assert.equal(r.json.live.data.featured, true);
  assert.equal(r.json.live.body, '\nBody of the first post.\n');
  assert.equal(r.json.live.oid, createHash('sha1').update(`blob ${Buffer.byteLength(FIRST_MD)}\0`).update(FIRST_MD).digest('hex'));
  assert.equal(r.json.draft, null);
  assert.equal(r.json.readOnly, false);

  const app = await call(env, 'GET', '/v1/posts/necta-csee-results-2025', { token: pub.token });
  assert.equal(app.json.readOnly, true);
  const refused = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'necta-csee-results-2025' } });
  assert.deepEqual([refused.status, refused.json], [403, { error: 'read_only' }]);

  assert.equal((await call(env, 'GET', '/v1/posts/no-such-post', { token: pub.token })).status, 404);
  assert.equal((await call(env, 'GET', '/v1/posts/Bad_Slug', { token: pub.token })).status, 404);
  assert.equal((await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'no-such-post' } })).status, 404);
});

test('cms drafts: fromLive copies the live post; one open draft per live post (id only for those who may see it)', async () => {
  const { env } = setup();
  const { owner, pub, pub2 } = await team(env);
  const live = (await call(env, 'GET', '/v1/posts/first-post', { token: pub.token })).json.live;
  const r = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'first-post' } });
  assert.equal(r.status, 201);
  const d = r.json;
  assert.match(d.id, /^[A-Za-z0-9_-]{16,64}$/);
  assert.deepEqual([d.slug, d.liveSlug, d.baseBlob, d.rev, d.authorId, d.body], ['first-post', 'first-post', live.oid, 1, pub.id, live.body]);
  assert.deepEqual(d.data, live.data);
  assert.deepEqual(d.media, []);
  assert.equal(typeof d.updatedAt, 'number');
  // an unsaved copy is not a draft yet; after its first save it holds the post
  assert.equal((await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data: d.data, body: `${d.body}\nEdited.\n`, rev: 1 } })).status, 200);

  const again = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } });
  assert.deepEqual([again.status, again.json], [409, { error: 'draft_exists', draftId: d.id }]);
  const hidden = await call(env, 'POST', '/v1/drafts', { token: pub2.token, body: { fromLive: 'first-post' } });
  assert.deepEqual([hidden.status, hidden.json], [409, { error: 'draft_exists' }]);
  const mine = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'first-post' } });
  assert.deepEqual(mine.json, { error: 'draft_exists', draftId: d.id });

  const view = await call(env, 'GET', '/v1/posts/first-post', { token: pub.token });
  assert.equal(view.json.draft.id, d.id);
  assert.equal((await call(env, 'GET', '/v1/posts/first-post', { token: pub2.token })).json.draft, null);

  assert.equal((await audits(env, 'draft.create')).length, 1);
});

test('cms drafts: a new post sent again with the same clientKey (its answer was lost) gives the same draft, never a second one', async () => {
  const { env } = setup();
  const { pub, pub2 } = await team(env);
  const make = (who, clientKey) => call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug: '', data: {}, body: '', clientKey } });
  const key = 'k'.repeat(20) + 'AbC_-9';
  const first = await make(pub, key);
  assert.equal(first.status, 201);
  // the first save went through before the answer was lost: the retry gets the draft as it is now
  assert.equal((await call(env, 'PUT', `/v1/drafts/${first.json.id}`, { token: pub.token, body: { data: { title: 'Habari' }, body: 'Hi.\n', rev: 1 } })).status, 200);
  const again = await make(pub, key);
  assert.equal(again.status, 200);
  assert.equal(again.json.id, first.json.id);
  assert.equal(again.json.rev, 2);
  // another person's same key is their own draft; a key is never needed
  const other = await make(pub2, key);
  assert.equal(other.status, 201);
  assert.notEqual(other.json.id, first.json.id);
  assert.equal((await make(pub, undefined)).status, 201);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts WHERE author_id = ?').bind(pub.id).first();
  assert.equal(n.n, 2);
  // a malformed key is refused
  for (const bad of ['short', 'x'.repeat(65), 'has space in it here!', 12345678901234567890]) {
    assert.equal((await make(pub, bad)).status, 422, String(bad));
  }
});

test('cms drafts: two saves with the same rev, the second is 409 newer_version (Review Focus 1)', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub);
  const a = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: { ...NEW_DATA, title: 'Computer A' }, body: 'A', rev: 1 } });
  assert.deepEqual([a.status, a.json], [200, { rev: 2 }]);
  const b = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: { ...NEW_DATA, title: 'Computer B' }, body: 'B', rev: 1 } });
  assert.deepEqual([b.status, b.json], [409, { error: 'newer_version', rev: 2 }]);
  const now = (await call(env, 'GET', `/v1/drafts/${d.id}`, { token: pub.token })).json;
  assert.deepEqual([now.rev, now.data.title, now.body], [2, 'Computer A', 'A']);
  const versions = (await call(env, 'GET', `/v1/drafts/${d.id}/versions`, { token: pub.token })).json;
  assert.deepEqual(versions.map((v) => v.n), [2, 1]);
  assert.equal((await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: NEW_DATA, body: '', rev: '2' } })).status, 400);
});

test('cms drafts: the last 50 versions are kept, version 51 drops version 1; restore makes a new save', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub, { body: 'first body' });
  for (let rev = 1; rev <= 50; rev++) {
    const r = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: NEW_DATA, body: `save ${rev}`, rev } });
    assert.equal(r.status, 200);
  }
  let versions = (await call(env, 'GET', `/v1/drafts/${d.id}/versions`, { token: pub.token })).json;
  assert.equal(versions.length, 50);
  assert.equal(versions[0].n, 51);
  assert.equal(versions.at(-1).n, 2);
  assert.ok(versions.every((v) => typeof v.savedAt === 'number' && v.savedBy === pub.id && v.title === 'Habari za leo'));
  assert.equal((await call(env, 'POST', `/v1/drafts/${d.id}/restore/1`, { token: pub.token })).status, 404);

  const r = await call(env, 'POST', `/v1/drafts/${d.id}/restore/5`, { token: pub.token });
  assert.deepEqual([r.status, r.json], [200, { rev: 52 }]);
  const now = (await call(env, 'GET', `/v1/drafts/${d.id}`, { token: pub.token })).json;
  assert.deepEqual([now.rev, now.body], [52, 'save 4']);
  versions = (await call(env, 'GET', `/v1/drafts/${d.id}/versions`, { token: pub.token })).json;
  assert.deepEqual([versions.length, versions[0].n, versions.at(-1).n], [50, 52, 3]);
  assert.equal((await audits(env, 'draft.restore')).length, 1);
  assert.equal((await audits(env, 'draft.save')).length, 0); // saves are not audited one by one
});

test('cms drafts: a publisher cannot see or touch another publisher\'s draft (404); owner and admin can', async () => {
  const { env } = setup();
  const { owner, admin, pub, pub2 } = await team(env);
  const d = await newDraft(env, pub);
  await raw(env, 'PUT', `/v1/drafts/${d.id}/media/cover.webp`, { token: pub.token, bytes: vp8(1400, 788) });
  const attempts = [
    ['GET', `/v1/drafts/${d.id}`],
    ['PUT', `/v1/drafts/${d.id}`, { data: NEW_DATA, body: 'x', rev: 1 }],
    ['GET', `/v1/drafts/${d.id}/versions`],
    ['POST', `/v1/drafts/${d.id}/restore/1`],
    ['GET', `/v1/drafts/${d.id}/media/cover.webp`],
    ['DELETE', `/v1/drafts/${d.id}/media/cover.webp`],
  ];
  for (const [method, path, body] of attempts) {
    const r = await call(env, method, path, { token: pub2.token, body });
    assert.deepEqual([r.status, r.json], [404, { error: 'not_found' }], `${method} ${path}`);
  }
  const put = await raw(env, 'PUT', `/v1/drafts/${d.id}/media/other.webp`, { token: pub2.token, bytes: vp8(100, 100) });
  assert.equal(put.status, 404);
  assert.equal((await call(env, 'GET', '/v1/drafts/nonexistent0000000000', { token: pub2.token })).status, 404);
  for (const who of [owner, admin]) {
    const r = await call(env, 'GET', `/v1/drafts/${d.id}`, { token: who.token });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.media, [{ name: 'cover.webp', bytes: vp8(1400, 788).length }]);
  }
  const saved = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: admin.token, body: { data: NEW_DATA, body: 'by admin', rev: 1 } });
  assert.deepEqual(saved.json, { rev: 2 });
});

test('cms drafts: Swahili, emoji and 200-character titles save and read back unchanged (Review Focus 4)', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const title = `Mwongozo wa wanafunzi 📚🇹🇿 — “ŋ” ${'ü'.repeat(200 - 37)}`;
  assert.equal([...title].length >= 190, true);
  const long = 'A'.repeat(200);
  const body = 'Habari! Karibu 👋🏾 kwenye mwongozo.\n\n## Maswali\n\nNi nini? “Ndiyo”.\n';
  const d = await newDraft(env, pub, { data: { title, excerpt: long, tags: ['elimu', 'mtihani 📚'] }, body });
  const r = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: { title: long, metaTitle: title, tags: ['elimu'] }, body, rev: 1 } });
  assert.equal(r.status, 200);
  const back = (await call(env, 'GET', `/v1/drafts/${d.id}`, { token: pub.token })).json;
  assert.equal(back.data.title, long);
  assert.equal(back.data.metaTitle, title);
  assert.equal(back.body, body);
  const v1 = (await call(env, 'GET', `/v1/drafts/${d.id}/versions`, { token: pub.token })).json.find((v) => v.n === 1);
  assert.equal(v1.title, title);
});

test('cms drafts: bad keys and value types are 400, oversize body or data is 413, a bad slug is a field error', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub);
  const put = (body) => call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body });
  for (const key of ['__proto__', 'constructor', 'prototype', 'heading', 'unknown']) {
    const r = await put(`{"data":{"${key}":"x"},"body":"","rev":1}`);
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_data' }], key);
  }
  for (const data of [{ title: 5 }, { title: ['a'] }, { tags: 'a' }, { tags: [1] }, { title: { a: 1 } }, ['x'], 'x']) {
    assert.equal((await put({ data, body: '', rev: 1 })).status, 400, JSON.stringify(data));
  }
  assert.equal((await put({ data: { title: 'line one\nline two' }, body: '', rev: 1 })).status, 422);
  assert.equal((await put({ data: { title: 'ok' }, body: 'x'.repeat(200 * 1024 + 1), rev: 1 })).status, 413);
  assert.equal((await put({ data: { excerpt: 'x'.repeat(16 * 1024) }, body: '', rev: 1 })).status, 413);
  assert.equal((await put({ data: { title: 'ok' }, body: 'x'.repeat(200 * 1024), rev: 1 })).status, 200);
  const bad = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'Bad Slug!' } });
  assert.equal(bad.status, 422);
  assert.ok(bad.json.fields.slug);
  const lone = await put('{"data":{"title":"\\ud800"},"body":"","rev":2}');
  assert.equal(lone.status, 400);
});

test('cms media: checks the name, type, size and width, and refuses a different picture with an existing name', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub);
  const put = (name, bytes, type) => raw(env, 'PUT', `/v1/drafts/${d.id}/media/${encodeURIComponent(name)}`, { token: pub.token, bytes, type });

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new Array(100).fill(1)]);
  assert.deepEqual([(await put('photo.webp', png)).status, (await put('photo.webp', png)).json], [415, { error: 'unsupported_type' }]);
  assert.equal((await put('photo.webp', vp8(800, 600), 'image/png')).status, 415);
  const wide = await put('wide.webp', vp8(1500, 900));
  assert.deepEqual([wide.status, wide.json], [422, { error: 'too_wide' }]);
  assert.equal((await put('tall.webp', vp8x(900, 1500))).json.error, 'too_wide');
  const big = await put('big.webp', padded(1000, 260 * 1024));
  assert.deepEqual([big.status, big.json], [413, { error: 'too_large' }]);
  for (const name of ['Bad Name.webp', 'photo.png', 'a--b.webp', `${'a'.repeat(76)}.webp`, '.webp']) {
    const r = await put(name, vp8(800, 600));
    assert.deepEqual([r.status, r.json], [422, { error: 'bad_name' }], name);
  }
  const clash = await put('existing.webp', vp8l(801, 600));
  assert.deepEqual([clash.status, clash.json], [409, { error: 'picture_exists' }]);
  const same = await put('existing.webp', EXISTING);
  assert.deepEqual([same.status, same.json], [200, { path: 'assets/posts/existing.webp' }]);

  const ok = await put('habari-cover.webp', vp8(1400, 788));
  assert.deepEqual([ok.status, ok.json], [200, { path: 'assets/posts/habari-cover.webp' }]);
  const got = await raw(env, 'GET', `/v1/drafts/${d.id}/media/habari-cover.webp`, { token: pub.token });
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/webp');
  assert.deepEqual(got.bytes, vp8(1400, 788));
  const draft = (await call(env, 'GET', `/v1/drafts/${d.id}`, { token: pub.token })).json;
  assert.deepEqual(draft.media, [{ name: 'existing.webp', bytes: EXISTING.length }, { name: 'habari-cover.webp', bytes: vp8(1400, 788).length }]);

  // another open draft may not take a name this draft already uses
  const other = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'other-post' } });
  const taken = await raw(env, 'PUT', `/v1/drafts/${other.json.id}/media/habari-cover.webp`, { token: pub.token, bytes: vp8(1400, 700) });
  assert.deepEqual([taken.status, taken.json], [409, { error: 'picture_exists' }]);

  const del = await raw(env, 'DELETE', `/v1/drafts/${d.id}/media/habari-cover.webp`, { token: pub.token });
  assert.equal(del.status, 204);
  assert.equal((await raw(env, 'GET', `/v1/drafts/${d.id}/media/habari-cover.webp`, { token: pub.token })).status, 404);
  assert.equal((await raw(env, 'DELETE', `/v1/drafts/${d.id}/media/habari-cover.webp`, { token: pub.token })).status, 404);
  assert.equal(await env.MEDIA.get(`drafts/${d.id}/habari-cover.webp`), null);

  const adds = await audits(env, 'media.add');
  assert.equal(adds.length, 2);
  assert.equal(adds[1].target, `draft:${d.id}`);
  assert.deepEqual(JSON.parse(adds[1].detail_json), { name: 'habari-cover.webp', bytes: vp8(1400, 788).length, width: 1400, height: 788 });
  assert.equal((await audits(env, 'media.delete')).length, 1);
});

test('cms media: the same picture under another name is refused as picture_in_use, naming the post or draft that has it', async () => {
  const OLD_MD = FIRST_MD.replace('title: First post about Kiswahili', 'title: Old post').replace('first-post.webp', 'existing.webp');
  const search = [...SEARCH, { s: 'old-post', t: 'Old post', u: '/post/educational/study-tips/old-post/', e: 'x' }];
  const { env } = setup({ 'content/posts/old-post.md': OLD_MD, 'data/search.json': JSON.stringify(search) });
  const { owner, pub, pub2 } = await team(env);
  const d = await newDraft(env, pub);
  const put = (id, name, bytes, token = pub.token) => raw(env, 'PUT', `/v1/drafts/${id}/media/${name}`, { token, bytes });

  // the bytes of a picture already in assets/posts, under a new name: the post that uses it is named
  const copy = await put(d.id, 'habari-za-leo.webp', EXISTING);
  assert.deepEqual([copy.status, copy.json], [409, { error: 'picture_in_use', slug: 'old-post', title: 'Old post', place: 'site' }]);
  // under its own name it stays allowed (a live post's own cover sent again)
  assert.equal((await put(d.id, 'existing.webp', EXISTING)).status, 200);

  // another open draft's picture, under another name: refused; the draft is named only to someone who may see it
  const pic = vp8(1400, 788);
  assert.equal((await put(d.id, 'habari-za-leo-2.webp', pic)).status, 200);
  const other = await call(env, 'POST', '/v1/drafts', { token: pub2.token, body: { slug: 'other-post', data: { title: 'Another one' } } });
  const again = await put(other.json.id, 'other-post.webp', pic, pub2.token);
  assert.deepEqual([again.status, again.json], [409, { error: 'picture_in_use', slug: null, title: null, place: 'draft' }]);
  const mine = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug: 'owner-post', data: { title: 'Owner one' } } });
  const seen = await put(mine.json.id, 'owner-post.webp', pic, owner.token);
  assert.deepEqual([seen.status, seen.json], [409, { error: 'picture_in_use', slug: 'habari-za-leo', title: 'Habari za leo', place: 'draft' }]);
  // the same draft may send the same picture again under the same name (replacing it)
  assert.equal((await put(d.id, 'habari-za-leo-2.webp', pic)).status, 200);
  // once the first draft lets it go, the other draft may use it
  assert.equal((await raw(env, 'DELETE', `/v1/drafts/${d.id}/media/habari-za-leo-2.webp`, { token: pub.token })).status, 204);
  assert.equal((await put(other.json.id, 'other-post.webp', pic, pub2.token)).status, 200);
  assert.equal(await env.MEDIA.get(`drafts/${d.id}/habari-za-leo.webp`), null);
});

test('cms media: draft pictures are found by their SHA-256 through an index (migration 0012)', async () => {
  const { env } = setup();
  const { results } = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'draft_media'").all();
  assert.ok(results.some((r) => /\(\s*sha256\s*\)/.test(r.sql ?? '')), JSON.stringify(results));
});

test('cms media: a copy of a site picture no post uses is refused without a post name', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub);
  const r = await raw(env, 'PUT', `/v1/drafts/${d.id}/media/habari-za-leo.webp`, { token: pub.token, bytes: EXISTING });
  assert.deepEqual([r.status, r.json], [409, { error: 'picture_in_use', slug: null, title: null, place: 'site' }]);
});

test('cms drafts: audit rows carry no body text', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub, { body: 'SECRET-BODY-TEXT' });
  await call(env, 'POST', `/v1/drafts/${d.id}/restore/1`, { token: pub.token });
  const { results } = await env.DB.prepare('SELECT * FROM audit').all();
  assert.ok(results.length >= 2);
  assert.ok(results.every((a) => !a.detail_json.includes('SECRET-BODY-TEXT')));
});

test('cms drafts: app is refused in draft data (nobody can make a results or papers post)', async () => {
  const { env } = setup();
  const { owner, pub } = await team(env);
  for (const who of [owner, pub]) {
    const r = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug: 'sneaky', data: { title: 'x', app: 'results' } } });
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_data' }]);
  }
  const d = await newDraft(env, pub);
  const r = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: { title: 'x', app: 'papers' }, body: '', rev: 1 } });
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_data' }]);
});

test('cms drafts: empty list items and non-boolean featured/draft/sample are field errors', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub);
  const put = (data) => call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data, body: '', rev: 1 } });
  let r = await put({ tags: ['', 'a'] });
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { tags: 'Tags cannot be empty.' } }]);
  r = await put({ aliases: ['  '] });
  assert.deepEqual([r.status, r.json.fields], [422, { aliases: 'Aliases cannot be empty.' }]);
  r = await put({ section: ['csee', ''] });
  assert.equal(r.json.fields.section, 'Section cannot be empty.');
  for (const key of ['featured', 'draft', 'sample']) {
    r = await put({ [key]: 'true' });
    assert.deepEqual([r.status, r.json.fields], [422, { [key]: 'Must be true or false.' }], key);
  }
  r = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'x-y', data: { tags: ['a', ''] } } });
  assert.equal(r.status, 422);
  r = await put({ featured: true, draft: false, tags: ['a'] }); // a publisher cannot feature a post (see cms-hardening.test.mjs)
  assert.deepEqual([r.status, r.json.fields], [422, { featured: 'Only an admin can feature a post.' }]);
  r = await put({ featured: false, draft: false, tags: ['a'] });
  assert.deepEqual([r.status, r.json], [200, { rev: 2 }]);
});

test('cms drafts: a slug used by a live post or another open draft is a field error; the own live slug is fine', async () => {
  const { env } = setup();
  const { owner, pub, pub2 } = await team(env);
  const used = { error: 'invalid', fields: { slug: 'That slug is already used.' } };
  let r = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'first-post', data: { title: 'Copy' } } });
  assert.deepEqual([r.status, r.json], [422, used]);
  const d = await newDraft(env, pub);
  r = await call(env, 'POST', '/v1/drafts', { token: pub2.token, body: { slug: 'habari-za-leo' } }); // another publisher's draft holds it
  assert.deepEqual([r.status, r.json], [422, used]);
  r = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: NEW_DATA, body: '', rev: 1, slug: 'first-post' } });
  assert.deepEqual([r.status, r.json], [422, used]);
  const other = (await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'other-post' } })).json;
  r = await call(env, 'PUT', `/v1/drafts/${other.id}`, { token: pub.token, body: { data: {}, body: '', rev: 1, slug: 'habari-za-leo' } });
  assert.deepEqual([r.status, r.json], [422, used]);
  r = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: NEW_DATA, body: '', rev: 1, slug: 'habari-mpya' } });
  assert.deepEqual([r.status, r.json], [200, { rev: 2 }]);

  const live = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  r = await call(env, 'PUT', `/v1/drafts/${live.id}`, { token: owner.token, body: { data: live.data, body: live.body, rev: 1, slug: 'first-post' } });
  assert.deepEqual([r.status, r.json], [200, { rev: 2 }]);

  // a draft whose slug matches a live post (live_slug NULL) never pairs with that post
  await env.DB.prepare("INSERT INTO drafts (id, slug, author_id, data_json, body, status, rev, updated_at) VALUES ('stray0000000000000000', 'necta-csee-results-2025', ?, '{}', '', 'draft', 1, 1)").bind(owner.id).run();
  const view = await call(env, 'GET', '/v1/posts/necta-csee-results-2025', { token: owner.token });
  assert.equal(view.json.draft, null);
});

test('cms drafts: CRLF and CR in the body are stored as LF', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  const d = await newDraft(env, pub, { body: 'one\r\ntwo\rthree\n' });
  assert.equal(d.body, 'one\ntwo\nthree\n');
  await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: pub.token, body: { data: NEW_DATA, body: 'a\r\n\r\nb', rev: 1 } });
  assert.equal((await call(env, 'GET', `/v1/drafts/${d.id}`, { token: pub.token })).json.body, 'a\n\nb');
});

test('cms posts: when the site cannot be read the answer is 503 catalog_unavailable', async () => {
  const { env, fake } = setup();
  const { pub } = await team(env);
  fake.failNext = 'Something went wrong.';
  const r = await call(env, 'GET', '/v1/posts', { token: pub.token });
  assert.deepEqual([r.status, r.json], [503, { error: 'catalog_unavailable' }]);
  fake.failNext = 'Something went wrong.';
  const f = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'first-post' } });
  assert.deepEqual([f.status, f.json], [503, { error: 'catalog_unavailable' }]);
});

// ---- opening a live post must not make it "changed" (2026-12-16, owner's bug report) ----
// The app used to create a draft of a live post the moment it was opened, so a post nobody edited showed as "live + draft"
// and kept other people out ("Someone else is editing this post"). The app now makes the draft at the first change; a draft
// that was made and never saved again (rev 1, no pictures) is an empty copy: the list and the post view ignore it and the
// next draft of that post replaces it. Once saved (rev 2 or more) it is a real draft as before.
test('cms drafts: an empty copy of a live post (rev 1) is not "live+draft" in the list and not the post\'s draft', async () => {
  const { env } = setup();
  const { owner, pub } = await team(env);
  const ghost = (await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'first-post' } })).json;
  assert.equal(ghost.rev, 1);
  for (const who of [owner, pub]) {
    const row = (await call(env, 'GET', '/v1/posts', { token: who.token })).json.find((p) => p.slug === 'first-post');
    assert.deepEqual([row.status, row.draftId, row.rev, row.updatedAt], ['live', undefined, undefined, undefined]);
    assert.equal((await call(env, 'GET', '/v1/posts/first-post', { token: who.token })).json.draft, null);
  }
  // after the first real save it is a draft again
  const saved = await call(env, 'PUT', `/v1/drafts/${ghost.id}`, { token: owner.token, body: { data: ghost.data, body: `${ghost.body}\nMore.\n`, rev: 1 } });
  assert.deepEqual([saved.status, saved.json], [200, { rev: 2 }]);
  const row = (await call(env, 'GET', '/v1/posts', { token: owner.token })).json.find((p) => p.slug === 'first-post');
  assert.deepEqual([row.status, row.draftId, row.rev], ['live+draft', ghost.id, 2]);
  assert.equal((await call(env, 'GET', '/v1/posts/first-post', { token: owner.token })).json.draft.id, ghost.id);
});

test('cms drafts: starting a draft of a live post replaces an empty copy (anyone\'s) but never a saved draft', async () => {
  const { env } = setup();
  const { owner, pub, pub2 } = await team(env);
  const ghost = (await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { fromLive: 'first-post' } })).json;
  const mine = await call(env, 'POST', '/v1/drafts', { token: pub2.token, body: { fromLive: 'first-post' } });
  assert.equal(mine.status, 201);
  assert.notEqual(mine.json.id, ghost.id);
  assert.equal((await call(env, 'GET', `/v1/drafts/${ghost.id}`, { token: owner.token })).status, 404);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM draft_versions WHERE draft_id = ?').bind(ghost.id).first()).n, 0);
  // saved once: now it is real and holds the post
  await call(env, 'PUT', `/v1/drafts/${mine.json.id}`, { token: owner.token, body: { data: mine.json.data, body: 'Changed.\n', rev: 1 } });
  const again = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } });
  assert.deepEqual([again.status, again.json], [409, { error: 'draft_exists', draftId: mine.json.id }]);
});
