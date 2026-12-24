// CMS Worker: publish, unpublish and delete, each one guarded commit on main.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8l } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange, authorsSpan, mergeAuthor, resolveAuthor } from '../../cms-worker/src/guards.js';
import { statsCatalog } from '../../cms-worker/src/stats/routes.js';
import { statsScope } from '../../cms-worker/src/stats/scope.js';
import { postRefs, postIndexJson } from '../../scripts/lib/post-index.mjs';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { publishDates } from '../../cms-worker/src/publish.js';
import { eatDay } from '../../cms-worker/src/stats/cron.js';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

// The real site.config.json: the authors merge must leave everything else byte-identical in the real file's format.
const REAL_CONFIG = fs.readFileSync(new URL('../../site.config.json', import.meta.url), 'utf8');

const CATEGORIES = [
  { name: 'Education', slug: 'educational', labels: [{ name: 'Study Tips', slug: 'study-tips' }, { name: 'Results', slug: 'results', sections: [{ name: 'CSEE', slug: 'csee' }] }] },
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
imageAlt: A desk with books
tags: [study tips, revision]
aliases: [old-first-name]
custom: kept as written
---

Body of the first post. ![Chart of marks](assets/posts/first-post-chart.webp)
`;
const SECOND_MD = `---
title: Second post
date: 2026-05-01
author: Mclean Mbaga
category: business-ideas
image: assets/posts/shared-cover.webp
imageAlt: A shop front
---

Second body. ![Chart used again](assets/posts/first-post-chart.webp)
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
const SEARCH = [
  { s: 'first-post', t: 'First post about Kiswahili', u: '/post/educational/study-tips/first-post/', e: 'An excerpt.', c: 'Education', l: 'Study Tips', d: '2026-04-13', i: 'assets/posts/first-post.webp' },
  { s: 'second-post', t: 'Second post', u: '/post/business-ideas/second-post/', e: 'Second.', c: 'Business Ideas', l: '', d: '2026-05-01', i: 'assets/posts/first-post-chart.webp' },
];

const pic = (n) => vp8l(800 + n, 600);

// A body the build's lint passes without a single warning: about 1,000 plain words, sections, a source link.
function cleanBody() {
  const para = Array.from({ length: 12 }, () => 'The cat sat on the mat.').join(' ');
  const parts = [];
  for (let s = 1; s <= 8; s++) parts.push(`## Part ${s}\n\n${para}\n\n${para}\n`);
  parts.push('## Sources and further reading\n\n- [Ministry of Education](https://www.moe.go.tz/)\n');
  return parts.join('\n');
}

// data/post-index.json as the build writes it, for every content/posts/*.md in files.
function indexFor(files) {
  const entries = [];
  for (const [path, text] of files) {
    const m = /^content\/posts\/(.+)\.md$/.exec(path);
    if (!m) continue;
    const { data, body } = parseFrontMatter(text);
    entries.push([m[1], { b: blobOid(Buffer.from(text)), ...postRefs(data, body) }]);
  }
  return postIndexJson(entries);
}

function setup({ extraFiles = [], index = true } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', REAL_CONFIG],
    ['data/search.json', JSON.stringify(SEARCH)],
    ['data/tags.json', JSON.stringify([])],
    ['content/posts/first-post.md', FIRST_MD],
    ['content/posts/second-post.md', SECOND_MD],
    ['content/posts/necta-csee-results-2025.md', RESULTS_MD],
    ['assets/posts/first-post.webp', pic(1)],
    ['assets/posts/first-post-chart.webp', pic(2)],
    ['assets/posts/shared-cover.webp', pic(3)],
    ['assets/posts/existing.webp', pic(4)],
    ['content/papers-manifest.json', '{}'],
    ...extraFiles,
  ]);
  if (index) files.set('data/post-index.json', indexFor(files));
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

const BIO = 'Peter writes practical study guides for secondary school students in Tanzania and checks every fact against official sources before an article goes live.';

async function ready(env, email, name, role, profile = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = profile.slug ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const p = { name, slug, roleLine: 'Writer', bio: BIO, ...profile };
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify(p), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}

// The owner's profile equals the real config's entry, so publishing their post changes nothing in site.config.json.
const realMclean = JSON.parse(REAL_CONFIG).authors.find((a) => a.slug === 'mclean-mbaga');
async function team(env) {
  return {
    owner: await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner', { roleLine: realMclean.role, bio: realMclean.bio, ...(realMclean.social ? { social: realMclean.social } : {}) }),
    admin: await ready(env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
}

const DATA = {
  title: 'Habari za leo: a study plan',
  date: '2026-12-01',
  category: 'educational',
  label: 'study-tips',
  excerpt: 'How to plan a week of study before the national exams, in simple steps that fit a school day.',
  image: 'assets/posts/habari-cover.webp',
  imageAlt: 'A notebook with a weekly plan',
  tags: ['study tips'],
};

async function raw(env, method, path, { token, bytes }) {
  const h = { 'CF-Connecting-IP': '203.0.113.7', Authorization: `Bearer ${token}`, 'Content-Type': 'image/webp' };
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers: h, body: bytes }), env, { waitUntil() {} });
  return { status: res.status, json: JSON.parse(await res.text()) };
}

async function newDraft(env, who, { slug = 'habari-za-leo', data = DATA, body = cleanBody(), picture = pic(10) } = {}) {
  const r = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug, data, body } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  if (picture) {
    const m = await raw(env, 'PUT', `/v1/drafts/${r.json.id}/media/habari-cover.webp`, { token: who.token, bytes: picture });
    assert.equal(m.status, 200, JSON.stringify(m.json));
  }
  return r.json;
}

// The reviewer's rev is read now unless the body names one (the publish route requires it: see cms-hardening.test.mjs)
async function publish(env, who, id, body = {}) {
  if ('rev' in body) return call(env, 'POST', `/v1/drafts/${id}/publish`, { token: who.token, body });
  const seen = await call(env, 'GET', `/v1/drafts/${id}`, { token: who.token });
  return call(env, 'POST', `/v1/drafts/${id}/publish`, { token: who.token, body: seen.json?.rev ? { ...body, rev: seen.json.rev } : body });
}
const commitPaths = (c) => [...c.fileChanges.additions.map((a) => `+${a.path}`), ...c.fileChanges.deletions.map((d) => `-${d.path}`)].sort();
const added = (c, path) => Buffer.from(c.fileChanges.additions.find((a) => a.path === path).contents, 'base64');
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const blobOid = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const b64 = (s) => Buffer.from(s).toString('base64');

// ---------- the guard ----------

test('cms guard: only the allowed paths may be added or deleted', () => {
  const before = { siteConfig: REAL_CONFIG };
  const md = b64('---\ntitle: T\n---\nBody\n');
  for (const path of ['content/posts/a-b.md', 'assets/posts/a-b.webp', 'assets/img/authors/a-b.webp']) {
    assert.doesNotThrow(() => guardChange([{ path, contents: md }], [], before), path);
  }
  for (const path of [
    'post/x/index.html', 'content/papers-manifest.json', 'content/results-manifest.json', 'content/categories.json',
    'content/posts/A.md', 'content/posts/a--b.md', 'content/posts/../x.md', 'content/posts/a/b.md', 'content/posts/a.html',
    'assets/posts/a.png', 'assets/posts/sub/a.webp', 'assets/img/authors/a.jpg', 'index.html', 'data/search.json',
    '.github/workflows/deploy.yml', 'site.config.json.bak', 'content/posts/-a.md', 'content/posts/a.md ',
  ]) {
    assert.throws(() => guardChange([{ path, contents: md }], [], before), { message: `blocked: ${path}` }, path);
    assert.throws(() => guardChange([], [path], before), { message: `blocked: ${path}` }, `delete ${path}`);
  }
  assert.throws(() => guardChange([], ['site.config.json'], before), { message: 'blocked: site.config.json' });
});

