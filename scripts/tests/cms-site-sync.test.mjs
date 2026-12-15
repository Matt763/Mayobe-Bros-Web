// CMS Worker: POST /v1/me/site puts the person's author entry and picture on the site in one guarded commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const BIO = 'Mclean writes about study plans, exams and money for students in Tanzania. Every article is checked against official sources and corrected openly when needed.';
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const SITE_AUTHOR = {
  name: 'Mclean Mbaga', slug: 'mclean-mbaga', gender: 'male', role: 'Writer and editor, Mayobe Bros',
  email: 'mclean@mayobebros.com', bio: 'x'.repeat(200),
};
const CONFIG = (authors = [SITE_AUTHOR]) => `{\n  "name": "Mayobe Bros",\n  "author": "Mclean Mbaga",\n\n  "authors": ${JSON.stringify(authors, null, 2).split('\n').join('\n  ')},\n\n  "postsPerPage": 15\n}\n`;

function setup(authors) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', CONFIG(authors)],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  // setup finished (the route refuses a person still in setup)
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1 WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const profile = (over = {}) => ({ name: 'Mclean Mbaga', slug: 'mclean-mbaga', roleLine: 'Writer and editor, Mayobe Bros', bio: BIO, ...over });
async function putPhoto(env, token, bytes) {
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/webp', 'CF-Connecting-IP': '203.0.113.7' }, body: bytes,
  }), env, { waitUntil() {} });
  return res.status;
}
const sync = (env, token) => call(env, 'POST', '/v1/me/site', { token });
const authorsOf = (fake) => JSON.parse(fake.files.get('site.config.json')).authors;
const bytesOf = (fake, path) => new Uint8Array(fake.files.get(path));

test('site sync: a linked admin sends profile and picture in ONE commit; the second send changes nothing', async () => {
  const { env, fake } = setup();
  const who = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'admin');
  const photo = padded(400, 30 * 1024);
  assert.equal(await putPhoto(env, who.token, photo), 204);
  let r = await call(env, 'PUT', '/v1/me/profile', { token: who.token, body: profile({ photoAlt: 'Portrait of Mclean Mbaga' }) });
  assert.equal(r.status, 200);
  const before = fake.commits.length;

  r = await sync(env, who.token);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'published');
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, before + 1);
  const [a] = authorsOf(fake);
  assert.equal(a.slug, 'mclean-mbaga');
  assert.equal(a.bio, BIO);
  assert.equal(a.email, 'mclean@mayobebros.com'); // keys the app does not manage stay
  assert.equal(a.photo, 'assets/img/authors/mclean-mbaga.webp');
  assert.equal(a.photoAlt, 'Portrait of Mclean Mbaga');
  assert.deepEqual(bytesOf(fake, 'assets/img/authors/mclean-mbaga.webp'), photo);
  // every byte of the file outside the authors list is as it was
  const text = fake.files.get('site.config.json');
  assert.ok(text.startsWith('{\n  "name": "Mayobe Bros",\n  "author": "Mclean Mbaga",\n\n  "authors": ['));
  assert.ok(text.endsWith('],\n\n  "postsPerPage": 15\n}\n'));
  const row = await env.DB.prepare("SELECT detail_json FROM audit WHERE action = 'profile.published'").first();
  assert.equal(JSON.parse(row.detail_json).commit, r.json.commit);

  r = await sync(env, who.token);
  assert.deepEqual(r.json, { state: 'unchanged', slug: 'mclean-mbaga' });
  assert.equal(fake.commits.length, before + 1);
});

test('site sync: a new picture replaces the old one', async () => {
  const { env, fake } = setup();
  const who = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'admin');
  await putPhoto(env, who.token, padded(400, 30 * 1024));
  await call(env, 'PUT', '/v1/me/profile', { token: who.token, body: profile({ photoAlt: 'Portrait of Mclean Mbaga' }) });
  await sync(env, who.token);
  const second = padded(512, 40 * 1024);
  await putPhoto(env, who.token, second);
  const r = await sync(env, who.token);
  assert.equal(r.json.state, 'published');
  assert.deepEqual(bytesOf(fake, 'assets/img/authors/mclean-mbaga.webp'), second);
});

