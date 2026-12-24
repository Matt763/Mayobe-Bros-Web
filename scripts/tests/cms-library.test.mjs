// CMS Worker: the pictures library of the first website. GET /v1/library lists the WebP pictures of the folders the site
// shows pictures from; DELETE /v1/library/<path> removes one article picture in ONE guarded commit, and only when nothing on
// the site, no page, no setting and no open draft uses it. There is no upload: a picture arrives with the article that shows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8l } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange } from '../../cms-worker/src/guards.js';
import { LIBRARY_MAX, LIBRARY_FOLDERS, libraryItems, resetLibraryCache } from '../../cms-worker/src/library.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const CATEGORIES = [{ name: 'Education', slug: 'educational', description: 'Study guides.', image: 'assets/img/topics/educational-2560.webp', labels: [] }];
const CONFIG = JSON.stringify({ name: 'Mayobe Bros', heroImage: 'assets/posts/home-cover.webp', pageHeroes: { about: 'assets/img/heroes/about.webp' }, authors: [{ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }] }, null, 2);
const post = (title, extra = '', body = 'Body.\n') => `---\ntitle: ${title}\ndate: 2026-04-13\nauthor: Mclean Mbaga\ncategory: educational\nexcerpt: An excerpt.\n${extra}---\n\n${body}`;
const FIRST = post('First post', 'image: assets/posts/first-post.webp\nimageAlt: A desk\n');
const SECOND = post('Second post', 'image: assets/posts/second-post.webp\nimageAlt: A lamp\n', 'Text.\n\n![A chart](assets/posts/second-post-chart.webp)\n');
const pic = (w) => vp8l(w, 600);
const blobOid = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');

function setup(extra = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetLibraryCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES, null, 2)],
    ['site.config.json', CONFIG],
    ['data/search.json', '[]'],
    ['content/posts/first-post.md', FIRST],
    ['content/posts/second-post.md', SECOND],
    ['content/pages/about.html', '---\ntitle: About\n---\n<p>About us.</p><img src="/assets/posts/about-team.webp" alt="The team">\n'],
    ['assets/posts/first-post.webp', pic(800)],
    ['assets/posts/second-post.webp', pic(801)],
    ['assets/posts/second-post-chart.webp', pic(802)],
    ['assets/posts/orphan.webp', pic(803)],
    ['assets/posts/home-cover.webp', pic(804)],
    ['assets/posts/about-team.webp', pic(805)],
    ['assets/posts/notes.txt', 'not a picture'],
    ['assets/img/heroes/about.webp', pic(806)],
    ['assets/img/topics/educational-2560.webp', pic(807)],
    ['assets/img/authors/mclean-mbaga.webp', pic(808)],
    ['assets/img/logo.png', pic(809)],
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
const team = async (env) => ({
  owner: await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
  admin: await ready(env, 'admin@example.com', 'Ana Admin', 'admin'),
  pub: await ready(env, 'pub@example.com', 'Peter Pub', 'publisher'),
});
const list = (env, who, q = '') => call(env, 'GET', `/v1/library${q}`, { token: who?.token });
const del = (env, who, path) => call(env, 'DELETE', `/v1/library/${path}`, { token: who?.token });

