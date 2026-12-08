// CMS Worker: phone code (TOTP) setup, recovery codes, password change with a code, the author profile and photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8, vp8l, vp8x, padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { totpCode, sha256Hex, unseal } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { authorEntry } from '../../cms-worker/src/profile.js';
import { checkAuthor } from '../../scripts/lib/validate.mjs';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
const BIO = 'Ana writes about study plans, exams and money for students in Tanzania. Every article is checked against official sources and corrected openly.';

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const OWNER_AUTHOR = {
  name: 'Mclean Mbaga', slug: 'mclean-mbaga', gender: 'male', role: 'Writer and editor, Mayobe Bros',
  email: 'mclean@mayobebros.com', bio: 'x'.repeat(200),
};
const SITE_ONLY = { name: 'Old Writer', slug: 'old-writer', role: 'Writer', bio: 'y'.repeat(200) };

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Mclean Mbaga', authors: [OWNER_AUTHOR, SITE_ONLY] })],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await call(env, 'POST', '/v1/setup/accept', { body: { email, code, key: KEY } });
  assert.equal(r.status, 200);
  return { id: r.json.me.id, token: r.json.token, email };
}
const row = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
const audits = async (env, action) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit WHERE action = ?').bind(action).first()).n;
const login = (env, body) => call(env, 'POST', '/v1/auth/login', { body });
const now = () => Date.now() / 1000;
const profile = (over = {}) => ({ name: 'Ana Juma', slug: 'ana-juma', roleLine: 'Writer, Mayobe Bros', bio: BIO, ...over });

// Turns TOTP on through the API. Returns { secret, codes }.
async function enrol(env, token) {
  const s = await call(env, 'POST', '/v1/me/totp/start', { token, body: {} });
  assert.equal(s.status, 200);
  const c = await call(env, 'POST', '/v1/me/totp/confirm', { token, body: { code: await totpCode(s.json.secret, now()) } });
  assert.equal(c.status, 200);
  return { secret: s.json.secret, codes: c.json.recoveryCodes };
}

async function putPhoto(env, token, bytes, type = 'image/webp') {
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': type, 'CF-Connecting-IP': '203.0.113.7' }, body: bytes,
  }), env, { waitUntil() {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// ---------- phone codes ----------

test('cms totp: start gives a secret and an otpauth uri; a wrong code is 400 and TOTP stays off', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const s = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token });
  assert.equal(s.status, 200);
  assert.match(s.json.secret, /^[A-Z2-7]{32}$/);
  assert.equal(s.json.uri, `otpauth://totp/Mayobe%20Bros%20Admin:ana@example.com?secret=${s.json.secret}&issuer=Mayobe%20Bros%20Admin`);
  let u = await row(env, ana.id);
  assert.equal(u.totp_on, 0);
  assert.equal(u.totp_enc, null);
  assert.equal(await unseal(u.totp_pending, env.TOTP_KEY), s.json.secret); // pending, sealed

  const good = await totpCode(s.json.secret, now());
  const wrong = String((Number(good) + 1) % 1e6).padStart(6, '0');
  let r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: wrong } });
  assert.deepEqual([r.status, r.json.error], [400, 'code_invalid']);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: 123456 } });
  assert.equal(r.status, 400);
  u = await row(env, ana.id);
  assert.equal(u.totp_on, 0);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).json.setup.totp, false);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY })).status, 200); // no code needed yet

  // a second start replaces the pending secret; a code of the first one no longer confirms
  const s2 = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  assert.notEqual(s2.json.secret, s.json.secret);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: good } });
  assert.equal(r.status, 400);
  // confirm with nothing pending
  const bob = await member(env, 'bob@example.com', 'Bob', 'publisher');
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: bob.token, body: { code: good } });
  assert.equal(r.status, 400);
});