test('cms guard: an app: post is never written', () => {
  const md = b64('---\ntitle: NECTA\napp: results\n---\n');
  assert.throws(() => guardChange([{ path: 'content/posts/necta-csee-results-2030.md', contents: md }], [], { siteConfig: REAL_CONFIG }),
    { message: 'blocked: content/posts/necta-csee-results-2030.md' });
});

test('cms guard: site.config.json may differ only inside the authors array', () => {
  const before = { siteConfig: REAL_CONFIG };
  const span = authorsSpan(REAL_CONFIG);
  const authors = JSON.parse(REAL_CONFIG.slice(span.start, span.end));
  const changedAuthors = mergeAuthor(REAL_CONFIG, { name: 'New Person', slug: 'new-person', role: 'Writer', bio: 'Bio' });
  assert.doesNotThrow(() => guardChange([{ path: 'site.config.json', contents: b64(changedAuthors) }], [], before));
  // the same text is fine too
  assert.doesNotThrow(() => guardChange([{ path: 'site.config.json', contents: b64(REAL_CONFIG) }], [], before));
  // the app's own settings groups are allowed, each with its shape rule
  for (const ok of [
    REAL_CONFIG.replace('"newsletterAction": "api"', '"newsletterAction": ""'),
    REAL_CONFIG.replace('"homeRecentCount": 6', '"homeRecentCount": 7'),
  ]) assert.doesNotThrow(() => guardChange([{ path: 'site.config.json', contents: b64(ok) }], [], before));
  // anything outside authors and those settings
  for (const bad of [
    REAL_CONFIG.replace('"postsPerPage": 15', '"postsPerPage": 16'),
    REAL_CONFIG.replace('"newsletterAction": "api"', '"newsletterAction": "x"'),
    REAL_CONFIG.replace('"autoAds": false', '"autoAds": true'), // never an app setting
    REAL_CONFIG.replace('"homeRecentCount": 6', '"homeRecentCount": 99'),
    `${REAL_CONFIG} `,
    'not json',
    REAL_CONFIG.slice(0, span.start) + '{"a":1}' + REAL_CONFIG.slice(span.end), // authors must stay a list of objects
  ]) {
    assert.throws(() => guardChange([{ path: 'site.config.json', contents: b64(bad) }], [], before), { message: 'blocked: site.config.json' });
  }
  assert.equal(authors.length >= 1, true);
});

test('cms guard: the authors merge keeps the real file byte-identical when nothing changes', () => {
  const span = authorsSpan(REAL_CONFIG);
  assert.ok(span, 'authors found');
  const pic = { ...(realMclean.photo ? { photo: realMclean.photo, photoAlt: realMclean.photoAlt } : {}), ...(realMclean.social ? { social: realMclean.social } : {}) }; // the real entry may carry its picture and links
  const same = mergeAuthor(REAL_CONFIG, { name: realMclean.name, slug: realMclean.slug, role: realMclean.role, bio: realMclean.bio, ...pic });
  assert.equal(same, REAL_CONFIG, 'no-op merge: zero diff');
  // a changed entry keeps every other key (email, gender) and every other byte of the file
  const changed = mergeAuthor(REAL_CONFIG, { name: realMclean.name, slug: realMclean.slug, role: 'Editor', bio: realMclean.bio, ...pic });
  const after = authorsSpan(changed);
  assert.equal(changed.slice(0, after.start), REAL_CONFIG.slice(0, span.start));
  assert.equal(changed.slice(after.end), REAL_CONFIG.slice(span.end));
  const entry = JSON.parse(changed).authors.find((a) => a.slug === 'mclean-mbaga');
  assert.deepEqual(entry, { ...realMclean, role: 'Editor' });
  assert.deepEqual(Object.keys(entry), Object.keys(realMclean), 'key order kept');
  // the re-serialised array has the file's own indentation: only the role line differs
  const diff = changed.split('\n').filter((l, i) => l !== REAL_CONFIG.split('\n')[i]);
  assert.deepEqual(diff, ['      "role": "Editor",']);
});

// ---------- publish ----------

test('cms publish: a valid draft publishes as ONE commit with the expected paths and message', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  const before = fake.requests.length;
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const used = fake.requests.length - before;
  assert.ok(used <= 45, `subrequests: ${used}`);
  console.log(`subrequests: publish (new author entry unchanged, one picture) ${used}`);
  assert.equal(fake.commits.length, 1);
  const c = fake.commits[0];
  assert.equal(r.json.commit, fake.head);
  assert.equal(r.json.url, 'https://mayobebros.com/post/educational/study-tips/habari-za-leo/');
  assert.deepEqual(commitPaths(c), ['+assets/posts/habari-cover.webp', '+content/posts/habari-za-leo.md']);
  assert.equal(c.message.headline, 'Publish: Habari za leo: a study plan');
  assert.equal(c.message.body, 'Published-by: Mclean Mbaga (owner)');
  assert.equal(c.branch.branchName, 'main');
  const md = added(c, 'content/posts/habari-za-leo.md').toString('utf8');
  const { data, body } = parseFrontMatter(md);
  assert.deepEqual(data, { ...DATA, date: today(), author: 'Mclean Mbaga' }); // the day of publishing, whatever the draft says
  assert.equal(body, cleanBody());
  assert.deepEqual(new Uint8Array(added(c, 'assets/posts/habari-cover.webp')), pic(10));

  const row = await env.DB.prepare('SELECT status, commit_oid FROM drafts WHERE id = ?').bind(d.id).first();
  assert.deepEqual({ ...row }, { status: 'published', commit_oid: fake.head });
  const a = await audits(env, 'post.published');
  assert.equal(a.length, 1);
  assert.deepEqual(JSON.parse(a[0].detail_json), { commit: fake.head, slug: 'habari-za-leo' });

  // a published draft cannot be published again (no second commit)
  const again = await publish(env, owner, d.id);
  assert.equal(again.status, 409);
  assert.equal(fake.commits.length, 1);
});

// ---------- the dates (owner, 2026-12-24): the day Publish is pressed, never the day the draft was written ----------

const today = () => eatDay(Date.now());
const postFile = (fake, slug) => parseFrontMatter(fake.files.get(`content/posts/${slug}.md`)).data;
/** The clock for one test: everything (sessions, limits, the publish) reads the same moment. */
const clock = (t, iso) => t.mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });

test('cms dates: a draft written days ago is dated the day it is published, in Dar es Salaam', async (t) => {
  clock(t, '2026-12-23T23:30:00Z'); // 02:30 on the 24th in Dar es Salaam
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { data: { ...DATA, date: '2026-12-16', updated: '2026-12-17' } });
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const out = postFile(fake, 'habari-za-leo');
  assert.equal(out.date, '2026-12-24');
  assert.equal('updated' in out, false, 'a new post has not been updated');
});