test('library: everyone who writes sees the pictures of the site, folder by folder; nobody else does', async () => {
  const { env, fake } = setup();
  const { owner, admin, pub } = await team(env);
  for (const who of [owner, admin, pub]) {
    const r = await list(env, who);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.folders.map((f) => [f.id, f.dir, f.count, f.canDelete]), [
      ['posts', 'assets/posts', 6, true],
      ['heroes', 'assets/img/heroes', 1, false],
      ['topics', 'assets/img/topics', 1, false],
      ['authors', 'assets/img/authors', 1, false],
    ]);
    for (const f of r.json.folders) assert.equal(typeof f.label, 'string');
    assert.equal(r.json.items.length, 9);
    assert.equal(r.json.more, false);
    assert.equal(r.json.max, LIBRARY_MAX);
    const first = r.json.items[0];
    assert.deepEqual(Object.keys(first).sort(), ['canDelete', 'folder', 'name', 'oid', 'path', 'url']);
    assert.deepEqual({ ...first, oid: '' }, { name: 'about-team.webp', path: 'assets/posts/about-team.webp', url: 'https://mayobebros.com/assets/posts/about-team.webp', folder: 'posts', oid: '', canDelete: true });
    assert.match(first.oid, /^[0-9a-f]{40}$/);
    assert.ok(r.json.items.every((i) => i.name.endsWith('.webp')), 'only WebP pictures are listed');
    assert.deepEqual(r.json.items.filter((i) => i.folder !== 'posts').map((i) => [i.path, i.canDelete]), [
      ['assets/img/heroes/about.webp', false], ['assets/img/topics/educational-2560.webp', false], ['assets/img/authors/mclean-mbaga.webp', false],
    ]);
  }
  // one folder
  const r = await list(env, pub, '?folder=heroes');
  assert.deepEqual(r.json.items.map((i) => i.path), ['assets/img/heroes/about.webp']);
  assert.equal(r.json.folders.length, 4);
  assert.equal((await list(env, pub, '?folder=nope')).status, 400);
  assert.equal((await list(env, null)).status, 401);
  // the folders are read once per head: a second ask costs one question (the head), not a second reading of the folders
  const trees = () => fake.requests.filter((q) => q.op === 'Trees').length;
  const n = trees();
  await list(env, owner);
  assert.equal(trees(), n);
  fake.moveHead({ 'assets/img/heroes/contact.webp': pic(810) });
  assert.equal((await list(env, owner)).json.folders[1].count, 2);
  assert.equal(trees(), n + 1);
  // GitHub down: no stack, no token
  fake.failNext = 'boom';
  const down = await list(env, owner);
  assert.equal(down.status, 503);
  assert.deepEqual(down.json, { error: 'catalog_unavailable' });
});

test('library: a long list is cut at the limit and says so', () => {
  const trees = { posts: Array.from({ length: 30 }, (_, i) => ({ name: `p-${String(i).padStart(2, '0')}.webp`, oid: 'a'.repeat(40) })), heroes: [{ name: 'h.webp', oid: 'b'.repeat(40) }], topics: [], authors: [] };
  const all = libraryItems(trees, 'https://example.org', 100);
  assert.equal(all.items.length, 31);
  assert.equal(all.more, false);
  const cut = libraryItems(trees, 'https://example.org', 10);
  assert.equal(cut.items.length, 10);
  assert.equal(cut.more, true);
  assert.deepEqual(cut.folders.map((f) => f.count), [30, 1, 0, 0], 'the counts are of the whole folder');
  assert.deepEqual(LIBRARY_FOLDERS.map((f) => f.id), ['posts', 'heroes', 'topics', 'authors']);
  assert.equal(LIBRARY_MAX, 2000);
});

test('library: a picture nothing uses is deleted in ONE commit that removes only that file', async () => {
  const { env, fake } = setup();
  const { owner, admin } = await team(env);
  const before = fake.commits.length;
  const r = await del(env, admin, 'assets/posts/orphan.webp');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.state, 'deleted');
  assert.equal(r.json.path, 'assets/posts/orphan.webp');
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, before + 1);
  const c = fake.commits.at(-1);
  assert.deepEqual(c.fileChanges.additions, []);
  assert.deepEqual(c.fileChanges.deletions, [{ path: 'assets/posts/orphan.webp' }]);
  assert.match(c.message.headline, /^Delete picture: orphan\.webp$/);
  assert.equal(fake.files.has('assets/posts/orphan.webp'), false);
  const row = await env.DB.prepare("SELECT actor_id, target, detail_json FROM audit WHERE action = 'library.deleted'").first();
  assert.equal(row.actor_id, admin.id);
  assert.equal(row.target, 'picture:assets/posts/orphan.webp');
  assert.deepEqual(JSON.parse(row.detail_json), { path: 'assets/posts/orphan.webp', commit: r.json.commit });
  assert.equal((await list(env, owner)).json.items.some((i) => i.name === 'orphan.webp'), false);
  // gone now
  assert.equal((await del(env, owner, 'assets/posts/orphan.webp')).status, 404);
});