test('cms totp: confirm turns it on and gives 10 recovery codes once, stored hashed; login then needs a code; each recovery code works once', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const s = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  const code = await totpCode(s.json.secret, now());
  const c = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code } });
  assert.equal(c.status, 200);
  assert.deepEqual(Object.keys(c.json), ['recoveryCodes']);
  const codes = c.json.recoveryCodes;
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const k of codes) assert.match(k, CODE_RE);
  const u = await row(env, ana.id);
  assert.equal(u.totp_on, 1);
  assert.equal(u.totp_pending, null);
  assert.equal(await unseal(u.totp_enc, env.TOTP_KEY), s.json.secret);
  assert.ok(u.totp_last_step >= Math.floor(Date.now() / 30000) - 1);
  const { results } = await env.DB.prepare('SELECT code_hash, used_at FROM recovery_codes WHERE user_id = ?').bind(ana.id).all();
  assert.equal(results.length, 10);
  const hashes = new Set(results.map((x) => x.code_hash));
  for (const k of codes) assert.ok(hashes.has(await sha256Hex(k.replace('-', '')))); // only hashes are kept
  assert.ok(results.every((x) => x.used_at === null));
  assert.equal(await audits(env, 'totp.on'), 1);
  assert.equal(await audits(env, 'recovery.made'), 1);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).json.setup.totp, true);
  // the confirm cannot be sent twice
  assert.equal((await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code } })).status, 400);

  let r = await login(env, { email: 'ana@example.com', key: KEY });
  assert.deepEqual([r.status, r.json], [401, { error: 'code_needed' }]);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: code }); // the code used to confirm is spent
  assert.equal(r.status, 401);
  r = await login(env, { email: 'ana@example.com', key: KEY, recovery: codes[3].toLowerCase() });
  assert.equal(r.status, 200);
  r = await login(env, { email: 'ana@example.com', key: KEY, recovery: codes[3] });
  assert.equal(r.status, 401);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: await totpCode(s.json.secret, now() + 30) });
  assert.equal(r.status, 200);
});

test('cms totp: starting again while TOTP is on needs a current code; the old secret stays until the new one is confirmed', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const { secret, codes } = await enrol(env, ana.token);
  const before = await row(env, ana.id);

  let r = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  assert.deepEqual([r.status, r.json], [401, { error: 'code_needed' }]);
  r = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: { totp: 5 } });
  assert.equal(r.status, 400);
  r = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: { totp: '000000' } });
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first()).n, 1); // counted
  assert.equal((await row(env, ana.id)).totp_pending, null);

  r = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: { totp: await totpCode(secret, now() + 30) } });
  assert.equal(r.status, 200);
  const fresh = r.json.secret;
  let u = await row(env, ana.id);
  assert.equal(u.totp_enc, before.totp_enc); // still the old one
  assert.equal(u.totp_on, 1);
  assert.equal(await unseal(u.totp_pending, env.TOTP_KEY), fresh);

  // a recovery code also allows a new start (lost phone)
  r = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: { recovery: codes[0] } });
  assert.equal(r.status, 200);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: await totpCode(r.json.secret, now() + 30) } });
  assert.equal(r.status, 200);
  u = await row(env, ana.id);
  assert.notEqual(u.totp_enc, before.totp_enc);
  // new recovery codes replace the old ones
  const all = await env.DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').bind(ana.id).all();
  assert.equal(all.results.length, 10);
  const fresh2 = new Set(all.results.map((x) => x.code_hash));
  assert.ok(!fresh2.has(await sha256Hex(codes[1].replace('-', ''))));
  assert.equal(r.json.recoveryCodes.length, 10);
});

test('cms password: with TOTP on the change also needs a code or a recovery code; a wrong code counts', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const { secret, codes } = await enrol(env, ana.token);
  let r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2 } });
  assert.deepEqual([r.status, r.json], [401, { error: 'code_needed' }]);
  assert.equal(await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first(), null);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, totp: 123456 } });
  assert.equal(r.status, 400);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, totp: '000000' } });
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first()).n, 1);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, recovery: 'AAAA-AAAA' } });
  assert.equal(r.status, 401);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY2, newKey: KEY2, recovery: codes[0] } });
  assert.equal(r.status, 401); // wrong key: the recovery code is not spent
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL').first()).n, 0);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, recovery: codes[0] } });
  assert.equal(r.status, 204);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY2, newKey: KEY, totp: await totpCode(secret, now() + 30) } });
  assert.equal(r.status, 204);
});

// ---------- profile ----------