test('cms dates: a draft with no date, a wrong one or one far ahead publishes with the day of publishing', async (t) => {
  clock(t, '2026-12-24T09:00:00Z');
  for (const date of [undefined, 'soon', '2027-11-30']) {
    const { env, fake } = setup();
    const { owner } = await team(env);
    const { date: _d, ...rest } = DATA;
    const d = await newDraft(env, owner, { data: date === undefined ? rest : { ...rest, date } });
    const r = await publish(env, owner, d.id);
    assert.equal(r.status, 200, `${date}: ${JSON.stringify(r.json)}`);
    assert.equal(postFile(fake, 'habari-za-leo').date, '2026-12-24', String(date));
  }
});

async function editLive(env, who, slug, change = {}) {
  const d = (await call(env, 'POST', '/v1/drafts', { token: who.token, body: { fromLive: slug } })).json;
  const { custom: _c, ...data } = d.data;
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: who.token, body: { data: { ...data, ...change }, body: cleanBody(), rev: d.rev, slug: change.slug ?? slug } });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  return publish(env, who, d.id, { reason: 'Checked and corrected.' });
}

test('cms dates: a post already on the site keeps its first date and is updated on the day it is published again', async (t) => {
  clock(t, '2026-12-24T09:00:00Z');
  const { env, fake } = setup();
  const { owner } = await team(env);
  // whatever the draft says about the dates is not used
  const r = await editLive(env, owner, 'first-post', { date: '2026-12-20', updated: '2026-05-05' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(postFile(fake, 'first-post').date, '2026-04-13');
  assert.equal(postFile(fake, 'first-post').updated, '2026-12-24');
});

test('cms dates: published again on its first day, a post is not marked as updated; on a later day it is', async (t) => {
  clock(t, '2026-04-13T10:00:00Z');
  const { env, fake } = setup();
  const { owner } = await team(env);
  assert.equal((await editLive(env, owner, 'first-post')).status, 200);
  assert.equal(postFile(fake, 'first-post').date, '2026-04-13');
  assert.equal('updated' in postFile(fake, 'first-post'), false);
});

test('cms dates: a renamed post keeps its first date too', async (t) => {
  clock(t, '2026-12-24T09:00:00Z');
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  const { custom: _c, ...data } = d.data;
  await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data, body: cleanBody(), rev: d.rev, slug: 'first-post-renamed' } });
  const r = await publish(env, owner, d.id, { reason: 'Rename the post.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([postFile(fake, 'first-post-renamed').date, postFile(fake, 'first-post-renamed').updated], ['2026-04-13', '2026-12-24']);
});

test('cms dates: a post taken off the site and published again really comes back, with its first date, updated that day', async (t) => {
  clock(t, '2026-12-24T09:00:00Z');
  for (const off of [{}, { mode: 'updating', note: 'New figures are coming.' }]) {
    const { env, fake } = setup();
    const { owner } = await team(env);
    assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: off })).status, 200);
    assert.equal(postFile(fake, 'first-post').draft, true);
    // what the editor opens holds nothing the server would refuse to take back
    const seen = await call(env, 'GET', '/v1/posts/first-post', { token: owner.token });
    assert.deepEqual(Object.keys(seen.json.live.data).filter((k) => /^unpublished/.test(k)), []);
    const r = await editLive(env, owner, 'first-post');
    assert.equal(r.status, 200, `${JSON.stringify(off)} ${JSON.stringify(r.json)}`);
    const out = postFile(fake, 'first-post');
    assert.deepEqual([out.date, out.updated], ['2026-04-13', '2026-12-24']);
    for (const k of ['draft', 'unpublished', 'unpublishedNote', 'unpublishedAt']) assert.equal(k in out, false, `${k} would keep the post off the site`);
  }
});

test('cms dates: the notice of a post taken off after midnight in Dar es Salaam carries the new day', async (t) => {
  clock(t, '2026-12-23T22:30:00Z'); // 01:30 on the 24th
  const { env, fake } = setup();
  const { owner } = await team(env);
  assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: { mode: 'review' } })).status, 200);
  assert.equal(postFile(fake, 'first-post').unpublishedAt, '2026-12-24');
});

test('cms dates: a live post with a date still ahead or none at all gets a real one', () => {
  const day = '2026-12-24';
  assert.deepEqual(publishDates(null, day), { date: day });
  assert.deepEqual(publishDates({ date: '2026-12-01' }, day), { date: '2026-12-01', updated: day });
  assert.deepEqual(publishDates({ date: day, updated: '2026-12-25' }, day), { date: day });
  assert.deepEqual(publishDates({ date: '2027-01-05' }, day), { date: day });
  assert.deepEqual(publishDates({ date: 'soon' }, day), { date: day });
  assert.deepEqual(publishDates({}, day), { date: day });
});

