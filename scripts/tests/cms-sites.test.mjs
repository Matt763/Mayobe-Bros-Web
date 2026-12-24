// CMS Worker: several websites behind one sign-in (src/sites.js). GET /v1/sites lists the sites the person may work on, and
// every content route can be addressed to one of them as /v1/sites/:site/... . The site in the address is only a selector:
// the list of sites is the Worker's own (never the request's), and a site the Worker does not know is refused.
// The first site is the one the Worker was made for; its old addresses (/v1/posts, ...) keep working for apps not yet updated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { sitesOf, siteById, siteEnv, DEFAULT_SITE, SITE_KINDS } from '../../cms-worker/src/sites.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const WILDLIFE = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main' };

function setup(extra = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', authors: [] })],
    ['content/posts/one.md', '---\ntitle: One\ndate: 2026-01-01\ncategory: educational\n---\nx'],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM, ...extra });
  return { env, fake };
}
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}

test('sites: with nothing set up there is one site, the one the Worker was made for', () => {
  const env = makeEnv();
  const sites = sitesOf(env);
  assert.equal(sites.length, 1);
  assert.deepEqual(sites[0], { id: DEFAULT_SITE, name: 'Mayobe Bros', origin: 'https://mayobebros.com', kind: 'mayobe', ghOwner: 'Matt763', ghRepo: 'Mayobe-Bros-Web', ghBranch: 'main' });
  assert.equal(siteById(env, DEFAULT_SITE).id, DEFAULT_SITE);
  assert.equal(siteById(env, 'wildlife'), null);
});

test('sites: more sites come from the SITES variable; a bad entry is left out and can never replace the first site', () => {
  const bad = [
    { ...WILDLIFE, id: DEFAULT_SITE }, // the first site's id
    { ...WILDLIFE, id: 'Bad Id' },
    { ...WILDLIFE, id: 'http', origin: 'http://www.example.org' }, // not https
    { ...WILDLIFE, id: 'path', origin: 'https://www.example.org/x' }, // more than an origin
    { ...WILDLIFE, id: 'kind', kind: 'other' },
    { ...WILDLIFE, id: 'repo', ghRepo: '../x' },
    { ...WILDLIFE, id: 'noname', name: '' },
    'text', null, 7,
  ];
  const env = makeEnv({ SITES: JSON.stringify([WILDLIFE, ...bad, { ...WILDLIFE, name: 'Again' }]) });
  assert.deepEqual(sitesOf(env).map((s) => s.id), [DEFAULT_SITE, 'wildlife']);
  assert.deepEqual(siteById(env, 'wildlife'), { ...WILDLIFE, cwaSiteTag: '', engageOrigin: '', newsOrigin: '' }); // no audience tag given: it is looked up by host name
  for (const broken of ['{', '{}', '"x"', '']) assert.equal(sitesOf(makeEnv({ SITES: broken })).length, 1);
  assert.ok(SITE_KINDS.includes('mayobe') && SITE_KINDS.includes('wildlife'));
});

test('sites: the environment of a site carries that site and nothing of another', () => {
  const env = makeEnv({ SITES: JSON.stringify([WILDLIFE]) });
  const w = siteEnv(env, siteById(env, 'wildlife'));
  assert.equal(w.SITE_ID, 'wildlife');
  assert.equal(w.SITE_ORIGIN, WILDLIFE.origin);
  assert.equal(w.GH_REPO, WILDLIFE.ghRepo);
  assert.equal(w.DB, env.DB); // the same accounts and sessions
  assert.equal(env.GH_REPO, 'Mayobe-Bros-Web'); // the Worker's own environment is never changed
  const m = siteEnv(env, siteById(env, DEFAULT_SITE));
  assert.equal(m.SITE_ID, DEFAULT_SITE);
  assert.equal(m.GH_REPO, 'Mayobe-Bros-Web');
});

test('GET /v1/sites: needs a session; lists every site with the caller\'s role and what the site can do', async () => {
  const { env } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  assert.equal((await call(env, 'GET', '/v1/sites')).status, 401);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const r = await call(env, 'GET', '/v1/sites', { token: owner.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.sites.map((s) => [s.id, s.name, s.origin, s.kind, s.role]), [
    [DEFAULT_SITE, 'Mayobe Bros', 'https://mayobebros.com', 'mayobe', 'owner'],
    ['wildlife', 'Wildlife Universe', 'https://www.wildlifeuniverse.org', 'wildlife', 'owner'],
  ]);
  assert.equal(r.json.default, DEFAULT_SITE);
  // nothing about the repository leaves the Worker
  assert.ok(!JSON.stringify(r.json).includes('Wildlife-Universe-Static'));
  for (const s of r.json.sites) assert.ok(Array.isArray(s.features) && s.features.every((f) => typeof f === 'string'));
  assert.ok(r.json.sites[0].features.includes('posts'));
  assert.equal((await call(env, 'GET', '/v1/sites', { token: pub.token })).json.sites[1].role, 'publisher');
});

test('a content route addressed to the first site answers as the old address does', async () => {
  const { env } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const old = await call(env, 'GET', '/v1/site', { token: owner.token });
  const scoped = await call(env, 'GET', `/v1/sites/${DEFAULT_SITE}/site`, { token: owner.token });
  assert.equal(old.status, 200);
  assert.equal(scoped.status, 200);
  assert.deepEqual(scoped.json, old.json);
  const posts = await call(env, 'GET', `/v1/sites/${DEFAULT_SITE}/posts`, { token: owner.token });
  assert.equal(posts.status, 200);
  assert.deepEqual(posts.json, (await call(env, 'GET', '/v1/posts', { token: owner.token })).json);
  // the session is still asked for, and the method still matters
  assert.equal((await call(env, 'GET', `/v1/sites/${DEFAULT_SITE}/posts`)).status, 401);
  assert.equal((await call(env, 'PATCH', `/v1/sites/${DEFAULT_SITE}/posts`, { token: owner.token })).status, 405);
});

test('a site the Worker does not know is refused, whatever follows it', async () => {
  const { env } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  for (const id of ['nope', 'MAYOBE', 'a b', 'a'.repeat(41)]) {
    const r = await call(env, 'GET', `/v1/sites/${encodeURIComponent(id)}/posts`, { token: owner.token });
    assert.equal(r.status, 404, id);
    assert.equal(r.json.error, 'site_not_found', id);
  }
  assert.equal((await call(env, 'GET', '/v1/sites/nope/posts', { token: owner.token })).json.error, 'site_not_found');
  // without a session nothing is said about which sites exist
  assert.equal((await call(env, 'GET', '/v1/sites/nope/posts')).status, 401);
  assert.equal((await call(env, 'GET', '/v1/sites/wildlife/posts')).status, 401);
});

test('accounts, sessions and settings of the app itself are never under a site', async () => {
  const { env } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  for (const path of ['me', 'me/sessions', 'team', 'auth/login', 'settings/connections', 'sites']) {
    const r = await call(env, 'GET', `/v1/sites/${DEFAULT_SITE}/${path}`, { token: owner.token });
    assert.equal(r.status, 404, path);
  }
});

test('a route a site cannot serve yet says so, and never falls through to another site\'s files', async () => {
  const { env, fake } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const before = fake.requests?.length ?? 0;
  const r = await call(env, 'GET', '/v1/sites/wildlife/pages', { token: owner.token });
  assert.equal(r.status, 404);
  assert.equal(r.json.error, 'not_for_this_site');
  if (fake.requests) assert.equal(fake.requests.length, before); // no request reached GitHub
});