test('cms profile: field errors are 422 invalid with short messages', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const put = (body) => call(env, 'PUT', '/v1/me/profile', { token: ana.token, body });
  let r = await put(profile({ bio: 'b'.repeat(100) }));
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { bio: 'Bio needs at least 120 characters.' } }]);
  r = await put(profile({ social: { facebook: 'http://facebook.com/ana' } }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { 'social.facebook': 'Link must start with https://.' } });
  r = await put(profile({ social: { facebook: 'https://evil.example/facebook.com', twitter: 'https://twitter.com.evil.example/ana', linkedin: `https://linkedin.com/${'a'.repeat(200)}` } }));
  assert.equal(r.status, 422);
  assert.deepEqual(Object.keys(r.json.fields).sort(), ['social.facebook', 'social.linkedin', 'social.twitter']);
  r = await put({ name: '', slug: 'Bad Slug', roleLine: 'x', bio: 'b'.repeat(601) });
  assert.deepEqual(r.json.fields, {
    name: 'Name is required.',
    slug: 'Slug can use only a to z, 0 to 9 and hyphens.',
    roleLine: 'Role line needs 2 to 80 characters.',
    bio: 'Bio can have at most 600 characters.',
  });
  r = await put(profile({ name: 'A', slug: 'a', photoAlt: 'p'.repeat(141) }));
  assert.deepEqual(Object.keys(r.json.fields).sort(), ['name', 'photoAlt', 'slug']);
  for (const msg of Object.values(r.json.fields)) assert.doesNotMatch(msg, /sorry|please|!/i);
  // good social links on each host, www. allowed
  r = await put(profile({ social: { facebook: 'https://www.facebook.com/ana', twitter: 'https://x.com/ana', instagram: 'https://instagram.com/ana', linkedin: 'https://www.linkedin.com/in/ana' } }));
  assert.equal(r.status, 200);
  assert.equal((await row(env, ana.id)).profile_json.includes('"twitter":"https://x.com/ana"'), true);
  // unknown keys, prototype keys and wrong types are bad requests
  for (const body of [
    { ...profile(), extra: 1 },
    JSON.stringify({ ...profile(), __proto__x: 1 }).replace('__proto__x', '__proto__'),
    { ...profile(), social: { myspace: 'https://myspace.com/a' } },
    JSON.stringify({ ...profile(), social: { constructor: 'https://x.com/a' } }),
    { ...profile(), name: 5 },
    { ...profile(), social: ['https://x.com/a'] },
    { ...profile(), social: { twitter: 7 } },
  ]) {
    r = await put(body);
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], JSON.stringify(body));
  }
});