test('cms publish: a publisher gets 403; a publisher\'s draft is published by an admin, with the reason in the commit', async () => {
  const { env, fake } = setup();
  const { admin, pub } = await team(env);
  const d = await newDraft(env, pub);
  const refused = await publish(env, pub, d.id);
  assert.deepEqual([refused.status, refused.json], [403, { error: 'forbidden' }]);
  assert.equal(fake.commits.length, 0);
  const r = await publish(env, admin, d.id, { reason: 'Checked by the editor.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits[0].message.body, 'Published-by: Ana Admin (admin)\nReason: Checked by the editor.');
  assert.deepEqual(JSON.parse((await audits(env, 'post.published'))[0].detail_json), { commit: fake.head, slug: 'habari-za-leo', reason: 'Checked by the editor.' });
});

test('cms publish: the published draft keeps the author user id (stats scope), also when the author was blank', async () => {
  const { env } = setup();
  const { admin, pub, owner } = await team(env);
  const d = await newDraft(env, pub); // DATA has no author: the publish fills it from the draft's owner
  assert.equal((await publish(env, admin, d.id)).status, 200);
  const row = await env.DB.prepare('SELECT data_json, published_author_id, published_author FROM drafts WHERE id = ?').bind(d.id).first();
  assert.equal(JSON.parse(row.data_json).author, undefined, 'the stored front matter stays as written');
  assert.equal(row.published_author_id, pub.id);
  assert.equal(row.published_author, 'Peter Pub');
  // the stats scope reads the id: the publisher owns this post, the owner's scope is "all", the name is display only
  const authorRows = (await env.DB.prepare("SELECT slug, published_author_id AS uid, published_author AS author FROM drafts WHERE status = 'published' ORDER BY updated_at, rowid").all()).results;
  const cat = statsCatalog({ postFiles: new Map([['habari-za-leo', 'x']]), titles: new Map() }, authorRows);
  assert.equal(cat.posts.get('habari-za-leo').author, 'Peter Pub');
  const pubUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(pub.id).first();
  assert.deepEqual([...statsScope(pubUser, cat).slugs], ['habari-za-leo']);
  // a named author resolves to that team member
  const d2 = await newDraft(env, owner, { slug: 'second-plan', data: { ...DATA, title: 'A second study plan for the week', image: 'assets/posts/second-cover.webp', author: 'Mclean Mbaga' }, picture: null });
  assert.equal((await raw(env, 'PUT', `/v1/drafts/${d2.id}/media/second-cover.webp`, { token: owner.token, bytes: pic(11) })).status, 200);
  const r2 = await publish(env, admin, d2.id);
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  const row2 = await env.DB.prepare('SELECT published_author_id, published_author FROM drafts WHERE id = ?').bind(d2.id).first();
  assert.equal(row2.published_author_id, owner.id);
  assert.equal(row2.published_author, 'Mclean Mbaga');
});

test('cms publish: a new author\'s first post adds exactly one authors entry and nothing else in site.config.json', async () => {
  const { env, fake } = setup();
  const { admin, pub } = await team(env);
  const d = await newDraft(env, pub);
  const r = await publish(env, admin, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = fake.commits[0];
  assert.deepEqual(commitPaths(c), ['+assets/posts/habari-cover.webp', '+content/posts/habari-za-leo.md', '+site.config.json']);
  const after = added(c, 'site.config.json').toString('utf8');
  const s0 = authorsSpan(REAL_CONFIG);
  const s1 = authorsSpan(after);
  assert.equal(after.slice(0, s1.start), REAL_CONFIG.slice(0, s0.start));
  assert.equal(after.slice(s1.end), REAL_CONFIG.slice(s0.end));
  const was = JSON.parse(REAL_CONFIG).authors;
  const now = JSON.parse(after).authors;
  assert.equal(now.length, was.length + 1);
  assert.deepEqual(now.slice(0, was.length), was);
  assert.deepEqual(now.at(-1), { name: 'Peter Pub', slug: 'peter-pub', role: 'Writer', bio: BIO });
  assert.equal(parseFrontMatter(added(c, 'content/posts/habari-za-leo.md').toString()).data.author, 'Peter Pub');
});

test('cms publish: the author\'s photo goes in when it is new, not when the site already has the same file', async () => {
  const { env, fake } = setup();
  const { admin, pub } = await team(env);
  const photo = vp8l(400, 400);
  await env.MEDIA.put('photos/pub.webp', photo);
  const p = JSON.parse((await env.DB.prepare('SELECT profile_json FROM users WHERE id = ?').bind(pub.id).first()).profile_json);
  await env.DB.prepare('UPDATE users SET photo_key = ?, profile_json = ? WHERE id = ?').bind('photos/pub.webp', JSON.stringify({ ...p, photoAlt: 'Peter at his desk' }), pub.id).run();
  const d = await newDraft(env, pub);
  assert.equal((await publish(env, admin, d.id)).status, 200);
  assert.ok(commitPaths(fake.commits[0]).includes('+assets/img/authors/peter-pub.webp'));
  assert.deepEqual(new Uint8Array(added(fake.commits[0], 'assets/img/authors/peter-pub.webp')), photo);
  const entry = JSON.parse(added(fake.commits[0], 'site.config.json').toString()).authors.at(-1);
  assert.equal(entry.photo, 'assets/img/authors/peter-pub.webp');
  assert.equal(entry.photoAlt, 'Peter at his desk');

  // second post by the same author: photo and authors entry are already there
  const d2 = await newDraft(env, pub, { slug: 'second-plan', data: { ...DATA, title: 'Second plan', image: 'assets/posts/second-plan.webp' }, picture: null });
  await raw(env, 'PUT', `/v1/drafts/${d2.id}/media/second-plan.webp`, { token: pub.token, bytes: pic(11) });
  const r2 = await publish(env, admin, d2.id);
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  assert.deepEqual(commitPaths(fake.commits[1]), ['+assets/posts/second-plan.webp', '+content/posts/second-plan.md']);
});

test('cms publish: results and past-papers drafts are refused with 422', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { slug: 'necta-csee-results-2025', data: { ...DATA, label: 'results', section: ['csee'] }, picture: null }).catch(() => null);
  // the slug is a live post, so the draft cannot even be made; make one with a free necta slug instead
  assert.equal(d, null);
  const r = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug: 'necta-csee-results-2031', data: { ...DATA, label: 'results', section: ['csee'] }, body: '' } });
  assert.equal(r.status, 201);
  const p = await publish(env, owner, r.json.id, { reason: 'An empty results page.' });
  assert.equal(p.status, 422);
  assert.equal(p.json.error, 'invalid');
  assert.equal(fake.commits.length, 0);
  // a draft of the live results post holds the same slug: 422 too (made by hand, the API never makes one)
  await env.DB.prepare("INSERT INTO drafts (id, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at) VALUES ('x1', 'necta-csee-results-2025', ?, ?, '', NULL, NULL, 'draft', 1, 0)")
    .bind(owner.id, JSON.stringify({ ...DATA, label: 'results', section: ['csee'] })).run();
  const q = await publish(env, owner, 'x1', { reason: 'Replace the results page.' });
  assert.equal(q.status, 422);
  assert.equal(fake.commits.length, 0);
});

test('cms publish: warnings without a reason are 422 reason_needed; a reason of 10+ characters publishes', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { body: 'Too short.\n' });
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'reason_needed');
  assert.ok(r.json.warnings.some((w) => /words/.test(w)), JSON.stringify(r.json.warnings));
  assert.equal((await publish(env, owner, d.id, { reason: 'too short' })).json.error, 'reason_needed');
  assert.equal(fake.commits.length, 0);
  // the draft is open again after a refusal
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.id).first()).status, 'draft');
  const ok = await publish(env, owner, d.id, { reason: 'A short notice on purpose.' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
});

test('cms publish: checkPost errors are 422 invalid with the build\'s messages', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { data: { ...DATA, category: 'nope', image: 'assets/posts/missing.webp' } });
  const r = await publish(env, owner, d.id, { reason: 'Has a reason anyway.' });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'invalid');
  assert.ok(r.json.errors.some((e) => /unknown category "nope"/.test(e)));
  assert.ok(r.json.errors.some((e) => /image file not found/.test(e)));
  assert.equal(fake.commits.length, 0);
});

test('cms publish: a slug used by another post, or listed in any post\'s aliases, is 422 (Review Focus 4)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { slug: 'free-now' });
  // another post took the slug after the draft was saved
  fake.files.set('content/posts/free-now.md', SECOND_MD);
  fake.moveHead();
  let r = await publish(env, owner, d.id);
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.equal(r.json.fields.slug, 'That slug is already used.');

  const d2 = await newDraft(env, owner, { slug: 'old-first-name', picture: null, data: { ...DATA, image: 'assets/posts/existing.webp' } });
  r = await publish(env, owner, d2.id);
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.equal(r.json.fields.slug, 'That slug is already used.');
  assert.equal(fake.commits.length, 0);
});

test('cms publish: Swahili, emoji and a 200-character title publish cleanly', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const title = `Mitihani ya Kidato cha Nne 📚 ${'ndiyo '.repeat(40)}`.slice(0, 200).trim();
  const d = await newDraft(env, owner, { data: { ...DATA, title, excerpt: 'Je, unajiandaa? Mpango wa wiki: siku tano, saa mbili kila siku, bila haraka na bila wasiwasi kabisa.' } });
  const r = await publish(env, owner, d.id, { reason: 'Long title on purpose.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits[0].message.headline, [...`Publish: ${title}`].slice(0, 100).join('').trimEnd()); // one line, at most 100 characters
  assert.equal(parseFrontMatter(added(fake.commits[0], 'content/posts/habari-za-leo.md').toString()).data.title, title);
});

test('cms publish: the live post changed after the draft started is 409 live_changed with both versions (Review Focus 2)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  const changed = FIRST_MD.replace('Body of the first post.', 'Body edited by Claude.');
  fake.files.set('content/posts/first-post.md', changed);
  fake.moveHead();
  const r = await publish(env, owner, d.id, { reason: 'Publishing the edit.' });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.equal(r.json.live.oid, blobOid(Buffer.from(changed)));
  assert.match(r.json.live.body, /Body edited by Claude/);
  assert.equal(r.json.live.data.title, 'First post about Kiswahili');
  assert.match(r.json.draft.body, /Body of the first post/);
  assert.equal(fake.commits.length, 0);
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.id).first()).status, 'draft');
});

