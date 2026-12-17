// CMS Worker: the owner picks the existing author page (GET /v1/me/authors, PUT /v1/me/author-page), a linked profile cannot
// rename an author that articles name, the profile send writes into the existing page (never a second author), and a repository
// with no build workflow gets an honest status answer. Found 2026-12-15: the owner's first profile send made a second author
// "Mclean" next to "Mclean Mbaga", and the app then waited for a build that did not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetStatusCache } from '../../cms-worker/src/status.js';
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
const OTHER_AUTHOR = { name: 'Neema Joseph', slug: 'neema-joseph', role: 'Guest writer', bio: 'y'.repeat(200) };
const CONFIG = (authors) => `{\n  "name": "Mayobe Bros",\n  "author": "Mclean Mbaga",\n\n  "authors": ${JSON.stringify(authors, null, 2).split('\n').join('\n  ')},\n\n  "postsPerPage": 15\n}\n`;
const postText = (author) => `---\ntitle: A post\ndate: 2026-01-01\nauthor: ${author}\ncategory: educational\n---\nBody.\n`;

function setup({ authors = [SITE_AUTHOR, OTHER_AUTHOR], posts = 2, defaultAuthor = true } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetStatusCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', defaultAuthor ? CONFIG(authors) : CONFIG(authors).replace('"author": "Mclean Mbaga",', '"author": "Someone Else",')],
    ['data/search.json', '[]'],
    ['data/post-index.json', '{}'],
  ]);
  for (let i = 0; i < posts; i++) files.set(`content/posts/post-${i}.md`, postText('Mclean Mbaga'));
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}
// An account whose email matches NO site author, like the owner's: it is not linked by the invitation.
async function member(env, email, name, role, opts = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1 WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), r.json.me.id).run();
  const who = { id: r.json.me.id, token: r.json.token };
  if (opts.profile !== false) {
    // setup finished: the routes below refuse a person who has no profile yet
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
    const saved = await call(env, 'PUT', '/v1/me/profile', { token: who.token, body: { name, slug, roleLine: 'Team member', bio: BIO } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
  }
  return who;
}
const profile = (over = {}) => ({ name: 'Mclean', slug: 'mclean', roleLine: 'CEO of Mayobe Bros', bio: BIO, ...over });
async function putPhoto(env, token, bytes) {
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/webp', 'CF-Connecting-IP': '203.0.113.7' }, body: bytes,
  }), env, { waitUntil() {} });
  return res.status;
}
const authorsOf = (fake) => JSON.parse(fake.files.get('site.config.json')).authors;

test('author link: the owner sees the site authors and links the existing page; the profile address follows it', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: owner.token, body: profile() })).status, 200);

  let r = await call(env, 'GET', '/v1/me/authors', { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.linked, null);
  assert.deepEqual(r.json.authors.map((a) => [a.slug, a.taken]), [['mclean-mbaga', false], ['neema-joseph', false]]);

  r = await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'mclean-mbaga' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { linked: 'mclean-mbaga', name: 'Mclean Mbaga' });

  const row = await env.DB.prepare('SELECT author_slug, slug, profile_json FROM users WHERE id = ?').bind(owner.id).first();
  assert.equal(row.author_slug, 'mclean-mbaga');
  assert.equal(row.slug, 'mclean-mbaga');
  assert.equal(JSON.parse(row.profile_json).slug, 'mclean-mbaga');
  assert.equal(JSON.parse(row.profile_json).bio, BIO, 'the profile text is left as written');
  assert.equal((await call(env, 'GET', '/v1/me/authors', { token: owner.token })).json.linked, 'mclean-mbaga');
  assert.ok(await env.DB.prepare("SELECT 1 FROM audit WHERE action = 'profile.linked'").first());
});

test('author link: refused for an admin, for an unknown page, for a page another account holds, and for extra fields', async () => {
  const { env } = setup();
  const admin = await member(env, 'peter@example.com', 'Peter Kimaro', 'admin');
  assert.equal((await call(env, 'GET', '/v1/me/authors', { token: admin.token })).status, 403);
  assert.equal((await call(env, 'PUT', '/v1/me/author-page', { token: admin.token, body: { authorSlug: 'mclean-mbaga' } })).status, 403);

  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  let r = await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'nobody' } });
  assert.equal(r.status, 422);
  assert.ok(r.json.fields.authorSlug);

  await env.DB.prepare("UPDATE users SET author_slug = 'neema-joseph' WHERE id = ?").bind(admin.id).run();
  r = await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'neema-joseph' } });
  assert.equal(r.status, 422);
  assert.match(r.json.fields.authorSlug, /already uses/);
  assert.equal((await call(env, 'GET', '/v1/me/authors', { token: owner.token })).json.authors.find((a) => a.slug === 'neema-joseph').taken, true);

  assert.equal((await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'mclean-mbaga', extra: 1 } })).status, 400);
  assert.equal((await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 5 } })).status, 400);
});