test('cms profile: name and slug are unique among users and site authors; the owner keeps mclean-mbaga', async () => {
  const { env } = setup();
  const owner = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'owner');
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const put = (token, body) => call(env, 'PUT', '/v1/me/profile', { token, body });

  // the owner is linked to the site author by email and may keep its name and slug
  let r = await put(owner.token, profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }));
  assert.equal(r.status, 200);
  assert.equal(r.json.profile.slug, 'mclean-mbaga');
  assert.equal(r.json.setup.profile, true);
  assert.equal((await row(env, owner.id)).author_slug, 'mclean-mbaga');
  assert.equal(await audits(env, 'profile.saved'), 1);

  // others may not take a site author's or another user's name or slug
  r = await put(ana.token, profile({ slug: 'mclean-mbaga' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { slug: 'That slug is taken.' } });
  r = await put(ana.token, profile({ name: 'mclean MBAGA' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  r = await put(ana.token, profile({ slug: 'old-writer', name: 'Old Writer' }));
  assert.deepEqual(r.json.fields, { name: 'That name is taken.', slug: 'That slug is taken.' });
  r = await put(ana.token, profile());
  assert.equal(r.status, 200);
  const bob = await member(env, 'bob@example.com', 'Bob', 'publisher');
  r = await put(bob.token, profile({ name: 'Bob', slug: 'ana-juma' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { slug: 'That slug is taken.' } });
  r = await put(bob.token, profile({ name: 'ANA JUMA', slug: 'bob' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  // a user may save their own name and slug again
  assert.equal((await put(ana.token, profile({ roleLine: 'Editor' }))).status, 200);
  assert.equal((await row(env, ana.id)).name, 'Ana Juma');
  assert.equal((await row(env, ana.id)).author_slug, null);
});

test('cms profile: linked by name when no author has the email; a catalog error is 503 and saves nothing', async () => {
  const { env, fake } = setup();
  const old = await member(env, 'old@example.com', 'Old Writer', 'publisher');
  let r = await call(env, 'PUT', '/v1/me/profile', { token: old.token, body: profile({ name: 'Old Writer', slug: 'old-writer' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, old.id)).author_slug, 'old-writer');

  resetCatalogCache();
  fake.failNext = 'Something went wrong.';
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile() });
  assert.deepEqual([r.status, r.json], [503, { error: 'catalog_unavailable' }]);
  assert.equal((await row(env, ana.id)).profile_json, '{}');
  assert.equal(await audits(env, 'profile.saved'), 1);
});

test('cms gate: an admin gets through only after profile AND TOTP', async () => {
  const { env } = setup();
  const adm = await member(env, 'adm@example.com', 'Adm', 'admin');
  const posts = () => call(env, 'GET', '/v1/posts', { token: adm.token });
  assert.equal((await posts()).status, 403);
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Adm', slug: 'adm' }) })).status, 200);
  assert.deepEqual((await posts()).json, { error: 'setup_required' });
  await enrol(env, adm.token);
  assert.deepEqual([(await posts()).status, (await posts()).json], [200, { posts: [] }]);
  // an incomplete profile (only some fields) does not open the gate
  const pub = await member(env, 'pub@example.com', 'Pub', 'publisher');
  await env.DB.prepare(`UPDATE users SET profile_json = '{"bio":"Writer"}' WHERE id = ?`).bind(pub.id).run();
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 403);
});

test('cms profile: authorEntry is what site.config.json authors expects and passes the build check', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const social = { twitter: 'https://x.com/ana' };
  await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile({ social }) });
  let entry = authorEntry(await row(env, ana.id));
  assert.deepEqual(entry, { name: 'Ana Juma', slug: 'ana-juma', role: 'Writer, Mayobe Bros', bio: BIO, social });
  assert.equal(checkAuthor(entry.name, { authors: [entry] }), null);
  assert.ok(entry.name && entry.bio);

  assert.equal((await putPhoto(env, ana.token, vp8l(400, 400))).status, 204);
  // with a photo, alt text is required
  let r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile() });
  assert.deepEqual(r.json, { error: 'invalid', fields: { photoAlt: 'Alt text is required.' } });
  r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile({ photoAlt: 'Ana Juma smiling in a blue shirt' }) });
  assert.equal(r.status, 200);
  entry = authorEntry(await row(env, ana.id));
  assert.deepEqual(entry, {
    name: 'Ana Juma', slug: 'ana-juma', role: 'Writer, Mayobe Bros', bio: BIO,
    photo: 'assets/img/authors/ana-juma.webp', photoAlt: 'Ana Juma smiling in a blue shirt',
  });
  assert.equal(checkAuthor(entry.name, { authors: [entry] }), null);
});

// ---------- photo ----------

test('cms photo: square WebP 256 to 1024 px up to 120 KB is stored in R2 and served back', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  let r = await call(env, 'GET', '/v1/me/photo', { token: ana.token });
  assert.deepEqual([r.status, r.json], [404, { error: 'not_found' }]);

  r = await putPhoto(env, ana.token, new Uint8Array(64).fill(1));
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { photo: 'Photo must be a WebP picture.' } }]);
  r = await putPhoto(env, ana.token, vp8(400, 300));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be square.' });
  r = await putPhoto(env, ana.token, vp8(200, 200));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be 256 to 1024 pixels wide.' });
  r = await putPhoto(env, ana.token, vp8x(2048, 2048));
  assert.equal(r.status, 422);
  r = await putPhoto(env, ana.token, vp8x(400, 400, 0x02));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be a still picture.' });
  r = await putPhoto(env, ana.token, vp8(400, 400), 'image/png');
  assert.deepEqual([r.status, r.json], [415, { error: 'unsupported_type' }]);
  r = await putPhoto(env, ana.token, padded(400, 130 * 1024));
  assert.deepEqual([r.status, r.json], [413, { error: 'too_large' }]);
  assert.equal((await env.MEDIA.list({ prefix: 'photos/' })).objects.length, 0);

  const good = padded(512, 100 * 1024);
  r = await putPhoto(env, ana.token, good);
  assert.equal(r.status, 204);
  assert.equal((await row(env, ana.id)).photo_key, `photos/${ana.id}.webp`);
  assert.equal(await audits(env, 'photo.saved'), 1);
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', { headers: { Authorization: `Bearer ${ana.token}` } }), env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), good);
  // without a session: signed_out
  assert.equal((await call(env, 'GET', '/v1/me/photo')).status, 401);
});