test('cms publish: an edit of a live post keeps its unknown keys out and its aliases; renaming moves the file and adds the old slug to aliases', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  assert.equal(d.data.custom, 'kept as written');
  // the app sends back known keys only (checkData refuses "custom"); rename the slug
  const { custom: _c, ...data } = d.data;
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data: { ...data, title: 'First post, renamed' }, body: cleanBody(), rev: d.rev, slug: 'first-post-renamed' } });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const r = await publish(env, owner, d.id, { reason: 'Rename the post.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = fake.commits[0];
  assert.deepEqual(commitPaths(c), ['+content/posts/first-post-renamed.md', '-content/posts/first-post.md']);
  const out = parseFrontMatter(added(c, 'content/posts/first-post-renamed.md').toString()).data;
  assert.deepEqual(out.aliases, ['old-first-name', 'first-post']);
  assert.equal(out.custom, undefined);
  assert.equal(r.json.url, 'https://mayobebros.com/post/educational/study-tips/first-post-renamed/');
});

test('cms publish: HeadMoved once is retried and succeeds; twice is 409 try_again', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  fake.moveHeadOnCommit = 1;
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, 1);

  const d2 = await newDraft(env, owner, { slug: 'another-one', data: { ...DATA, image: 'assets/posts/another-one.webp' }, picture: null });
  await raw(env, 'PUT', `/v1/drafts/${d2.id}/media/another-one.webp`, { token: owner.token, bytes: pic(12) });
  fake.moveHeadOnCommit = 2;
  const before = fake.requests.length;
  const r2 = await publish(env, owner, d2.id);
  assert.deepEqual([r2.status, r2.json], [409, { error: 'try_again' }]);
  assert.ok(fake.requests.length - before <= 45);
  console.log(`subrequests: publish with two head moves (try_again) ${fake.requests.length - before}`);
  assert.equal(fake.commits.length, 1);
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d2.id).first()).status, 'draft');
});

test('cms publish: the retry re-checks the live file against the NEW head', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'second-post' } })).json;
  // the push that moves the head also edits the live post
  fake.moveHeadOnCommit = 1;
  fake.onMoveHead = () => fake.files.set('content/posts/second-post.md', SECOND_MD.replace('Second body.', 'Changed.'));
  const r = await publish(env, owner, d.id, { reason: 'Publishing the edit.' });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.equal(fake.commits.length, 0);
});

test('cms publish: a draft picture whose name the site now holds with other bytes is 409 picture_exists', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  fake.files.set('assets/posts/habari-cover.webp', pic(99));
  fake.moveHead();
  const r = await publish(env, owner, d.id, { reason: 'Picture clash.' });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'picture_exists');
  assert.equal(fake.commits.length, 0);
  // the same bytes already on the site are fine and are not committed again
  fake.files.set('assets/posts/habari-cover.webp', pic(10));
  fake.moveHead();
  const ok = await publish(env, owner, d.id, { reason: 'Same picture.' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(commitPaths(fake.commits[0]), ['+content/posts/habari-za-leo.md']);
});

test('cms publish: two publishes of the same draft at once make one commit', async () => {
  const { env, fake } = setup();
  const { owner, admin } = await team(env);
  const d = await newDraft(env, owner);
  const [a, b] = await Promise.all([publish(env, owner, d.id), publish(env, admin, d.id)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(fake.commits.length, 1);
});

test('cms publish: a draft while publishing cannot be saved', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  await env.DB.prepare("UPDATE drafts SET status = 'publishing' WHERE id = ?").bind(d.id).run();
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data: DATA, body: 'x', rev: d.rev } });
  assert.equal(s.status, 409);
  assert.equal((await publish(env, owner, d.id)).status, 409);
});

test('cms publish: a site with 520 posts stays within 45 subrequests (aliases come from data/post-index.json)', async () => {
  const extra = [];
  for (let i = 0; i < 520; i++) extra.push([`content/posts/bulk-${i}.md`, `---\ntitle: Bulk ${i}\naliases: [bulk-old-${i}]\n---\nx\n`]);
  const { env, fake } = setup({ extraFiles: extra });
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { slug: 'bulk-old-517' });
  let before = fake.requests.length;
  const r = await publish(env, owner, d.id);
  const first = fake.requests.length - before;
  assert.equal(r.status, 422, 'bulk-old-517 is an alias');
  assert.ok(first <= 45, `first publish: ${first} subrequests`);
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data: DATA, body: cleanBody(), rev: d.rev, slug: 'bulk-new' } });
  assert.equal(s.status, 200);
  before = fake.requests.length;
  const r2 = await publish(env, owner, d.id);
  const second = fake.requests.length - before;
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  assert.ok(second <= 8, `second publish (aliases cached): ${second} subrequests`);
  console.log(`subrequests: 520 posts, alias refused ${first}, publish ${second}`);
});

// ---------- unpublish and delete ----------

test('cms unpublish: sets draft: true and changes nothing else in the file; owner/admin only; app posts are read-only', async () => {
  const { env, fake } = setup();
  const { owner, pub } = await team(env);
  assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: pub.token, body: {} })).status, 403);
  assert.deepEqual((await call(env, 'POST', '/v1/posts/necta-csee-results-2025/unpublish', { token: owner.token, body: {} })).json, { error: 'read_only' });
  assert.equal((await call(env, 'POST', '/v1/posts/no-such/unpublish', { token: owner.token, body: {} })).status, 404);
  const before = fake.requests.length;
  const r = await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: { reason: 'Out of date.' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(fake.requests.length - before <= 45);
  console.log(`subrequests: unpublish ${fake.requests.length - before}`);
  assert.equal(r.json.commit, fake.head);
  const c = fake.commits[0];
  assert.deepEqual(commitPaths(c), ['+content/posts/first-post.md']);
  assert.equal(c.message.headline, 'Unpublish: First post about Kiswahili');
  assert.equal(c.message.body, 'Published-by: Mclean Mbaga (owner)\nReason: Out of date.');
  const text = added(c, 'content/posts/first-post.md').toString();
  assert.equal(text, FIRST_MD.replace('custom: kept as written\n', 'custom: kept as written\ndraft: true\n'));
  assert.deepEqual(JSON.parse((await audits(env, 'post.unpublished'))[0].detail_json), { commit: fake.head, mode: 'removed', reason: 'Out of date.' });
  // already unpublished
  assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: {} })).status, 409);
});