test('rename guard: a linked profile cannot rename an author that articles name, and says how many', async () => {
  const { env } = setup({ posts: 2 });
  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  assert.equal((await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'mclean-mbaga' } })).status, 200);

  const r = await call(env, 'PUT', '/v1/me/profile', { token: owner.token, body: profile({ slug: 'mclean-mbaga' }) });
  assert.equal(r.status, 422);
  assert.match(r.json.fields.name, /“Mclean Mbaga” on 2 articles/);
  const ok = await call(env, 'PUT', '/v1/me/profile', { token: owner.token, body: profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }) });
  assert.equal(ok.status, 200);
});

test('rename guard: the site default author counts too, an unused author may be renamed', async () => {
  const a = setup({ posts: 0, defaultAuthor: true });
  const o1 = await member(a.env, 'owner@example.com', 'Mclean', 'owner');
  await call(a.env, 'PUT', '/v1/me/author-page', { token: o1.token, body: { authorSlug: 'mclean-mbaga' } });
  const r = await call(a.env, 'PUT', '/v1/me/profile', { token: o1.token, body: profile({ slug: 'mclean-mbaga' }) });
  assert.equal(r.status, 422);
  assert.match(r.json.fields.name, /default author/);

  const b = setup({ posts: 0, defaultAuthor: false });
  const o2 = await member(b.env, 'owner@example.com', 'Mclean', 'owner');
  await call(b.env, 'PUT', '/v1/me/author-page', { token: o2.token, body: { authorSlug: 'mclean-mbaga' } });
  assert.equal((await call(b.env, 'PUT', '/v1/me/profile', { token: o2.token, body: profile({ slug: 'mclean-mbaga' }) })).status, 200);
});

test('profile send after linking: the existing author page is updated with the new picture, and no second author appears', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  assert.equal((await call(env, 'PUT', '/v1/me/author-page', { token: owner.token, body: { authorSlug: 'mclean-mbaga' } })).status, 200);
  assert.equal(await putPhoto(env, owner.token, padded(400, 30 * 1024)), 204);
  const body = profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga', photoAlt: 'Portrait of Mclean Mbaga' });
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: owner.token, body })).status, 200);

  const r = await call(env, 'POST', '/v1/me/site', { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'published');
  assert.equal(r.json.slug, 'mclean-mbaga');
  const authors = authorsOf(fake);
  assert.equal(authors.length, 2, 'still the same two authors');
  const mine = authors.find((a) => a.slug === 'mclean-mbaga');
  assert.equal(mine.name, 'Mclean Mbaga');
  assert.equal(mine.role, 'CEO of Mayobe Bros');
  assert.equal(mine.photo, 'assets/img/authors/mclean-mbaga.webp');
  assert.ok(fake.files.has('assets/img/authors/mclean-mbaga.webp'));
  assert.ok(!authors.some((a) => a.slug === 'mclean'));
});

test('status: a repository with no build workflow answers "no build set up" at once, not "building" for ever', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  fake.noWorkflow = true;
  const oid = 'c'.repeat(40);
  const r = await call(env, 'GET', `/v1/status/${oid}`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.stage, 'failed');
  assert.equal(r.json.noBuild, true);
  assert.equal(r.json.failedStep, 'No website build is set up yet');
  assert.equal(r.json.etaSeconds, null);
});

test('status: any other GitHub trouble is still a 502 the app retries', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Mclean', 'owner');
  const real = fake.fetch.bind(fake);
  fake.fetch = async (url, init) => {
    if (String(url).includes('/actions/workflows/')) return new Response('{"message":"Server Error"}', { status: 500 });
    return real(url, init);
  };
  const r = await call(env, 'GET', `/v1/status/${'d'.repeat(40)}`, { token: owner.token });
  assert.equal(r.status, 502);
});