test('site sync: a person with no picture of their own keeps the one the site has', async () => {
  const withPhoto = { ...SITE_AUTHOR, photo: 'assets/img/authors/mclean-mbaga.webp', photoAlt: 'Portrait of Mclean Mbaga' };
  const { env, fake } = setup([withPhoto]);
  fake.files.set('assets/img/authors/mclean-mbaga.webp', new Uint8Array([1, 2, 3]));
  const who = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'admin');
  await call(env, 'PUT', '/v1/me/profile', { token: who.token, body: profile({ roleLine: 'Founder and editor, Mayobe Bros' }) });
  const r = await sync(env, who.token);
  assert.equal(r.json.state, 'published');
  const [a] = authorsOf(fake);
  assert.equal(a.role, 'Founder and editor, Mayobe Bros');
  assert.equal(a.photo, 'assets/img/authors/mclean-mbaga.webp');
  assert.equal(a.photoAlt, 'Portrait of Mclean Mbaga');
  assert.deepEqual(bytesOf(fake, 'assets/img/authors/mclean-mbaga.webp'), new Uint8Array([1, 2, 3]));
});

test('site sync: a publisher waits, an admin with no author page and no post waits, nothing is committed', async () => {
  const { env, fake } = setup();
  const pub = await member(env, 'pub@example.com', 'Pia Writer', 'publisher');
  await call(env, 'PUT', '/v1/me/profile', { token: pub.token, body: profile({ name: 'Pia Writer', slug: 'pia-writer' }) });
  const adm = await member(env, 'adm@example.com', 'Ada Editor', 'admin');
  await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Ada Editor', slug: 'ada-editor' }) });
  const before = fake.commits.length;
  assert.deepEqual((await sync(env, pub.token)).json, { state: 'waits', why: 'publisher' });
  assert.deepEqual((await sync(env, adm.token)).json, { state: 'waits', why: 'no_page_yet' });
  assert.equal(fake.commits.length, before);
});

test('site sync: the owner always sends; no profile yet is refused; signed out is 401', async () => {
  const { env, fake } = setup([]);
  const own = await member(env, 'boss@example.com', 'Boss Person', 'admin');
  await env.DB.prepare("UPDATE users SET role = 'owner' WHERE id = ?").bind(own.id).run();
  assert.equal((await sync(env, own.token)).status, 403); // setup not finished: no profile yet
  await call(env, 'PUT', '/v1/me/profile', { token: own.token, body: profile({ name: 'Boss Person', slug: 'boss-person' }) });
  const r = await sync(env, own.token);
  assert.equal(r.json.state, 'published');
  assert.equal(authorsOf(fake).at(-1).slug, 'boss-person');
  assert.equal((await call(env, 'POST', '/v1/me/site')).status, 401);
});

test('site sync: a site that cannot be read answers 503 and the saved profile stays; a head that moved twice is 409', async () => {
  const { env, fake } = setup();
  const who = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'admin');
  await call(env, 'PUT', '/v1/me/profile', { token: who.token, body: profile() });
  fake.failNext = 'boom';
  assert.equal((await sync(env, who.token)).status, 503);
  const saved = await env.DB.prepare('SELECT profile_json FROM users WHERE id = ?').bind(who.id).first();
  assert.ok(JSON.parse(saved.profile_json).bio);
  resetCatalogCache();
  fake.moveHeadOnCommit = 2;
  assert.equal((await sync(env, who.token)).status, 409);
  resetCatalogCache();
  fake.moveHeadOnCommit = 0;
  assert.equal((await sync(env, who.token)).json.state, 'published');
});

test('site sync: resolveAuthor keeps the site picture only when asked to (a post publish asks when the person has none)', async () => {
  const { resolveAuthor } = await import('../../cms-worker/src/guards.js');
  const withPhoto = { ...SITE_AUTHOR, photo: 'assets/img/authors/mclean-mbaga.webp', photoAlt: 'Portrait' };
  const text = CONFIG([withPhoto]);
  const entry = { name: withPhoto.name, slug: withPhoto.slug, role: 'Editor', bio: withPhoto.bio };
  const kept = JSON.parse(resolveAuthor(text, entry, null, { keepPhoto: true }).text).authors[0];
  assert.equal(kept.photo, withPhoto.photo);
  assert.equal(kept.photoAlt, 'Portrait');
  const dropped = JSON.parse(resolveAuthor(text, entry, null).text).authors[0];
  assert.equal(dropped.photo, undefined);
});