test('cms unpublish: a mode leaves the three notice keys for the build; "removed" and no mode leave only draft: true', async () => {
  const today = new Date().toISOString().slice(0, 10);
  {
    const { env, fake } = setup();
    const { owner } = await team(env);
    const r = await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: { mode: 'review', note: "We're checking one figure." } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const text = added(fake.commits[0], 'content/posts/first-post.md').toString();
    assert.equal(text, FIRST_MD.replace('custom: kept as written\n', `custom: kept as written\ndraft: true\nunpublished: review\nunpublishedNote: 'We''re checking one figure.'\nunpublishedAt: ${today}\n`));
    assert.deepEqual(JSON.parse((await audits(env, 'post.unpublished'))[0].detail_json), { commit: fake.head, mode: 'review' });
  }
  {
    const { env, fake } = setup();
    const { owner } = await team(env);
    const r = await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: { mode: 'updating' } });
    assert.equal(r.status, 200);
    assert.equal(added(fake.commits[0], 'content/posts/first-post.md').toString(), FIRST_MD.replace('custom: kept as written\n', `custom: kept as written\ndraft: true\nunpublished: updating\nunpublishedAt: ${today}\n`));
  }
  {
    const { env, fake } = setup();
    const { owner } = await team(env);
    assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body: { mode: 'removed', note: 'ignored' } })).status, 200);
    assert.equal(added(fake.commits[0], 'content/posts/first-post.md').toString(), FIRST_MD.replace('custom: kept as written\n', 'custom: kept as written\ndraft: true\n'));
  }
  const { env, fake } = setup();
  const { owner } = await team(env);
  for (const body of [{ mode: 'gone' }, { mode: 7 }, { mode: 'review', note: 5 }, { mode: 'review', note: 'a\u0000b' }]) {
    assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body })).status, 400, JSON.stringify(body));
  }
  for (const body of [{ mode: 'review', note: '<b>x</b>' }, { mode: 'review', note: 'x'.repeat(141) }]) {
    const r = await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: owner.token, body });
    assert.equal(r.status, 422, JSON.stringify(body));
    assert.ok(r.json.fields.note);
  }
  assert.equal(fake.commits.length, 0);
});

test('cms delete: removes the post and only its own pictures that no other post shows', async () => {
  const { env, fake } = setup();
  const { owner, admin, pub } = await team(env);
  assert.equal((await call(env, 'DELETE', '/v1/posts/first-post', { token: pub.token })).status, 403);
  assert.equal((await call(env, 'DELETE', '/v1/posts/necta-csee-results-2025', { token: admin.token })).status, 403);
  const before = fake.requests.length;
  const r = await call(env, 'DELETE', '/v1/posts/first-post', { token: admin.token, body: { reason: 'Duplicate article.' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(fake.requests.length - before <= 45);
  console.log(`subrequests: delete ${fake.requests.length - before}`);
  const c = fake.commits[0];
  // first-post-chart.webp is shown by second-post (search.json), so it stays
  assert.deepEqual(commitPaths(c), ['-assets/posts/first-post.webp', '-content/posts/first-post.md']);
  assert.equal(c.message.headline, 'Delete: First post about Kiswahili');
  assert.equal(c.message.body, 'Published-by: Ana Admin (admin)\nReason: Duplicate article.');
  assert.deepEqual(JSON.parse((await audits(env, 'post.deleted'))[0].detail_json), { commit: fake.head, reason: 'Duplicate article.', pictures: ['first-post.webp'] });

  // second-post's cover does not start with its slug: kept
  const r2 = await call(env, 'DELETE', '/v1/posts/second-post', { token: owner.token });
  assert.equal(r2.status, 200);
  assert.deepEqual(commitPaths(fake.commits[1]), ['-content/posts/second-post.md']);
  assert.equal((await call(env, 'DELETE', '/v1/posts/second-post', { token: owner.token })).status, 404);
});

test('cms delete/publish: a post index far behind the head keeps every picture on delete and refuses publish with 503 index_stale', async () => {
  const extra = [];
  for (let i = 0; i < 45; i++) extra.push([`content/posts/bulk-${i}.md`, `---\ntitle: Bulk ${i}\n---\nx\n`]);
  const { env, fake } = setup({ extraFiles: extra, index: false });
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  const p = await publish(env, owner, d.id, { reason: 'Index is missing.' });
  assert.deepEqual([p.status, p.json], [503, { error: 'index_stale' }]);
  const r = await call(env, 'DELETE', '/v1/posts/first-post', { token: owner.token });
  assert.equal(r.status, 200);
  assert.deepEqual(commitPaths(fake.commits[0]), ['-content/posts/first-post.md']);
});

// ---------- round 1 review fixes ----------

test('cms publish: posts changed since the last deploy are read in ONE query (index stale by up to 40 files)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  for (let i = 0; i < 30; i++) fake.files.set(`content/posts/new-${i}.md`, `---\ntitle: New ${i}\naliases: [gone-${i}]\n---\nx\n`);
  fake.moveHead();
  const d = await newDraft(env, owner, { slug: 'gone-7' });
  const before = fake.requests.length;
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 422, 'gone-7 is an alias of a post that is not in the deployed index yet');
  assert.equal(r.json.fields.slug, 'That slug is already used.');
  assert.equal(fake.requests.slice(before).filter((q) => q.op === 'Blobs').length, 1);
  console.log(`subrequests: publish with 30 posts newer than the index ${fake.requests.length - before}`);
});

test('cms publish: an alias may not take another post\'s address, another post\'s alias, an app slug or another draft\'s slug', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  await newDraft(env, owner, { slug: 'other-draft', picture: null, data: { ...DATA, image: 'assets/posts/existing.webp' } });
  let n = 0;
  for (const alias of ['second-post', 'old-first-name', 'necta-csee-results-2030', 'necta-ftna-past-papers-1999', 'other-draft']) {
    n += 1;
    const d = await newDraft(env, owner, { slug: `try-alias-${n}`, data: { ...DATA, image: 'assets/posts/existing.webp', aliases: [alias] }, picture: null });
    const r = await publish(env, owner, d.id, { reason: 'Testing the alias.' });
    assert.equal(r.status, 422, alias);
    assert.equal(r.json.fields.aliases, 'That address is already used.', alias);
  }
  assert.equal(fake.commits.length, 0);
  // a malformed alias is refused when the draft is saved (cms-hardening.test.mjs covers the rest)
  const badAlias = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug: 'try-alias-bad', data: { ...DATA, aliases: ['Bad Alias'] }, body: 'x' } });
  assert.deepEqual([badAlias.status, badAlias.json.fields.aliases], [422, 'Alias is not valid.']);
  // a free alias is fine
  const ok = await newDraft(env, owner, { slug: 'try-alias-ok', data: { ...DATA, image: 'assets/posts/existing.webp', aliases: ['a-free-old-name'] }, picture: null });
  assert.equal((await publish(env, owner, ok.id, { reason: 'Testing the alias.' })).status, 200);
});