test('library: a picture in use is never deleted, wherever it is used', async () => {
  const { env, fake } = setup();
  const { owner, pub } = await team(env);
  const before = fake.commits.length;
  const refused = async (name) => {
    const r = await del(env, owner, `assets/posts/${name}`);
    assert.equal(r.status, 409, `${name}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.error, 'in_use');
    return r.json;
  };
  // a post's cover, and a picture inside a post's text (the posts are read from GitHub: there is no deployed index here)
  assert.deepEqual(await refused('first-post.webp'), { error: 'in_use', count: 1, posts: ['first-post'], pages: [], settings: false, drafts: 0 });
  assert.deepEqual(await refused('second-post-chart.webp'), { error: 'in_use', count: 1, posts: ['second-post'], pages: [], settings: false, drafts: 0 });
  // a setting of the site
  assert.deepEqual(await refused('home-cover.webp'), { error: 'in_use', count: 1, posts: [], pages: [], settings: true, drafts: 0 });
  // a page of the site
  assert.deepEqual(await refused('about-team.webp'), { error: 'in_use', count: 1, posts: [], pages: ['about'], settings: false, drafts: 0 });
  // an open draft that shows it
  const d = await call(env, 'POST', '/v1/drafts', { token: pub.token, body: { slug: 'a-new-post', data: { title: 'A new post', category: 'educational' }, body: 'See ![x](assets/posts/orphan.webp)\n' } });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  assert.deepEqual(await refused('orphan.webp'), { error: 'in_use', count: 1, posts: [], pages: [], settings: false, drafts: 1 });
  assert.equal(fake.commits.length, before, 'nothing was written');
  assert.equal(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'library.deleted'").first().then((x) => x.n), 0);
});

test('library: the deployed index answers for posts it knows, and a post changed since the deploy is read again', async () => {
  // the index says first-post uses its cover and second-post uses nothing; second-post was edited since (another blob), so
  // its file is read: its pictures still count
  const index = { 'first-post': { b: blobOid(FIRST), p: ['assets/posts/first-post.webp'], u: 'Mclean Mbaga' }, 'second-post': { b: '0'.repeat(40), u: 'Mclean Mbaga' } };
  const { env, fake } = setup({ 'data/post-index.json': JSON.stringify(index) });
  const { owner } = await team(env);
  assert.deepEqual((await del(env, owner, 'assets/posts/first-post.webp')).json.posts, ['first-post']);
  assert.deepEqual((await del(env, owner, 'assets/posts/second-post.webp')).json.posts, ['second-post']);
  const blobs = fake.requests.filter((q) => q.op === 'Blobs' && Object.values(q.body.variables).some((v) => String(v).includes('content/posts/')));
  assert.ok(blobs.every((q) => !Object.values(q.body.variables).some((v) => String(v).endsWith('first-post.md'))), 'a post the index knows is not read again');
  assert.equal((await del(env, owner, 'assets/posts/orphan.webp')).status, 200);
});

test('library: who may delete, and what', async () => {
  const { env, fake } = setup();
  const { owner, pub } = await team(env);
  assert.equal((await del(env, pub, 'assets/posts/orphan.webp')).status, 403);
  assert.equal((await del(env, null, 'assets/posts/orphan.webp')).status, 401);
  // the other folders are the site's own pictures: they change from Page pictures and the profile, never from here
  fake.moveHead({ 'assets/posts/Old_Name.webp': pic(820) });
  assert.equal((await list(env, owner)).json.items.find((i) => i.name === 'Old_Name.webp').canDelete, false);
  for (const p of ['assets/img/heroes/about.webp', 'assets/img/topics/educational-2560.webp', 'assets/img/authors/mclean-mbaga.webp', 'assets/posts/Old_Name.webp']) {
    const r = await del(env, owner, p);
    assert.equal(r.status, 409, p);
    assert.equal(r.json.error, 'not_deletable');
  }
  const before = fake.commits.length;
  for (const p of ['assets/posts/nope.webp', 'assets/posts/notes.txt', 'assets/img/logo.png', 'site.config.json', 'content/posts/first-post.md', 'assets/posts/..%2f..%2fsite.config.json', 'assets/posts/a/b.webp', 'assets/posts/UPPER.webp']) {
    const r = await del(env, owner, p);
    assert.equal(r.status, 404, p);
  }
  assert.equal((await call(env, 'PUT', '/v1/library/assets/posts/new.webp', { token: owner.token, body: {} })).status, 405, 'there is no upload');
  assert.equal((await call(env, 'POST', '/v1/library', { token: owner.token, body: {} })).status, 405);
  assert.equal(fake.commits.length, before);
  // the guard itself: only a post's own kinds of file are ever deleted
  const guard = { siteConfig: CONFIG, categoriesText: JSON.stringify(CATEGORIES, null, 2) };
  assert.doesNotThrow(() => guardChange([], ['assets/posts/orphan.webp'], guard));
  for (const p of ['assets/img/heroes/about.webp', 'assets/img/topics/educational-2560.webp', 'assets/img/logo.png', 'assets/posts/notes.txt', 'assets/posts/a/b.webp', 'content/categories.json', 'site.config.json']) {
    assert.throws(() => guardChange([], [p], guard), { message: `blocked: ${p}` }, p);
  }
});

test('library: when the site cannot say what a picture is used by, nothing is deleted', async () => {
  // more post files than a request may read itself, and no deployed index
  const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`content/posts/extra-${i}.md`, post(`Extra ${i}`)]));
  const { env, fake } = setup(many);
  const { owner } = await team(env);
  const before = fake.commits.length;
  const r = await del(env, owner, 'assets/posts/orphan.webp');
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'index_stale');
  assert.equal(fake.commits.length, before);
});

test('library: it is a feature of the first website only', async () => {
  const { env } = setup();
  env.SITES = JSON.stringify([{ id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'o', ghRepo: 'r' }]);
  const { owner, pub } = await team(env);
  const feats = async (who) => Object.fromEntries((await call(env, 'GET', '/v1/sites', { token: who.token })).json.sites.map((s) => [s.id, s.features]));
  assert.ok((await feats(owner)).mayobe.includes('library'));
  assert.ok((await feats(pub)).mayobe.includes('library'));
  assert.equal((await feats(owner)).wildlife.includes('library'), false);
  assert.equal((await call(env, 'GET', '/v1/sites/mayobe/library', { token: pub.token })).status, 200);
  const w = await call(env, 'GET', '/v1/sites/wildlife/library', { token: owner.token });
  assert.equal(w.status, 404);
  assert.equal(w.json.error, 'not_for_this_site');
  const wd = await call(env, 'DELETE', '/v1/sites/wildlife/library/assets/posts/orphan.webp', { token: owner.token });
  assert.equal(wd.json.error, 'not_for_this_site');
  // a person who does not work on the first website gets nothing from its own addresses
  await env.DB.prepare('UPDATE users SET sites = ? WHERE id = ?').bind(JSON.stringify(['wildlife']), pub.id).run();
  assert.equal((await call(env, 'GET', '/v1/library', { token: pub.token })).status, 404);
  assert.equal((await call(env, 'GET', '/v1/sites/mayobe/library', { token: pub.token })).json.error, 'site_not_found');
});