test('cms publish: a picture of another post is refused (picture field, or an upload with the same bytes)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { picture: null, data: { ...DATA, image: 'assets/posts/first-post.webp' } });
  let r = await publish(env, owner, d.id, { reason: 'Reusing a cover.' });
  assert.equal(r.status, 422);
  assert.equal(r.json.fields.image, 'That picture belongs to another post.');
  const d2 = await newDraft(env, owner, { slug: 'copy-cover', data: { ...DATA, image: 'assets/posts/copy-cover.webp' }, picture: null });
  // the upload itself is refused (picture_in_use, naming the first post that shows it) ...
  const up = await raw(env, 'PUT', `/v1/drafts/${d2.id}/media/copy-cover.webp`, { token: owner.token, bytes: pic(2) }); // first-post-chart's bytes
  assert.deepEqual([up.status, up.json?.error, up.json?.slug], [409, 'picture_in_use', 'first-post']);
  // ... and publish still refuses a copy that got into a draft before that rule (written straight to storage here)
  await env.MEDIA.put(`drafts/${d2.id}/copy-cover.webp`, pic(2));
  await env.DB.prepare('INSERT INTO draft_media (draft_id, name, bytes, sha256) VALUES (?, ?, ?, ?)')
    .bind(d2.id, 'copy-cover.webp', pic(2).length, createHash('sha256').update(pic(2)).digest('hex')).run();
  r = await publish(env, owner, d2.id, { reason: 'Reusing a chart.' });
  assert.equal(r.status, 422);
  assert.equal(r.json.fields.image, 'That picture belongs to another post.');
  assert.equal(fake.commits.length, 0);
  // an edit of first-post keeps its own pictures
  const live = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  const { custom: _c, ...data } = live.data;
  await call(env, 'PUT', `/v1/drafts/${live.id}`, { token: owner.token, body: { data, body: live.body, rev: live.rev } });
  assert.equal((await publish(env, owner, live.id, { reason: 'Own pictures stay.' })).status, 200);
});

test('cms publish: a linked author whose profile slug differs keeps one entry and its slug over two publishes', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  await env.DB.prepare('UPDATE users SET profile_json = ?, slug = ?, author_slug = ?, photo_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name: 'Mclean Mbaga', slug: 'mclean', roleLine: 'Editor in chief', bio: realMclean.bio, photoAlt: 'Mclean smiling', ...(realMclean.social ? { social: realMclean.social } : {}) }), 'mclean', 'mclean-mbaga', 'photos/owner.webp', owner.id).run();
  await env.MEDIA.put('photos/owner.webp', vp8l(400, 400));
  const d = await newDraft(env, owner);
  assert.equal((await publish(env, owner, d.id)).status, 200);
  const cfg = JSON.parse(added(fake.commits[0], 'site.config.json').toString());
  const mine = cfg.authors.filter((a) => a.name === 'Mclean Mbaga');
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0], { ...realMclean, role: 'Editor in chief', photo: 'assets/img/authors/mclean-mbaga.webp', photoAlt: 'Mclean smiling' });
  assert.ok(commitPaths(fake.commits[0]).includes('+assets/img/authors/mclean-mbaga.webp'));
  const d2 = await newDraft(env, owner, { slug: 'second-plan', data: { ...DATA, title: 'Second plan', image: 'assets/posts/second-plan.webp' }, picture: null });
  await raw(env, 'PUT', `/v1/drafts/${d2.id}/media/second-plan.webp`, { token: owner.token, bytes: pic(11) });
  assert.equal((await publish(env, owner, d2.id)).status, 200);
  assert.deepEqual(commitPaths(fake.commits[1]), ['+assets/posts/second-plan.webp', '+content/posts/second-plan.md']);
  assert.equal(JSON.parse(fake.files.get('site.config.json')).authors.filter((a) => a.slug === 'mclean-mbaga').length, 1);
});

test('cms guard: mergeAuthor drops photo, photoAlt and social the profile no longer has, keeps other keys', () => {
  const text = '{\n  "authors": [\n    {\n      "name": "A",\n      "slug": "a",\n      "email": "a@x.tz",\n      "photo": "assets/img/authors/a.webp",\n      "photoAlt": "A",\n      "social": {\n        "facebook": "https://facebook.com/a"\n      }\n    }\n  ]\n}\n';
  const out = resolveAuthor(text, { name: 'A', slug: 'other', role: 'R', bio: 'B' }, 'a');
  assert.deepEqual(JSON.parse(out.text).authors, [{ name: 'A', slug: 'a', email: 'a@x.tz', role: 'R', bio: 'B' }]);
  assert.equal(out.photo, null);
  assert.throws(() => guardChange([{ path: 'site.config.json', contents: b64(text.replace('"slug": "a"', '"slug": "b"')) }], [], { siteConfig: text }), { message: 'blocked: site.config.json' });
});

test('cms guard: deleting a post file needs its current text, and never one with app:', () => {
  const before = (t) => ({ siteConfig: REAL_CONFIG, files: { 'content/posts/a.md': t } });
  assert.throws(() => guardChange([], ['content/posts/a.md'], { siteConfig: REAL_CONFIG }), { message: 'blocked: content/posts/a.md' });
  assert.throws(() => guardChange([], ['content/posts/a.md'], before('---\napp: results\n---\n')), { message: 'blocked: content/posts/a.md' });
  assert.throws(() => guardChange([{ path: 'content/posts/a.md', contents: b64('---\ntitle: A\n---\n') }], [], before('---\napp: papers\n---\n')), { message: 'blocked: content/posts/a.md' });
  assert.doesNotThrow(() => guardChange([], ['content/posts/a.md', 'assets/posts/a.webp'], before('---\ntitle: A\n---\n')));
});

test('cms publish: a stale claim whose commit already landed is only marked published (no second commit)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  assert.equal((await publish(env, owner, d.id)).status, 200);
  // as if the Worker stopped right after GitHub took the commit
  await env.DB.prepare("UPDATE drafts SET status = 'publishing', updated_at = 0, commit_oid = NULL WHERE id = ?").bind(d.id).run();
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, 1);
  assert.equal(r.json.url, 'https://mayobebros.com/post/educational/study-tips/habari-za-leo/');
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.id).first()).status, 'published');
});

test('cms publish: two posts already sharing a picture can each be edited; a third post choosing it is refused', async () => {
  const shared = (title) => `---\ntitle: ${title}\ndate: 2026-05-02\nauthor: Mclean Mbaga\ncategory: business-ideas\nimage: assets/posts/shared-pic.webp\nimageAlt: A shared picture\n---\n\nBody.\n`;
  const { env, fake } = setup({ extraFiles: [
    ['content/posts/shared-a.md', shared('Shared A')],
    ['content/posts/shared-b.md', shared('Shared B')],
    ['assets/posts/shared-pic.webp', pic(20)],
  ] });
  const { owner } = await team(env);
  for (const slug of ['shared-a', 'shared-b']) {
    const live = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: slug } })).json;
    const s = await call(env, 'PUT', `/v1/drafts/${live.id}`, { token: owner.token, body: { data: live.data, body: cleanBody(), rev: live.rev } });
    assert.equal(s.status, 200);
    const r = await publish(env, owner, live.id, { reason: 'Edit of a shared post.' });
    assert.equal(r.status, 200, `${slug}: ${JSON.stringify(r.json)}`);
  }
  const third = await newDraft(env, owner, { slug: 'third-post', picture: null, data: { ...DATA, image: 'assets/posts/shared-pic.webp' } });
  const r = await publish(env, owner, third.id, { reason: 'Reusing the shared picture.' });
  assert.equal(r.status, 422);
  assert.equal(r.json.fields.image, 'That picture belongs to another post.');
  assert.equal(fake.commits.length, 2);
});

// ---------- Task 18: what the app relies on ----------

test('cms publish: only the draft pictures the post shows go in the commit; an unused upload stays out', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner);
  const orphan = await raw(env, 'PUT', `/v1/drafts/${d.id}/media/habari-unused.webp`, { token: owner.token, bytes: pic(11) });
  assert.equal(orphan.status, 200, JSON.stringify(orphan.json));
  const r = await publish(env, owner, d.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(commitPaths(fake.commits[0]), ['+assets/posts/habari-cover.webp', '+content/posts/habari-za-leo.md']);
});

test('cms publish: two drafts holding the same picture bytes (uploaded at the same moment): the second publish is refused', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const a = await newDraft(env, owner, { slug: 'twin-a', picture: null, data: { ...DATA, image: 'assets/posts/twin-a.webp' } });
  const b = await newDraft(env, owner, { slug: 'twin-b', picture: null, data: { ...DATA, image: 'assets/posts/twin-b.webp' } });
  // both passed the upload check before either was stored (written straight to storage here)
  for (const [id, name] of [[a.id, 'twin-a.webp'], [b.id, 'twin-b.webp']]) {
    await env.MEDIA.put(`drafts/${id}/${name}`, pic(30));
    await env.DB.prepare('INSERT INTO draft_media (draft_id, name, bytes, sha256) VALUES (?, ?, ?, ?)')
      .bind(id, name, pic(30).length, createHash('sha256').update(pic(30)).digest('hex')).run();
  }
  assert.equal((await publish(env, owner, a.id)).status, 200);
  const r = await publish(env, owner, b.id);
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.equal(r.json.fields.image, 'That picture belongs to another post.');
  assert.equal(fake.commits.length, 1);
});

test('cms publish: a draft whose slug another open or publishing draft holds is refused', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const a = await newDraft(env, owner, { slug: 'same-slug', picture: null, data: { ...DATA, image: 'assets/posts/existing.webp' } });
  await env.DB.prepare("UPDATE drafts SET status = 'publishing', updated_at = ? WHERE id = ?").bind(Date.now(), a.id).run();
  // a second draft that got the same slug while the first was being published (the open-slug index covers 'draft' only)
  await env.DB.prepare(`INSERT INTO drafts (id, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at)
    VALUES ('second-same-slug', 'same-slug', ?, ?, ?, NULL, NULL, 'draft', 1, ?)`).bind(owner.id, JSON.stringify({ ...DATA, image: 'assets/posts/existing.webp' }), cleanBody(), Date.now()).run();
  const r = await call(env, 'POST', '/v1/drafts/second-same-slug/publish', { token: owner.token, body: { rev: 1 } });
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.equal(r.json.fields.slug, 'That slug is already used.');
  assert.equal(fake.commits.length, 0);
});

test('cms publish: "Use my version" sends baseBlob = the live blob shown in the conflict; it publishes and is remembered', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  const { custom: _c, ...data } = d.data;
  const mine = d.body.replace('Body of the first post.', 'Body as I wrote it.');
  assert.equal((await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: owner.token, body: { data, body: mine, rev: d.rev } })).status, 200);
  fake.moveHead({ 'content/posts/first-post.md': FIRST_MD.replace('Body of the first post.', 'Body edited by Claude.') });
  const conflict = await publish(env, owner, d.id, { reason: 'Publishing the edit.' });
  assert.equal(conflict.status, 409);
  // a baseBlob that is not the live one is still a conflict; a wrong type is 400
  const stale = await publish(env, owner, d.id, { reason: 'Publishing the edit.', baseBlob: d.baseBlob });
  assert.equal(stale.status, 409);
  assert.equal((await publish(env, owner, d.id, { reason: 'Publishing the edit.', baseBlob: 42 })).status, 400);
  assert.equal((await publish(env, owner, d.id, { reason: 'Publishing the edit.', baseBlob: 'not-an-oid' })).status, 400);
  // warnings but no reason: refused, yet the acknowledged live version is remembered for the next try
  const noReason = await publish(env, owner, d.id, { baseBlob: conflict.json.live.oid });
  assert.equal(noReason.json.error, 'reason_needed');
  assert.equal((await env.DB.prepare('SELECT base_blob FROM drafts WHERE id = ?').bind(d.id).first()).base_blob, conflict.json.live.oid);
  const ok = await publish(env, owner, d.id, { reason: 'Publishing the edit.' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(added(fake.commits[0], 'content/posts/first-post.md').toString(), /Body as I wrote it\./);
});

test('cms drafts: a draft made with a request key answers its clientKey (the app clears its stale local copy after publish)', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  const key = 'k'.repeat(22);
  const r = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug: '', data: {}, body: '', clientKey: key } });
  assert.equal(r.json.clientKey, key);
  assert.equal((await call(env, 'GET', `/v1/drafts/${r.json.id}`, { token: owner.token })).json.clientKey, key);
  const live = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } });
  assert.equal(live.json.clientKey, null);
});

test('cms publish: the reason given for publishing with warnings is kept in the activity log', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  const d = await newDraft(env, owner, { body: 'Too short.\n' });
  assert.equal((await publish(env, owner, d.id, { reason: '  A short   notice on purpose. ' })).status, 200);
  const a = await audits(env, 'post.published');
  assert.equal(JSON.parse(a[0].detail_json).reason, 'A short notice on purpose.');
  const log = await call(env, 'GET', '/v1/audit', { token: owner.token });
  assert.equal(log.status, 200);
  assert.ok(JSON.stringify(log.json).includes('A short notice on purpose.'));
});

test('cms delete/publish: a post deleted while someone edits it keeps the cover their draft shows; the draft publishes again only as a new post the person asked for', async () => {
  const { env, fake } = setup();
  const { owner, admin } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: admin.token, body: { fromLive: 'first-post' } })).json;
  const { custom: _c, ...data } = d.data;
  const mine = d.body.replace('Body of the first post.', 'Body as I wrote it.');
  assert.equal((await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: admin.token, body: { data, body: mine, rev: d.rev } })).status, 200);

  // the owner deletes the post: the cover the open draft shows stays on the site
  assert.equal((await call(env, 'DELETE', '/v1/posts/first-post', { token: owner.token })).status, 200);
  assert.deepEqual(commitPaths(fake.commits[0]), ['-content/posts/first-post.md']);

  // a plain publish says the post is gone (nothing written)
  const gone = await publish(env, admin, d.id, { reason: 'Publishing the edit.' });
  assert.equal(gone.status, 409);
  assert.equal(gone.json.error, 'live_changed');
  assert.equal(gone.json.live, null);
  assert.equal((await publish(env, admin, d.id, { reason: 'Publishing the edit.', asNew: 'yes' })).status, 400);
  assert.equal(fake.commits.length, 1);

  // "Publish as a new post": the same slug, the normal new-post checks, the cover kept
  const ok = await publish(env, admin, d.id, { reason: 'Publishing the edit.', asNew: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual(commitPaths(fake.commits[1]), ['+content/posts/first-post.md']);
  assert.match(added(fake.commits[1], 'content/posts/first-post.md').toString(), /Body as I wrote it\./);
});

test('cms publish: asNew is refused while the live post still exists (it is a conflict, not a new post)', async () => {
  const { env, fake } = setup();
  const { owner } = await team(env);
  const d = (await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { fromLive: 'first-post' } })).json;
  fake.moveHead({ 'content/posts/first-post.md': FIRST_MD.replace('Body of the first post.', 'Body edited by Claude.') });
  const r = await publish(env, owner, d.id, { reason: 'Publishing the edit.', asNew: true });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.ok(r.json.live);
  assert.equal(fake.commits.length, 0);
});
